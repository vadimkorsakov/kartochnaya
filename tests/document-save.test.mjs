import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { indexedDB } from "fake-indexeddb";
import { runStoreRequest } from "../src/storage/indexeddb.mjs";

// Exercise the actual editor functions without exposing production internals.
const source = await readFile(
  new URL("../src/editor.js", import.meta.url),
  "utf8",
);
const committedRead=source.slice(source.indexOf('function mobileTextConfirmedDocument('),source.indexOf('function mobileTextGestureValid('));
const cropProjection=source.slice(source.indexOf('const CROP_FIELDS='),source.indexOf('function isCropDrag('));
const saving = 'let mobileTextGesture=null;\n'+committedRead+cropProjection+source.slice(
  source.indexOf("const documentSaves="),
  source.indexOf("function add(type)"),
);
const exchangeSaving = source.slice(source.indexOf('async function saveFigmaDocuments('),
  source.indexOf('const figmaExchange=installFigmaExchange('));
const A = { id: "x", projectId: "p", text: "A" },
  B = { ...A, text: "B" },
  C = { ...A, text: "C" };
async function harness() {
  const db = await new Promise((resolve, reject) => {
    const r = indexedDB.open(crypto.randomUUID(), 3);
    r.onupgradeneeded = () =>
      r.result.createObjectStore("docs", { keyPath: "id" });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  const calls = [],
    gates = [],
    status = { textContent: "" };
  let hold = false,
    fail = false;
  const app = { db, docs: [], doc: structuredClone(A), projects: [{ id: 'p', createdAt: 1 }] };
  const ctx = vm.createContext({
    app,
    JSON,
    Map,
    Promise,
    AbortController,
    workspaceBarrier: { track: (p) => p },
    clone: structuredClone,
    clearTimeout,
    setTimeout,
    replacementSealed: false,
    replacementFrozen: false,
    projectOperation: false,
    deletingProjectId: null,
    deletedProjectIds: new Set(),
    boundarySyncDoc() {},
    syncCurrentSlide() {},
    syncAutoCardTitle() {},
    toast() {},
    workspaceInstances: { writable: () => true },
    documentTabSession: { tabs: [] },
    figmaContext: () => ({ doc: app.doc, db: app.db }),
    canvasGraphIds: doc => [doc.id],
    exchangeFail: code => { throw Object.assign(new Error(code), { code }); },
    commitExchangeDocuments: (db, target, docs, checkCurrent) => {
      checkCurrent();
      return runStoreRequest(db, 'docs', 'readwrite', store => store.add(docs[0]));
    },
    $: () => status,
    dbOp: async (store, mode, fn, signal) => {
      calls.push(structuredClone(app.doc));
      if (hold) await new Promise((resolve) => gates.push(resolve));
      if (fail) throw Error("injected");
      return runStoreRequest(db, store, mode, fn, signal);
    },
  });
  vm.runInContext(
    saving + exchangeSaving +
      ";globalThis.api={saveState,saveDocumentSnapshot,flushSave,saveSoon,refreshSaveStatus,saveFigmaDocuments};",
    ctx,
  );
  const api = ctx.api;
  return {
    ctx,
    app,
    api,
    calls,
    gates,
    status,
    hold: () => (hold = true),
    releaseReverse: () => {
      hold = false;
      gates
        .splice(0)
        .reverse()
        .forEach((f) => f());
    },
    release: () => {
      hold = false;
      gates.splice(0).forEach((f) => f());
    },
    fail: (v) => (fail = v),
    importCopy: id => api.saveFigmaDocuments(app.projects[0], [{ ...A, id }], ctx.figmaContext(), { aborted: false }, () => {}),
    all: () => runStoreRequest(db, "docs", "readonly", (s) => s.getAll()),
    read: () => runStoreRequest(db, "docs", "readonly", (s) => s.get("x")),
  };
}
test("confirmed identical snapshots cause no second transaction", async () => {
  const h = await harness();
  assert.equal(await h.api.saveDocumentSnapshot(A), true);
  assert.equal(await h.api.flushSave(), true);
  assert.equal(h.calls.length, 1);
  assert.deepEqual(await h.read(), A);
});
test("Figma import confirms the changed in-memory snapshot before creating a copy", async () => {
  const h = await harness();
  h.hold();
  const importing = h.importCopy('first');
  assert.equal(h.calls.length, 1);
  h.app.doc.text = 'changed while the first write was pending';
  h.release();
  await importing;
  await h.importCopy('second');
  assert.equal(h.calls.length, 2);
  assert.deepEqual((await h.all()).map(doc => doc.id), ['first', 'second', 'x']);
  assert.equal((await h.read()).text, h.app.doc.text);
});

test("Figma import exposes a write failure and makes no copy before explicit retry", async () => {
  const h = await harness();
  h.fail(true);
  await assert.rejects(h.importCopy('first'), { code: 'import.flush-write' });
  assert.deepEqual(await h.all(), []);
  assert.equal(h.calls.length, 1);
  h.fail(false);
  await h.importCopy('second');
  assert.deepEqual((await h.all()).map(doc => doc.id), ['second', 'x']);
});
test("A → A pending snapshot deduplicates and waits for confirmation", async () => {
  const h = await harness();
  h.hold();
  const a = h.api.saveDocumentSnapshot(A),
    b = h.api.saveDocumentSnapshot(A);
  assert.equal(h.app.docs.length, 0);
  assert.equal(h.calls.length, 1);
  h.release();
  assert.equal(await a, true);
  assert.equal(await b, true);
  assert.deepEqual(await h.read(), A);
});
test("A → B → C writes serialize even if upstream async work could finish backwards", async () => {
  const h = await harness();
  h.hold();
  const a = h.api.saveDocumentSnapshot(A),
    b = h.api.saveDocumentSnapshot(B),
    c = h.api.saveDocumentSnapshot(C);
  await new Promise((r) => setImmediate(r));
  assert.equal(h.calls.length, 1);
  h.release();
  await Promise.all([a, b, c]);
  assert.deepEqual(await h.read(), C);
  assert.deepEqual(h.app.docs[0], C);
});
test("A confirmation cannot confirm edited B; explicit flush saves B", async () => {
  const h = await harness();
  h.hold();
  const a = h.api.flushSave();
  h.app.doc = structuredClone(B);
  h.api.saveState("x").revision++;
  h.release();
  assert.equal(await a, false);
  h.api.refreshSaveStatus();
  assert.equal(h.status.textContent, "Сохраняем…");
  assert.equal(await h.api.flushSave(), true);
  assert.deepEqual(await h.read(), B);
});
test("A → B → A must persist A after the outstanding B", async () => {
  const h = await harness();
  await h.api.saveDocumentSnapshot(A);
  h.hold();
  const b = h.api.saveDocumentSnapshot(B),
    a = h.api.saveDocumentSnapshot(A);
  h.release();
  await Promise.all([b, a]);
  assert.deepEqual(await h.read(), A);
  assert.deepEqual(h.app.docs[0], A);
});
test("failure retains confirmed memory and explicit retry succeeds", async () => {
  const h = await harness();
  await h.api.saveDocumentSnapshot(A);
  h.app.doc = structuredClone(B);
  h.fail(true);
  assert.equal(await h.api.flushSave(), false);
  h.api.refreshSaveStatus();
  assert.match(h.status.textContent, /Ошибка/);
  assert.deepEqual(h.app.docs[0], A);
  assert.deepEqual(await h.read(), A);
  h.fail(false);
  assert.equal(await h.api.flushSave(), true);
  assert.deepEqual(await h.read(), B);
});
test("saveSoon preserves an observable error until successful retry", async () => {
  const h = await harness();
  h.fail(true);
  await h.api.flushSave();
  h.api.saveSoon();
  clearTimeout(h.app.saveTimer);
  assert.ok(h.api.saveState("x").error);
});
test("old X confirmation cannot replace active Y status", async () => {
  const h = await harness();
  h.hold();
  const a = h.api.flushSave();
  h.app.doc = { id: "y", projectId: "p", text: "Y" };
  h.api.refreshSaveStatus();
  h.release();
  assert.equal(await a, false);
  assert.equal(h.status.textContent, "Сохраняем…");
  assert.deepEqual(h.app.docs[0], A);
});
test("queued write rechecks deletion / workspace seals before issuing transaction", async () => {
  for (const flag of ["deletingProjectId", "replacementSealed"]) {
    const h = await harness();
    h.hold();
    const a = h.api.saveDocumentSnapshot(A),
      b = h.api.saveDocumentSnapshot(B);
    h.ctx[flag] = flag === "deletingProjectId" ? "p" : true;
    h.release();
    await a;
    assert.equal(await b, false);
    assert.equal(h.calls.length, 1);
    assert.deepEqual(await h.read(), A);
  }
});
test("reverse upstream releases cannot leave IndexedDB older than confirmed memory", async () => {
  const h = await harness();
  h.hold();
  const a = h.api.saveDocumentSnapshot(A),
    b = h.api.saveDocumentSnapshot(B),
    c = h.api.saveDocumentSnapshot(C);
  h.releaseReverse();
  await Promise.all([a, b, c]);
  assert.deepEqual(await h.read(), C);
  assert.deepEqual(h.app.docs[0], C);
});
test("returning to an already confirmed snapshot after a failed different write needs no retry transaction", async () => {
  const h = await harness();
  await h.api.saveDocumentSnapshot(A);
  h.fail(true);
  await h.api.saveDocumentSnapshot(B);
  h.app.doc = structuredClone(A);
  h.fail(false);
  assert.equal(await h.api.flushSave(), true);
  assert.equal(h.calls.length, 2);
  assert.equal(h.api.saveState("x").error, null);
  assert.equal(h.status.textContent, "Сохранено на этом устройстве");
  assert.deepEqual(await h.read(), A);
});

test("two edits before debounce queue exactly the latest snapshot", async () => {
  const h = await harness();
  await h.api.flushSave();
  h.app.doc = structuredClone(B);
  h.api.saveSoon();
  h.app.doc = structuredClone(C);
  h.api.saveSoon();
  assert.equal(h.calls.length, 1);
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(h.calls.length, 2);
  assert.deepEqual(await h.read(), C);
});

test('real save FIFO filters active range previews in root and slide, then publishes the finished result',async()=>{
 const h=await harness();
 const before={id:'text',text:'АБ',fontSize:24,textRuns:[{start:1,end:2,style:{underline:true}}]};
 h.app.doc={id:'x',projectId:'p',type:'card',activeSlideIndex:0,elements:[structuredClone(before)],slides:[{elements:[structuredClone(before)]}]};
 await h.api.flushSave();
 h.ctx.origin=structuredClone(before);
 vm.runInContext("mobileTextGesture={doc:app.doc,element:app.doc.elements[0],before:origin,fields:new Set(['textRuns','textRunsBaseFontSize']),slideIndex:0}",h.ctx);
 h.app.doc.elements[0].textRuns=[{start:0,end:2,style:{fontSize:42}}];h.app.doc.elements[0].textRunsBaseFontSize=24;
 h.app.doc.slides[0].elements=structuredClone(h.app.doc.elements);
 assert.equal(await h.api.flushSave(),true);
 let stored=await h.read();assert.deepEqual(stored.elements,[before]);assert.deepEqual(stored.slides[0].elements,[before]);
 h.app.doc.title='Confirmed unrelated title';h.hold();const old=h.api.saveDocumentSnapshot(structuredClone(h.app.doc));assert.equal(h.gates.length,1);
 vm.runInContext('mobileTextGesture=null',h.ctx);
 const finish=h.api.flushSave();h.release();assert.equal(await old,true);assert.equal(await finish,true);
 stored=await h.read();assert.deepEqual(stored.elements,h.app.doc.elements);assert.deepEqual(stored.slides,h.app.doc.slides);
});

test('C6: a quota error leaves the edit live, the prior snapshot committed and a retry possible', async () => {
  const h = await harness();
  assert.equal(await h.api.saveDocumentSnapshot(A),true);
  const write = h.ctx.dbOp;
  let warning;
  h.ctx.toast = text=>{ warning = text; };
  h.ctx.dbOp = async ()=>{ throw new DOMException('Full','QuotaExceededError'); };
  h.app.doc = structuredClone(B);
  assert.equal(await h.api.saveDocumentSnapshot(B),false);
  assert.deepEqual(h.app.doc,B);
  assert.deepEqual(await h.read(),A);
  assert.match(h.status.textContent,/Ошибка сохранения/);
  assert.match(warning,/\.kartodoc.*кэш/);
  h.ctx.dbOp = write;
  assert.equal(await h.api.flushSave(),true);
  assert.deepEqual(await h.read(),B);
});

test('UX-002 a delayed save cannot persist a pointer preview that is subsequently cancelled', async () => {
  const h = await harness();
  await h.api.flushSave();
  let tick;
  h.ctx.setTimeout = callback => { tick = callback; return 1; };
  h.ctx.clearTimeout = () => { tick = null; };
  h.app.doc = structuredClone(B);
  h.api.saveSoon();
  h.app.drag = { type: 'move' };
  h.app.doc.text = 'transient pointer preview';
  await tick();
  assert.equal(h.calls.length, 1);
  assert.deepEqual(await h.read(), A);
  h.app.doc.text = B.text;
  h.app.drag = null;
  await tick();
  assert.deepEqual(await h.read(), B);
  assert.equal(h.calls.length, 2);
});

test('crop projection strips only owner fields from root and owning slide before queueing', async () => {
  const h=await harness();
  const before={imageFit:'fill',cropX:0,cropY:0,cropZoom:1};
  const layer={id:'photo',...before,cropX:21,cropY:-8,cropZoom:1.6,cropFlipY:true,locked:true};
  const other={id:'other',visible:false,cropX:99};
  h.app.doc={...A,activeSlideIndex:1,elements:[layer,other],slides:[{elements:[{...layer,cropX:75}]},{elements:[structuredClone(layer),structuredClone(other)]}]};
  h.app.cropMode=true;
  h.app.cropSession={id:1,docId:'x',slideIndex:1,elementId:'photo',before};
  h.hold();
  const pending=h.api.saveDocumentSnapshot(h.app.doc);
  layer.cropX=48;
  h.release();
  assert.equal(await pending,true);
  const stored=await h.read();
  assert.equal(stored.elements[0].cropX,0);
  assert.equal(stored.elements[0].cropFlipY,undefined);
  assert.equal(stored.elements[0].locked,true);
  assert.equal(stored.elements[1].visible,false);
  assert.equal(stored.elements[1].cropX,99);
  assert.equal(stored.slides[1].elements[0].cropX,0);
  assert.equal(stored.slides[0].elements[0].cropX,75);
  assert.equal(layer.cropX,48);
});

test('dormant crop projection uses that document session while another document is active', async () => {
  const h=await harness();
  const doc={...A,elements:[{id:'photo',imageFit:'crop',cropX:25},{id:'other',visible:false}]};
  h.ctx.documentTabSession.tabs.push({id:'x',doc,view:{cropMode:true,cropSession:{id:5,docId:'x',slideIndex:0,elementId:'photo',before:{imageFit:'fill'}}}});
  h.app.doc={id:'active-other-document'};
  h.app.cropSession={id:6,docId:'active-other-document',slideIndex:0,elementId:'photo',before:{cropX:777}};
  assert.equal(await h.api.saveDocumentSnapshot(doc),true);
  const stored=await h.read();
  assert.deepEqual(stored.elements,[{id:'photo',imageFit:'fill'},{id:'other',visible:false}]);
  assert.equal(doc.elements[0].cropX,25);
});
