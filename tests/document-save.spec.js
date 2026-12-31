const { readFile } = require("node:fs/promises");
const {
  test,
  expect,
  fixturePath,
  openHome,
  createDocument,
  createText,
  addShape,
  exportedDocument,
  records,
  openLibraryDocument,
  importPayload,
  canvasPoint,
  openDesktopExport,
} = require("./helpers");

async function observe(page) {
  await page.addInitScript(() => {
    window.saveAudit = {
      transactions: [],
      operations: [],
      commits: [],
      aborts: [],
      hold: false,
      fail: false,
      releases: [],
    };
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (stores, mode, ...rest) {
      const tx = transaction.call(this, stores, mode, ...rest);
      if (mode === "readwrite") {
        const entry = { stores: [...tx.objectStoreNames] };
        saveAudit.transactions.push(entry);
        tx.addEventListener("complete", () => saveAudit.commits.push(entry));
        tx.addEventListener("abort", () => saveAudit.aborts.push(entry));
      }
      return tx;
    };
    for (const method of ["put", "add", "delete"]) {
      const original = IDBObjectStore.prototype[method];
      IDBObjectStore.prototype[method] = function (...args) {
        const r = original.apply(this, args),
          store = this,
          tx = this.transaction;
        saveAudit.operations.push({
          store: this.name,
          method,
          value: structuredClone(args[0]),
        });
        if (this.name === "docs" && method === "put")
          r.addEventListener("success", () => {
            if (saveAudit.fail) {
              tx.abort();
              return;
            }
            if (saveAudit.hold) {
              let released = false;
              saveAudit.releases.push(() => (released = true));
              const pump = () => {
                if (!released)
                  store.get(args[0].id).addEventListener("success", pump);
              };
              pump();
            }
          });
        return r;
      };
    }
  });
}
async function audit(page) {
  return page.evaluate(() => ({
    transactions: saveAudit.transactions,
    operations: saveAudit.operations,
    commits: saveAudit.commits,
    aborts: saveAudit.aborts,
  }));
}
async function quiet(page) {
  await page.waitForTimeout(650);
}
async function saved(page) {
  await expect(page.locator("#saveStatus")).toHaveText(
    "Сохранено на этом устройстве",
  );
}
async function reset(page) {
  await page.evaluate(() => {
    saveAudit.transactions = [];
    saveAudit.operations = [];
    saveAudit.commits = [];
    saveAudit.aborts = [];
  });
}
async function release(page) {
  await page.evaluate(() => {
    saveAudit.hold = false;
    saveAudit.releases.splice(0).forEach((f) => f());
  });
}
async function home(page) {
  await page.locator("#documentTabsHome").click();
}
function docWrites(a) {
  return a.transactions.filter((t) => t.stores.includes("docs")).length;
}

test("F05 passive reload, opening, home, closing and reopening perform zero document writes", async ({
  page,
}, info) => {
  await observe(page);
  await openHome(page);
  await createDocument(page, "F05 passive");
  await saved(page);
  const before = await exportedDocument(page);
  await page.reload();
  await expect(page.locator("#homeScreen")).toBeVisible();
  await quiet(page);
  const startup = await audit(page);
  await openLibraryDocument(page, before.id);
  await quiet(page);
  await home(page);
  await openLibraryDocument(page, before.id);
  await quiet(page);
  await page
    .locator(`[data-tab-id="${before.id}"] .document-tab-close`)
    .click();
  await openLibraryDocument(page, before.id);
  await quiet(page);
  const after = await records(page, "docs");
  const observed = await audit(page);
  await info.attach("writes", {
    body: JSON.stringify({ startup, observed, before, after }),
    contentType: "application/json",
  });
  expect(after.find((d) => d.id === before.id)).toEqual(before);
  expect(docWrites(startup)).toBe(0);
  expect(docWrites(observed)).toBe(0);
  await saved(page);
});

test("F05 two and three clean tabs, focus, zoom and home remain read only", async ({
  page,
}, info) => {
  await observe(page);
  await openHome(page);
  const docs = [];
  for (let i = 0; i < 3; i++) {
    await createDocument(page, "F05 tab " + i);
    await saved(page);
    docs.push(await exportedDocument(page));
    await home(page);
  }
  const before = await records(page, "docs");
  await reset(page);
  for (const index of [0, 1, 0, 1, 2, 0, 2, 1])
    await page.locator(`[data-tab-id="${docs[index].id}"]`).click();
  await page.locator("#fitBtn").click();
  await home(page);
  await quiet(page);
  const observed = await audit(page);
  await info.attach("writes", {
    body: JSON.stringify(observed),
    contentType: "application/json",
  });
  expect(await records(page, "docs")).toEqual(before);
  expect(docWrites(observed)).toBe(0);
});

test("F05 active slide click is read only; real navigation persists active root and keeps history", async ({
  page,
}, info) => {
  await observe(page);
  await openHome(page);
  await importPayload(page, {
    format: "kartochnaya-v1",
    document: {
      id: "series",
      title: "F05 series",
      type: "card",
      hasCustomName: true,
      width: 320,
      height: 240,
      background: "#ffffff",
      elements: [],
      groups: [],
      activeSlideIndex: 0,
      slides: [0, 1].map((i) => ({
        id: "slide" + i,
        width: 320 + i * 20,
        height: 240,
        background: i ? "#ff0000" : "#ffffff",
        elements: [],
        groups: [],
      })),
    },
  });
  let imported;
  await expect
    .poll(async () => {
      imported = (await records(page, "docs")).find(
        (d) => d.title === "F05 series (импорт)",
      );
      return !!imported;
    })
    .toBe(true);
  await page.locator('[data-filter="card"]').click();
  await openLibraryDocument(page, imported.id);
  await saved(page);
  const before = await exportedDocument(page);
  await reset(page);
  await page.locator('#seriesSidebarList [data-side-slide="0"]').click();
  await quiet(page);
  const same = await audit(page);
  await page.locator('#seriesSidebarList [data-side-slide="1"]').click();
  await saved(page);
  await quiet(page);
  const after = await exportedDocument(page),
    observed = await audit(page);
  await info.attach("writes", {
    body: JSON.stringify({ same, observed, before, after }),
    contentType: "application/json",
  });
  expect(docWrites(same)).toBe(0);
  expect(docWrites(observed)).toBe(1);
  expect(after.activeSlideIndex).toBe(1);
  expect(after.width).toBe(340);
  expect(after.slides).toEqual(before.slides);
  expect((await records(page, "docs")).find((d) => d.id === after.id)).toEqual(
    after,
  );
  await page.reload();
  await expect(page.locator("#homeScreen")).toBeVisible();
  await page.locator('[data-filter="card"]').click();
  await openLibraryDocument(page, after.id);
  expect((await exportedDocument(page)).activeSlideIndex).toBe(1);
});

test("F05 a new unsaved document and two rapid text edits persist the latest version once", async ({
  page,
}) => {
  await observe(page);
  await openHome(page,'/?experimentalTextWysiwyg=0');
  await reset(page);
  await createDocument(page, "F05 new");
  await saved(page);
  const doc = await exportedDocument(page);
  expect(docWrites(await audit(page))).toBe(1);
  expect((await records(page, "docs")).find((d) => d.id === doc.id)).toEqual(
    doc,
  );
  await createText(page, "first");
  await saved(page);
  await reset(page);
  await page.locator("#dockSelect").click();
  const point = await canvasPoint(page, 65, 60);
  await page.mouse.dblclick(point.x, point.y);
  await expect(page.locator("#inlineText")).toBeVisible();
  await page.locator("#inlineText").fill("second");
  await page.locator("#inlineText").fill("latest");
  await page.locator("#inlineText").press("ControlOrMeta+Enter");
  await saved(page);
  const after = await exportedDocument(page);
  expect(after.elements[0].text).toBe("latest");
  expect(docWrites(await audit(page))).toBe(1);
  await page.reload();
  await openLibraryDocument(page, doc.id);
  expect((await exportedDocument(page)).elements[0].text).toBe("latest");
});

test("F05 A → B → C under held transaction never confirms an obsolete edit", async ({
  page,
}) => {
  await observe(page);
  await openHome(page);
  await createDocument(page, "F05 race");
  await saved(page);
  await reset(page);
  await page.evaluate(() => (saveAudit.hold = true));
  await addShape(page);
  await expect
    .poll(() => page.evaluate(() => saveAudit.releases.length))
    .toBe(1);
  await addShape(page);
  await quiet(page);
  await addShape(page);
  await quiet(page);
  await expect(page.locator("#saveStatus")).toHaveText("Сохраняем…");
  expect((await audit(page)).commits).toHaveLength(0);
  await release(page);
  await saved(page);
  const doc = await exportedDocument(page);
  expect(doc.elements).toHaveLength(3);
  expect((await records(page, "docs")).find((d) => d.id === doc.id)).toEqual(
    doc,
  );
  await page.reload();
  await openLibraryDocument(page, doc.id);
  expect((await exportedDocument(page)).elements).toEqual(doc.elements);
});

test("F05 failed X survives tab switches and closes after an explicit save retry", async ({
  page,
}) => {
  await observe(page);
  await openHome(page);
  await createDocument(page, "F05 X");
  await saved(page);
  const x = await exportedDocument(page);
  await home(page);
  await createDocument(page, "F05 Y");
  await saved(page);
  const y = await exportedDocument(page);
  await page.locator(`[data-tab-id="${x.id}"]`).click();
  await page.evaluate(() => (saveAudit.fail = true));
  await addShape(page);
  await expect(page.locator("#saveStatus")).toContainText("Ошибка сохранения");
  await page.locator(`[data-tab-id="${y.id}"]`).click();
  await saved(page);
  await page.locator(`[data-tab-id="${x.id}"]`).click();
  await expect(page.locator("#saveStatus")).toContainText("Ошибка сохранения");
  await page.locator(`[data-tab-id="${x.id}"] .document-tab-close`).click();
  const closeDialog = page.locator('#documentCloseDialog');
  await expect(closeDialog).toBeVisible();
  await expect(page.locator(`[data-tab-id="${x.id}"]`)).toBeVisible();
  expect((await records(page, "docs")).find((d) => d.id === x.id)).toEqual(x);
  await page.evaluate(() => (saveAudit.fail = false));
  await closeDialog.getByRole('button', { name: 'Повторить сохранение' }).click();
  await expect(page.locator('[data-tab-id="' + x.id + '"]')).toHaveCount(0);
  expect(
    (await records(page, "docs")).find((d) => d.id === x.id).elements,
  ).toHaveLength(1);
  await page.reload();
  await openLibraryDocument(page, x.id);
  expect((await exportedDocument(page)).elements).toHaveLength(1);
});

test("F05 legacy display preparation never rewrites raw stored document", async ({
  page,
}, info) => {
  await observe(page);
  await openHome(page);
  await createDocument(page, "F05 legacy");
  await saved(page);
  const initial = await exportedDocument(page);
  // Simulate an old v3 record, before this application session loads it.
  const legacy = {
    ...initial,
    type: "card",
    hasCustomName: true,
    groups: undefined,
    backgroundAlpha: undefined,
    slides: undefined,
    activeSlideIndex: undefined,
  };
  await page.evaluate(async (record) => {
    const r = indexedDB.open("kartochnaya_local_v1");
    const db = await new Promise(
      (resolve) => (r.onsuccess = () => resolve(r.result)),
    );
    await new Promise((resolve, reject) => {
      const tx = db.transaction("docs", "readwrite");
      tx.objectStore("docs").put(record);
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
    db.close();
  }, legacy);
  await page.reload();
  await expect(page.locator("#homeScreen")).toBeVisible();
  await quiet(page);
  await page.locator('[data-filter="card"]').click();
  await openLibraryDocument(page, initial.id);
  await quiet(page);
  await saved(page);
  await home(page);
  await quiet(page);
  const after = (await records(page, "docs")).find((d) => d.id === initial.id),
    observed = await audit(page);
  await info.attach("legacy", {
    body: JSON.stringify({ legacy, after, observed }),
    contentType: "application/json",
  });
  expect(after).toEqual(legacy);
  expect(docWrites(observed)).toBe(0);
});

test("F05 inline text finalization and debounce belong to the outgoing tab", async ({
  page,
}) => {
  await observe(page);
  await openHome(page,'/?experimentalTextWysiwyg=0');
  await createDocument(page, "F05 text X");
  await createText(page, "before");
  await saved(page);
  const x = await exportedDocument(page);
  await home(page);
  await createDocument(page, "F05 text Y");
  await saved(page);
  const y = await exportedDocument(page);
  await page.locator(`[data-tab-id="${x.id}"]`).click();
  await page.locator("#dockSelect").click();
  const point = await canvasPoint(page, 65, 60);
  await page.mouse.dblclick(point.x, point.y);
  await expect(page.locator("#inlineText")).toBeFocused();
  await page.locator("#inlineText").fill("final outgoing text");
  await expect(page.locator("#inlineText")).toHaveValue("final outgoing text");
  await page.locator(`[data-tab-id="${y.id}"]`).click();
  await quiet(page);
  await saved(page);
  expect((await records(page, "docs")).find((d) => d.id === y.id)).toEqual(y);
  expect(
    (await records(page, "docs")).find((d) => d.id === x.id).elements[0].text,
  ).toBe("final outgoing text");
  await page.locator(`[data-tab-id="${x.id}"]`).click();
  expect((await exportedDocument(page)).elements[0].text).toBe(
    "final outgoing text",
  );
});

test("F05 unchanged text finalization preserves timestamp and performs no write", async ({
  page,
}) => {
  await observe(page);
  await openHome(page,'/?experimentalTextWysiwyg=0');
  await createDocument(page, "F05 unchanged text");
  await createText(page, "unchanged");
  await saved(page);
  const before = await exportedDocument(page);
  await reset(page);
  await page.locator("#dockSelect").click();
  const point = await canvasPoint(page, 65, 60);
  await page.mouse.dblclick(point.x, point.y);
  await expect(page.locator("#inlineText")).toBeVisible();
  await page.locator("#inlineText").press("ControlOrMeta+Enter");
  await quiet(page);
  expect(await exportedDocument(page)).toEqual(before);
  expect(docWrites(await audit(page))).toBe(0);
  expect((await records(page, "docs")).find((d) => d.id === before.id)).toEqual(
    before,
  );
});

test("F05 live text changes cannot display saved and reverting restores confirmed status", async ({
  page,
}) => {
  await observe(page);
  await openHome(page,'/?experimentalTextWysiwyg=0');
  await createDocument(page, "F05 indicator");
  await createText(page, "confirmed");
  await saved(page);
  const before = await exportedDocument(page);
  await reset(page);
  await page.locator("#dockSelect").click();
  const point = await canvasPoint(page, 65, 60);
  await page.mouse.dblclick(point.x, point.y);
  await expect(page.locator("#inlineText")).toBeFocused();
  await page.locator("#inlineText").fill("not confirmed");
  await expect(page.locator("#saveStatus")).toHaveText("Сохраняем…");
  expect((await records(page, "docs")).find((d) => d.id === before.id)).toEqual(
    before,
  );
  await page.locator("#inlineText").fill("confirmed");
  await saved(page);
  await quiet(page);
  expect(docWrites(await audit(page))).toBe(0);
});

test("F05 rejected startup sample is never exposed as a confirmed library record", async ({
  page,
}) => {
  await observe(page);
  await page.addInitScript(() => (saveAudit.fail = true));
  await openHome(page);
  await quiet(page);
  expect(await records(page, "docs")).toEqual([]);
  await expect(page.locator("#projectGrid [data-docid]")).toHaveCount(0);
});

test("F05 confirmed ZIP snapshot does not rewrite clean documents", async ({
  page,
}, info) => {
  await observe(page);
  await openHome(page);
  await createDocument(page, "F05 ZIP");
  await createText(page, "ZIP confirmed");
  await saved(page);
  const before = await records(page, "docs");
  await reset(page);
  await home(page);
  await page.locator('[data-home-nav="data"]').click();
  await page.locator("#zipStorage").click();
  await expect(page.locator("#zipConfirm")).toBeEnabled();
  const pending = page.waitForEvent("download");
  await page.locator("#zipConfirm").click();
  const download = await pending;
  const { readFile } = require("node:fs/promises");
  const { readBackup } = await import("../src/backup/archive.mjs");
  const backup = await readBackup(await readFile(await download.path()));
  expect(backup.data.docs).toEqual(before);
  expect(await records(page, "docs")).toEqual(before);
  const observed = await audit(page);
  await info.attach("zip-writes", {
    body: JSON.stringify(observed),
    contentType: "application/json",
  });
  expect(docWrites(observed)).toBe(0);
});

test("F05 A → A held flushes share one real transaction", async ({ page }) => {
  await observe(page);
  await openHome(page);
  await createDocument(page, "F05 identical pending");
  await saved(page);
  await reset(page);
  await page.evaluate(() => (saveAudit.hold = true));
  await addShape(page);
  await expect
    .poll(() => page.evaluate(() => saveAudit.releases.length))
    .toBe(1);
  await page.locator("#documentTabsHome").click();
  await page.locator("#documentTabsHome").click();
  expect(docWrites(await audit(page))).toBe(1);
  expect((await audit(page)).commits).toHaveLength(0);
  await expect(page.locator("#saveStatus")).toHaveText("Сохраняем…");
  await release(page);
  await expect(page.locator("#homeScreen")).toBeVisible();
  const docs = await records(page, "docs");
  expect(
    docs.find((d) => d.title === "F05 identical pending").elements,
  ).toHaveLength(1);
  await quiet(page);
  expect(docWrites(await audit(page))).toBe(1);
});

test("F05 renaming a dormant tab waits behind its pending content snapshots", async ({
  page,
}) => {
  await observe(page);
  await openHome(page);
  await createDocument(page, "F05 rename X");
  await saved(page);
  const x = await exportedDocument(page);
  await home(page);
  await createDocument(page, "F05 rename Y");
  await saved(page);
  const y = await exportedDocument(page);
  await page.locator(`[data-tab-id="${x.id}"]`).click();
  await page.evaluate(() => (saveAudit.hold = true));
  await addShape(page);
  await expect
    .poll(() => page.evaluate(() => saveAudit.releases.length))
    .toBe(1);
  await addShape(page);
  await quiet(page);
  await page.locator(`[data-tab-id="${y.id}"]`).click();
  await home(page);
  await page.locator(`[data-docid="${x.id}"] .project-title`).dblclick();
  await page.locator(".project-title-edit").fill("F05 renamed");
  await page.locator(".project-title-edit").press("Enter");
  await release(page);
  await quiet(page);
  await expect
    .poll(
      async () =>
        (await records(page, "docs")).find((d) => d.id === x.id)?.title,
    )
    .toBe("F05 renamed");
  expect(
    (await records(page, "docs")).find((d) => d.id === x.id).elements,
  ).toHaveLength(2);
  await page.locator(`[data-tab-id="${x.id}"]`).click();
  await saved(page);
  const latest = await exportedDocument(page);
  expect(latest.title).toBe("F05 renamed");
  expect(latest.elements).toHaveLength(2);
  await page.reload();
  await openLibraryDocument(page, x.id);
  expect((await exportedDocument(page)).elements).toEqual(latest.elements);
  expect((await exportedDocument(page)).title).toBe("F05 renamed");
});

test("F05 workspace preparation waits for an actual new editor snapshot after preview", async ({
  page,
}) => {
  await observe(page);
  await openHome(page);
  await createDocument(page, "F05 replacement pending");
  await addShape(page);
  await saved(page);
  const original = await exportedDocument(page),
    projects = await records(page, "projects");
  const { createBackup } = await import("../src/backup/archive.mjs");
  const incoming = await createBackup({
    projects: [{ ...projects[0], id: "restored-f05" }],
    docs: [{ ...original, id: "restored-f05-doc", projectId: "restored-f05" }],
    fonts: [],
    settings: [],
  });
  await home(page);
  await page
    .locator("#zipInput")
    .setInputFiles({
      name: "pending-replace.zip",
      mimeType: "application/zip",
      buffer: Buffer.from(incoming.bytes),
    });
  await expect(page.locator("#zipConfirm")).toBeEnabled();
  await page.locator("[name=zipRestoreMode][value=replace]").check();
  await expect(page.locator("#zipComparison")).toContainText("Текущие данные");
  await expect(page.locator("#zipReplacePrepare")).toBeEnabled();
  await expect(page.locator("#zipBackupDialog")).not.toHaveAttribute(
    "aria-busy",
    "true",
  );
  await page.evaluate(() => (saveAudit.hold = true));
  // A real UI edit arriving after preview must be drained before sealing replacement.
  await page
    .locator("#layers [data-layeract=visibility]")
    .first()
    .evaluate((button) => button.click());
  await page.locator("#zipReplacePrepare").click();
  await expect
    .poll(() => page.evaluate(() => saveAudit.releases.length))
    .toBeGreaterThan(0);
  await expect(page.locator("#zipConfirm")).toBeDisabled();
  await release(page);
  await expect(page.locator("#zipConfirm")).toBeEnabled();
  expect(
    (await records(page, "docs")).find((d) => d.id === original.id).elements[0]
      .visible,
  ).toBe(false);
  page.once("dialog", (dialog) => dialog.accept());
  await Promise.all([
    page.waitForEvent("load"),
    page.locator("#zipConfirm").click(),
  ]);
  await expect(page.locator("#homeScreen")).toBeVisible();
  await quiet(page);
  expect((await records(page, "docs")).map((d) => d.id)).toEqual([
    "restored-f05-doc",
  ]);
  await page.reload();
  await expect(page.locator("#homeScreen")).toBeVisible();
  await quiet(page);
  expect((await records(page, "docs")).map((d) => d.id)).toEqual([
    "restored-f05-doc",
  ]);
});

const emergencyWarning = 'Аварийная копия содержит доступные данные из памяти. Полнота сохранения не гарантируется';
async function emergencyCopy(page) {
  const pending = page.waitForEvent('download');
  page.once('dialog', async dialog => {
    expect(dialog.message()).toBe(emergencyWarning);
    await dialog.accept();
  });
  await page.getByRole('button', { name: 'Аварийный экспорт', exact: true }).click();
  const download = await pending;
  expect(await download.failure()).toBeNull();
  expect(download.suggestedFilename()).toContain('аварийная копия');
  return JSON.parse(await require('node:fs/promises').readFile(await download.path(), 'utf8'));
}

test('emergency export preserves failed open tabs and project data; штатный import adds a project', async ({ page }) => {
  await observe(page);
  await openHome(page);
  const fixture = structuredClone(require('./fixtures/project-with-folders.json'));
  fixture.fonts = [{ name: 'Emergency font', family: 'Emergency font', weight: '400', style: 'normal', data: 'data:font/ttf;base64,' + (await require('node:fs/promises').readFile(require('node:path').join(__dirname, 'fixtures/fonts/DejaVuSans.ttf'))).toString('base64') }];
  await importPayload(page, fixture);
  await expect(page.locator('#toast')).toContainText('Импортировано проектов: 1');
  await createDocument(page, 'Emergency X');
  await saved(page);
  const x = await exportedDocument(page);
  await home(page);
  await createDocument(page, 'Emergency Y');
  await saved(page);
  const y = await exportedDocument(page);
  await expect(page.locator('#emergencyExportBtn')).toBeHidden();
  await page.evaluate(() => saveAudit.fail = true);
  await addShape(page);
  await expect(page.locator('#saveStatus')).toContainText('Ошибка сохранения');
  await page.locator(`[data-tab-id="${x.id}"]`).click();
  await addShape(page);
  await expect(page.locator('#saveStatus')).toContainText('Ошибка сохранения');
  // Reject every IDB transaction after failure, including reads: export must use memory only.
  await page.evaluate(() => {
    window.emergencyTransaction = IDBDatabase.prototype.transaction;
    window.emergencyIDBCalls = 0;
    IDBDatabase.prototype.transaction = function () { emergencyIDBCalls++; throw Error('No IDB during emergency export'); };
  });
  const copy = await emergencyCopy(page);
  expect(await page.evaluate(() => emergencyIDBCalls)).toBe(0);
  expect(copy.format).toBe('kartochnaya-project-v1');
  expect(copy.documents.find(d => d.id === x.id).elements).toHaveLength(1);
  expect(copy.documents.find(d => d.id === y.id).elements).toHaveLength(1);
  expect(copy.documents).toHaveLength(3);
  await page.evaluate(() => { IDBDatabase.prototype.transaction = emergencyTransaction; saveAudit.fail = false; });
  await page.locator('#documentTabsHome').click();
  await expect(page.locator('#homeScreen')).toBeVisible();
  const before = await records(page, 'projects');
  expect(copy.project.resources).toEqual(before.find(p => p.id === copy.project.id).resources);
  expect(copy.project.resourceFolders).toEqual(before.find(p => p.id === copy.project.id).resourceFolders);
  expect(copy.fonts).toHaveLength(1);
  expect(copy.fonts).toEqual(await records(page, 'fonts'));
  await page.locator('[data-home-nav=export]').click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Импорт JSON', exact: true }).click();
  await (await chooser).setFiles({ name: 'emergency.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(copy)) });
  await expect(page.locator('#toast')).toContainText('Импортировано проектов: 1');
  expect(await records(page, 'projects')).toHaveLength(before.length + 1);
  const after = await records(page, 'docs');
  for (const doc of copy.documents) expect(after.some(d => d.id !== doc.id && d.title === doc.title && JSON.stringify(d.elements.map(({ id, ...element }) => element)) === JSON.stringify(doc.elements.map(({ id, ...element }) => element)))).toBeTruthy();
  expect(after.some(d => d.id === x.id)).toBeTruthy();
});

test('emergency action is usable on phone with unavailable IndexedDB; cancel and preparation failure never report success', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'indexedDB', { get() { throw new DOMException('Synthetic denial', 'SecurityError'); } }));
  await openHome(page);
  await createDocument(page, 'Memory only');
  await addShape(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const button = page.locator('#emergencyExportBtn');
  await expect(button).toBeInViewport();
  let downloads = 0;
  page.on('download', () => downloads++);
  page.once('dialog', dialog => dialog.dismiss());
  await button.click();
  expect(downloads).toBe(0);
  const copy = await emergencyCopy(page);
  expect(copy.documents[0].elements).toHaveLength(1);
  // Fail JSON preparation without modifying application data or exposing internals.
  await page.evaluate(() => {
    const stringify = JSON.stringify;
    JSON.stringify = function (value, ...args) {
      if (value?.format === 'kartochnaya-project-v1') throw Error('Synthetic JSON failure');
      return stringify(value, ...args);
    };
    const report = console.error;
    console.error = function (error, ...args) {
      // This is the exact error deliberately injected above. All unexpected
      // console errors must still reach the shared Playwright error guard.
      if (error?.message === 'Synthetic JSON failure') { window.emergencyError = error.message; return; }
      return report.call(this, error, ...args);
    };
    // A pending IndexedDB write may report its own failure immediately after
    // the export toast. Capture each actual toast text rather than assuming
    // the export owns the shared notification surface indefinitely.
    window.emergencyToasts = [];
    const toast = document.querySelector('#toast');
    new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) {
        if (node.textContent) window.emergencyToasts.push(node.textContent);
      }
    }).observe(toast, { childList: true });
  });
  page.once('dialog', dialog => dialog.accept());
  await button.click();
  await expect.poll(() => page.evaluate(() => window.emergencyToasts)).toContain('Ошибка подготовки JSON: Synthetic JSON failure');
  expect(await page.evaluate(() => window.emergencyError)).toBe('Synthetic JSON failure');
  expect(await page.evaluate(() => window.emergencyToasts)).not.toContain('Аварийный JSON проекта подготовлен');
  expect(downloads).toBe(1);
});

test('emergency action disappears after the failed document saves normally', async ({ page }) => {
  await observe(page); await openHome(page); await createDocument(page, 'Recovered'); await saved(page);
  await page.evaluate(() => saveAudit.fail = true);
  await addShape(page);
  await expect(page.locator('#emergencyExportBtn')).toBeVisible();
  await openDesktopExport(page);
  await page.locator('#documentZipExportBtn').click();
  await expect(page.locator('#zipStatus')).toContainText('Сохранение и создание копии не подтверждены');
  await page.locator('#zipCancel').click();
  await page.evaluate(() => saveAudit.fail = false);
  await addShape(page); await saved(page);
  await expect(page.locator('#emergencyExportBtn')).toBeHidden();
});

async function unloadBlocked(page) {
  return page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
}

test('UX-002 abort after request success protects dormant tabs, export and retry', async ({ page }) => {
  await observe(page);
  await openHome(page);
  await createDocument(page, 'Protected');
  await saved(page);
  const x = await exportedDocument(page);
  await home(page);
  await createDocument(page, 'Unaffected');
  await saved(page);
  const y = await exportedDocument(page);
  await page.locator(`[data-tab-id="${x.id}"]`).click();
  await page.evaluate(() => { saveAudit.fail = true; });
  await addShape(page);
  await expect(page.locator('#saveStatus')).toContainText('Ошибка сохранения');
  expect((await audit(page)).aborts.some(tx => tx.stores.includes('docs'))).toBe(true);
  expect((await records(page, 'docs')).find(d => d.id === x.id)).toEqual(x);
  expect(await unloadBlocked(page)).toBe(true);
  await home(page);
  expect(await unloadBlocked(page)).toBe(true);
  await page.locator(`[data-tab-id="${y.id}"]`).click();
  await saved(page);
  expect(await unloadBlocked(page)).toBe(true);
  await expect(page.locator('#retryLocalSave')).toBeHidden();
  await page.locator(`[data-tab-id="${x.id}"]`).click();
  const copy = await emergencyCopy(page);
  const latest = copy.documents.find(d => d.id === x.id);
  expect(latest.elements).toHaveLength(1);
  await page.evaluate(() => { saveAudit.fail = false; });
  await page.locator('#retryLocalSave').click();
  await saved(page);
  expect(await unloadBlocked(page)).toBe(false);
  await expect(page.locator('#emergencyExportBtn')).toBeHidden();
  await page.reload();
  const docs = await records(page, 'docs');
  expect(docs.find(d => d.id === x.id)).toEqual(latest);
  expect(docs.find(d => d.id === y.id)).toEqual(y);
});

for (const event of ['visibilitychange', 'pagehide']) {
  test(`UX-002 ${event} starts a debounced write early and pending protects exit`, async ({ page }) => {
    await observe(page);
    await openHome(page);
    await createDocument(page, event);
    await saved(page);
    await reset(page);
    await page.locator('#dockShapes').click();
    const writes = await page.locator('[data-tray-shape="basic0"]').evaluate((button, event) => {
      saveAudit.hold = true;
      button.click();
      if (event === 'visibilitychange') {
        Object.defineProperty(document, 'hidden', { value: true, configurable: true });
        document.dispatchEvent(new Event(event));
        delete document.hidden;
      } else window.dispatchEvent(new Event(event));
      return saveAudit.operations.filter(op => op.store === 'docs' && op.method === 'put').length;
    }, event);
    expect(writes).toBe(1);
    await expect.poll(() => page.evaluate(() => saveAudit.releases.length)).toBe(1);
    expect(await unloadBlocked(page)).toBe(true);
    await release(page);
    await saved(page);
    expect(await unloadBlocked(page)).toBe(false);
    expect(docWrites(await audit(page))).toBe(1);
    expect((await records(page, 'docs')).find(d => d.title === event).elements).toHaveLength(1);
  });
}

test('UX-011 phone shows local confirmation, quota error and reachable retry', async ({ page }) => {
  await openHome(page);
  await createDocument(page, 'Quota');
  await saved(page);
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'docs') throw new DOMException('Quota exceeded', 'QuotaExceededError');
      return put.apply(this, args);
    };
    window.restoreSave = () => { IDBObjectStore.prototype.put = put; };
  });
  await addShape(page);
  await expect(page.locator('#saveStatus')).toContainText('Ошибка сохранения');
  await page.setViewportSize({ width: 320, height: 640 });
  await expect(page.locator('#mobileSaveStatus')).toContainText('Ошибка');
  expect(await unloadBlocked(page)).toBe(true);
  await expect(page.locator('#emergencyExportBtn')).toBeInViewport({ ratio: 1 });
  await page.evaluate(() => restoreSave());
  await page.locator('#retryLocalSave').click();
  await saved(page);
  await expect(page.locator('#mobileSaveStatus')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#mobileSaveStatus')).toContainText(/На устройстве · \d\d:\d\d/);
  expect(await unloadBlocked(page)).toBe(false);
});

test('UX-002 request error then Undo exports the working copy behind the preview', async ({ page }) => {
  await openHome(page);
  await createDocument(page, 'Preview');
  await saved(page);
  const x = await exportedDocument(page);
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      // Existing key generates a genuine asynchronous ConstraintError.
      return this.name === 'docs' ? this.add(...args) : put.apply(this, args);
    };
    window.restoreSave = () => { IDBObjectStore.prototype.put = put; };
  });
  await addShape(page);
  await expect(page.locator('#saveStatus')).toContainText('Ошибка сохранения');
  await page.locator('#undoBtn').click();
  await expect(page.locator('#saveStatus')).toContainText('предпросмотр');
  const copy = await emergencyCopy(page);
  const working = copy.documents.find(d => d.id === x.id);
  expect(working.elements).toHaveLength(1);
  expect((await records(page, 'docs')).find(d => d.id === x.id)).toEqual(x);
  expect(await unloadBlocked(page)).toBe(true);
  await page.evaluate(() => restoreSave());
  await page.locator('#retryLocalSave').click();
  await saved(page);
  expect((await records(page, 'docs')).find(d => d.id === x.id).elements).toEqual(working.elements);
  await page.locator('#undoBtn').click();
  await expect(page.locator('#saveStatus')).toContainText('предпросмотр');
  expect(await unloadBlocked(page)).toBe(false);
});

test('UX-002 unfinished text composition protects exit without committing the field', async ({ page }) => {
  await openHome(page, '/?experimentalTextWysiwyg=0');
  await createDocument(page, 'Input');
  await createText(page, 'Confirmed');
  await saved(page);
  const x = await exportedDocument(page);
  const point = await canvasPoint(page, 65, 60);
  await page.mouse.dblclick(point.x, point.y);
  const editor = page.locator('#inlineText');
  await expect(editor).toBeFocused();
  await editor.evaluate(input => {
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    input.value = 'Draft';
  });
  expect(await unloadBlocked(page)).toBe(true);
  await expect(editor).toHaveValue('Draft');
  expect((await records(page, 'docs')).find(d => d.id === x.id)).toEqual(x);
  await editor.evaluate(input => {
    input.value = 'Confirmed';
    input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
  });
  expect(await unloadBlocked(page)).toBe(false);
});

test('UX-002 cancelled Alt drag in inspector never reaches history or IndexedDB', async ({page}) => {
  await observe(page);
  await openHome(page);
  await createDocument(page, 'Scrub');
  await addShape(page);
  await saved(page);
  const x = page.locator('#inspector [data-key=x]');
  const initial = await x.inputValue();
  const history = page.locator('#historyEntries button');
  const steps = await history.count();
  const record = async () => (await records(page,'docs')).find(d => d.title === 'Scrub');
  const before = await record();
  await reset(page);

  async function drag() {
    await x.scrollIntoViewIfNeeded();
    const box = await x.boundingBox();
    await page.keyboard.down('Alt');
    await page.mouse.move(box.x + 12, box.y + 10);
    await x.evaluate(field=>field.addEventListener('pointerdown', event=>{
      field.dataset.testPointerId=event.pointerId;
    },{once:true}));
    await page.mouse.down();
    await page.mouse.move(box.x + 52, box.y + 10);
    await expect(x).not.toHaveValue(initial);
    return Number(await x.getAttribute('data-test-pointer-id'));
  }
  async function releaseMouse() {
    await page.mouse.up();
    await page.keyboard.up('Alt');
  }
  for (const reason of ['pointercancel','lostpointercapture','blur','Escape']) {
    const pointerId=await drag();
    await x.dispatchEvent('pointercancel',{pointerId:pointerId+100});
    await expect(x).toHaveClass(/scrubbing/);
    if (reason === 'blur') await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    else if (reason === 'Escape') await page.keyboard.press('Escape');
    else await x.dispatchEvent(reason,{pointerId});
    await releaseMouse();
    await expect(x).toHaveValue(initial);
    await expect(history).toHaveCount(steps);
  }
  await page.waitForTimeout(600);
  expect(docWrites(await audit(page))).toBe(0);
  expect(await record()).toEqual(before);
  await drag();
  const changed = Number(await x.inputValue());
  await releaseMouse();
  await saved(page);
  await expect(history).toHaveCount(steps+1);
  expect((await record()).elements[0].x).toBe(changed);
});

test('UX-002 an active text draft in a clean history preview protects exit', async ({page}) => {
  await openHome(page, '/?experimentalTextWysiwyg=0');
  await createDocument(page, 'Preview input');
  await createText(page, 'Initial');
  await saved(page);
  const x = await exportedDocument(page);
  await page.reload();
  await openLibraryDocument(page, x.id);
  await addShape(page);
  await saved(page);
  const working = (await records(page, 'docs')).find(d => d.id === x.id);
  await page.locator('#undoBtn').click();
  await expect(page.locator('#saveStatus')).toContainText('предпросмотр');
  expect(await unloadBlocked(page)).toBe(false);
  const point = await canvasPoint(page, 65, 60);
  await page.mouse.dblclick(point.x, point.y);
  const editor = page.locator('#inlineText');
  await editor.fill('Changed');
  expect(await unloadBlocked(page)).toBe(true);
  await expect(editor).toHaveValue('Changed');
  expect((await records(page, 'docs')).find(d => d.id === x.id)).toEqual(working);
});

async function importTwoPhotoDocs(page, titleA = 'Doc A Crop') {
  const src = 'data:image/png;base64,' + (await readFile(fixturePath('sample.png'))).toString('base64');
  const makeDoc = (id, title) => ({
    id, projectId: 'p-crop-zip', title, type: 'template', width: 400, height: 300,
    background: '#ffffff', backgroundAlpha: 100, createdAt: 1, updatedAt: 1, groups: [],
    elements: [{
      id: 'photo-' + id, name: 'Photo', type: 'rect', x: 80, y: 60, w: 220, h: 160,
      rotation: 0, opacity: 100, visible: true, locked: false, fillType: 'image', fillOpacity: 100,
      fill: '#ffffff', stroke: '#000000', strokeWidth: 0, corner: 0,
      imageSrc: src, imageFit: 'fill', cropX: 0, cropY: 0, cropZoom: 1, cropRotation: 0,
    }],
  });
  await importPayload(page, {
    format: 'kartochnaya-project-v1',
    project: { id: 'p-crop-zip', name: 'CropZIP', resources: [], resourceFolders: [] },
    documents: [makeDoc('crop-zip-a', titleA), makeDoc('crop-zip-b', 'Doc B Other')],
    fonts: [],
  });
  await expect(page.locator('#toast')).toContainText('Импортировано проектов');
  const docs = await records(page, 'docs');
  return {
    docA: docs.find(d => d.title === titleA),
    docB: docs.find(d => d.title === 'Doc B Other'),
  };
}

async function openCropAndDrag(page, dx = 45, dy = 25) {
  await page.locator('#inspector [data-action="toggleCrop"]').click();
  const preview = page.locator('#cropPreview');
  await expect(page.locator('#cropActions')).toBeVisible();
  await expect(preview).toBeVisible();
  await expect.poll(() => preview.evaluate(el => el.width > 80 && el.height > 80)).toBe(true);
  const box = await preview.boundingBox();
  const sx = box.x + box.width / 2, sy = box.y + box.height / 2;
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  await page.mouse.move(sx + dx, sy + dy, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => {
    const el = (await exportedDocument(page)).elements[0];
    return Math.abs(el.cropX) > 1 && Math.abs(el.cropY) > 1;
  }).toBe(true);
  return (await exportedDocument(page)).elements[0];
}

test('FIX-UX-1-R3 P1: ZIP blocks unfinished crop in active and background tabs without persisting draft', async ({ page }) => {
  await openHome(page);
  const title = 'Doc A Crop · ' + 'Серия летних открыток '.repeat(7).trim();
  const { docA, docB } = await importTwoPhotoDocs(page, title);
  await openLibraryDocument(page, docA.id);
  const photoA = docA.elements[0].id;
  await page.locator(`#layers [data-layer="${photoA}"] .layer-name`).click();
  const baseline = (await records(page, 'docs')).find(d => d.id === docA.id).elements[0];
  expect(baseline.cropX).toBe(0);
  expect(baseline.cropY).toBe(0);

  let downloads = 0;
  page.on('download', () => { downloads++; });

  // The actual desktop entry must not download or commit an unfinished crop.
  const dragged1 = await openCropAndDrag(page, 48, 28);
  downloads = 0;
  for (const id of ['exportBtn', 'documentJsonExportBtn', 'figmaExportBtn']) {
    await openDesktopExport(page);
    await page.locator('#' + id).click();
    await expect(page.locator('#toast')).toContainText('Завершите или отмените кадрирование');
    await expect(page.locator('#cropActions')).toBeVisible();
  }
  const desktopViewport = page.viewportSize();
  await page.setViewportSize({width:320,height:640});
  const notice = page.locator('#toast');
  await expect(notice).toContainText(title);
  const {x, width, height} = await notice.boundingBox();
  expect(x).toBeGreaterThanOrEqual(12);
  expect(x + width).toBeLessThanOrEqual(308);
  expect(width).toBeGreaterThanOrEqual(280);
  expect(height).toBeLessThan(192);
  await page.setViewportSize(desktopViewport);

  await openDesktopExport(page);
  await page.locator('#documentNativeExportBtn').click();
  await expect(page.locator('#toast')).toContainText('Заверши правку');
  await openDesktopExport(page);
  await page.locator('#documentZipExportBtn').click();
  await expect(page.locator('#zipBackupDialog')).toBeVisible();
  await expect(page.locator('#zipStatus')).toContainText('Doc A Crop');
  await expect(page.locator('#zipStatus')).toContainText('кадрирование');
  await expect(page.locator('#zipConfirm')).toBeDisabled();
  expect(downloads).toBe(0);
  await page.locator('#zipCancel').click();
  await expect(page.locator('#cropActions')).toBeVisible();
  let storedA = (await records(page, 'docs')).find(d => d.id === docA.id).elements[0];
  expect(storedA.cropX).toBe(0);
  expect(storedA.cropY).toBe(0);
  expect(storedA.imageFit).toBe('fill');

  // Background tab crop blocks ZIP after switching to Doc B and Home -> Data.
  await page.locator('#documentTabsHome').click();
  await openLibraryDocument(page, docB.id);
  await page.locator('#documentTabsHome').click();
  await page.locator('[data-home-nav=data]').click();
  await page.locator('#zipStorage').click();
  await expect(page.locator('#zipStatus')).toContainText('Doc A Crop');
  await expect(page.locator('#zipStatus')).toContainText('кадрирование');
  await expect(page.locator('#zipConfirm')).toBeDisabled();
  expect(downloads).toBe(0);
  await page.locator('#zipCancel').click();

  // Verify IndexedDB was untouched and Doc A is still in crop mode with its draft.
  storedA = (await records(page, 'docs')).find(d => d.id === docA.id).elements[0];
  expect(storedA.cropX).toBe(0);
  expect(storedA.cropY).toBe(0);
  expect(storedA.imageFit).toBe('fill');
  await page.locator(`[data-tab-id="${docA.id}"]`).click();
  await expect(page.locator('#cropActions')).toBeVisible();
  const resumed = (await exportedDocument(page)).elements[0];
  expect(resumed.cropX).toBe(dragged1.cropX);
  expect(resumed.cropY).toBe(dragged1.cropY);

  // Explicit cancel unblocks ZIP and preserves original cropX=0, cropY=0.
  await page.locator('#cropCancelBtn').click();
  await expect(page.locator('#cropActions')).toBeHidden();
  await saved(page);
  await page.locator('#documentTabsHome').click();
  await page.locator('[data-home-nav=data]').click();
  await page.locator('#zipStorage').click();
  await expect(page.locator('#zipConfirm')).toBeEnabled();
  const dl1 = page.waitForEvent('download');
  await page.locator('#zipConfirm').click();
  const bytes1 = await readFile(await (await dl1).path());
  const parsed1 = await (await import('../src/backup/archive.mjs')).readBackup(bytes1);
  const zipDoc1 = parsed1.data.docs.find(d => d.id === docA.id).elements[0];
  expect(zipDoc1.cropX).toBe(0);
  expect(zipDoc1.cropY).toBe(0);
  await page.locator('#zipCancel').click();

  // Re-enter crop, drag, switch to Doc B (blocked), then return & confirm -> ZIP includes new crop.
  await page.locator(`[data-tab-id="${docA.id}"]`).click();
  const dragged2 = await openCropAndDrag(page, 52, 30);
  await page.locator(`[data-tab-id="${docB.id}"]`).click();
  await page.locator('#documentTabsHome').click();
  await page.locator('[data-home-nav=data]').click();
  await page.locator('#zipStorage').click();
  await expect(page.locator('#zipStatus')).toContainText('Doc A Crop');
  await expect(page.locator('#zipConfirm')).toBeDisabled();
  await page.locator('#zipCancel').click();
  storedA = (await records(page, 'docs')).find(d => d.id === docA.id).elements[0];
  expect(storedA.cropX).toBe(0);
  expect(storedA.cropY).toBe(0);

  await page.locator(`[data-tab-id="${docA.id}"]`).click();
  await expect(page.locator('#cropActions')).toBeVisible();
  await page.locator('#cropDoneBtn').click();
  await expect(page.locator('#cropActions')).toBeHidden();
  await saved(page);
  storedA = (await records(page, 'docs')).find(d => d.id === docA.id).elements[0];
  expect(storedA.cropX).toBe(dragged2.cropX);
  expect(storedA.cropY).toBe(dragged2.cropY);

  await page.locator('#documentTabsHome').click();
  await page.locator('[data-home-nav=data]').click();
  await page.locator('#zipStorage').click();
  await expect(page.locator('#zipConfirm')).toBeEnabled();
  const dl2 = page.waitForEvent('download');
  await page.locator('#zipConfirm').click();
  const bytes2 = await readFile(await (await dl2).path());
  const parsed2 = await (await import('../src/backup/archive.mjs')).readBackup(bytes2);
  const zipDoc2 = parsed2.data.docs.find(d => d.id === docA.id).elements[0];
  expect(zipDoc2.cropX).toBe(dragged2.cropX);
  expect(zipDoc2.cropY).toBe(dragged2.cropY);
  await page.locator('#zipCancel').click();
});
