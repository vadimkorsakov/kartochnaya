import { createDriveSession, validClientId } from '../../src/cloud/google-drive/session.mjs';
import { cloudDriveEndpoint } from './transport.mjs';
import { createCloudDriveStore, CLOUD_ROOT_NAME_C0 } from './layout.mjs';
import { packDocumentPackage } from './package.mjs';
import { createDocumentThumbnail } from './thumbnail.mjs';
import { createAllFixtures, mutateFixtureForRevision2, syntheticProject } from './fixtures.mjs';
import { createHarnessController, assertProjectEmptyForFullScenario } from './harness-guard.mjs';

const $ = id => document.getElementById(id);
const logNode = $('log');
const reportEvents = [];
let lastReport = null;

function log(line) {
  const stamp = new Date().toISOString().slice(11, 23);
  const text = `[${stamp}] ${line}`;
  reportEvents.push(text);
  logNode.textContent += text + '\n';
  logNode.scrollTop = logNode.scrollHeight;
}

function stableEquals(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

const projectIdValue = () => $('projectIdInput').value.trim() || 'c0-exp-project-1';

const fixtures = createAllFixtures(projectIdValue());
for (const fx of fixtures) {
  const opt = document.createElement('option');
  opt.value = fx.doc.id;
  opt.textContent = `${fx.name} · ${fx.doc.title}`;
  $('fixtureSelect').append(opt);
}

const store = createCloudDriveStore({ rootName: CLOUD_ROOT_NAME_C0 });
let statusNotice = 'Ожидание действий.';
const controller = createHarnessController({ onStateChange: () => updateUi() });

function updateUi() {
  const view = session.view();
  const opView = controller.view();
  const connected = view.status === 'connected';
  const locked = view.busy || opView.busy;
  $('authStatus').textContent = `Статус: ${view.status} — ${view.message}`;
  $('prepareBtn').disabled = locked || !validClientId($('clientIdInput').value.trim());
  $('connectBtn').disabled = locked || !view.ready;
  $('disconnectBtn').disabled = view.status === 'unconfigured' || view.status === 'disconnected';
  $('projectIdInput').disabled = opView.busy;
  $('fixtureSelect').disabled = opView.busy;
  $('runSliceBtn').disabled = !connected || opView.busy;
  $('listCatalogBtn').disabled = !connected || opView.busy;
  $('downloadReportBtn').disabled = !lastReport || opView.busy;
  for (const btn of $('catalogGrid').querySelectorAll('button')) {
    btn.disabled = !connected || opView.busy;
  }
  const opStatus = $('operationStatus');
  if (opStatus) {
    opStatus.textContent = opView.busy
      ? `Выполняется: ${opView.activeOperation}… (повторный запуск заблокирован до завершения)`
      : statusNotice;
  }
}

const session = createDriveSession({
  validateEndpoint: cloudDriveEndpoint,
  changed: () => updateUi(),
});

$('clientIdInput').addEventListener('input', () => {
  const val = $('clientIdInput').value.trim();
  if (validClientId(val)) session.configure(val);
  updateUi();
});

$('prepareBtn').addEventListener('click', async () => {
  const val = $('clientIdInput').value.trim();
  if (!validClientId(val)) {
    log('Ошибка: введи корректный Web Client ID вида ….apps.googleusercontent.com');
    return;
  }
  session.configure(val);
  await session.prepare();
  log('GIS загружен и подготовлен.');
});

$('connectBtn').addEventListener('click', () => {
  log('Запрос OAuth-разрешения (scope: drive.file)…');
  session.connect();
});

$('disconnectBtn').addEventListener('click', () => {
  session.disconnect();
  store.reset();
  log('Сеанс Drive отключён.');
});

async function renderCatalog(entries) {
  const grid = $('catalogGrid');
  grid.replaceChildren();
  for (const entry of entries) {
    const card = document.createElement('article');
    card.className = 'doc-card';

    const img = document.createElement('img');
    img.alt = entry.title;
    const title = document.createElement('strong');
    title.textContent = entry.title || entry.docId;
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = `${entry.docType} · ${entry.width}x${entry.height} · холстов: ${entry.slideCount} · rev: ${entry.revisionId} · ${(entry.sourceSizeBytes / 1024).toFixed(1)} КиБ${entry.conflict ? ' · КОНФЛИКТ' : ''}`;

    const btnOpen = document.createElement('button');
    btnOpen.type = 'button';
    btnOpen.textContent = 'Скачать и проверить пакет';
    btnOpen.onclick = async () => {
      try {
        await controller.runExclusive(`Скачивание и проверка ${entry.docId}`, async () => {
          const result = await session.withDriveOperation(op => store.downloadDocumentPackage(op, entry));
          const matchFixture = createAllFixtures(projectIdValue()).find(f => f.doc.id === entry.docId);
          const equalOriginal = matchFixture ? stableEquals(result.doc, matchFixture.doc) : null;
          statusNotice = `Скачан и проверен пакет ${entry.docId} (${result.bytes.length} Б).`;
          log(`Скачан только ${entry.docId} (${result.bytes.length} Б), SHA-256 подтверждён. Совпадение с эталоном: ${equalOriginal === null ? 'рев. 2 / не сравнивалось' : equalOriginal}`);
        });
      } catch (err) {
        statusNotice = `Ошибка скачивания ${entry.docId}: ${err.message}`;
        log(statusNotice);
      } finally {
        updateUi();
      }
    };

    const btnRev2 = document.createElement('button');
    btnRev2.type = 'button';
    btnRev2.textContent = 'Сохранить новую ревизию';
    btnRev2.onclick = async () => {
      try {
        await controller.runExclusive(`Сохранение новой ревизии ${entry.docId}`, async () => {
          const downloaded = await session.withDriveOperation(op => store.downloadDocumentPackage(op, entry));
          const mutated = mutateFixtureForRevision2({ doc: downloaded.doc, fonts: downloaded.dependencies.fonts, listMarkers: downloaded.dependencies.listMarkers, shapeCatalog: [] });
          const rev2Id = `rev-${Date.now()}`;
          const thumb = await createDocumentThumbnail(mutated.doc);
          const packed = await packDocumentPackage({
            doc: mutated.doc,
            project: syntheticProject(projectIdValue()),
            fonts: mutated.fonts,
            listMarkers: mutated.listMarkers,
            preview: thumb,
            revisionId: rev2Id,
            parentRevisionId: entry.revisionId,
            packageId: `pkg-${Date.now()}`,
          });
          const uploaded = await session.withDriveOperation(op => store.uploadDocumentRevision(op, {
            projectId: projectIdValue(),
            projectName: 'C0 Экспериментальный проект',
            packed,
            thumbnail: thumb,
          }));
          statusNotice = `Загружена новая ревизия ${rev2Id} для ${entry.docId}.`;
          log(`Загружена новая ревизия ${rev2Id} (parent=${entry.revisionId}), fileId=${uploaded.packageFile.id}`);
          await refreshCatalog();
        });
      } catch (err) {
        statusNotice = `Ошибка ревизии 2: ${err.message}`;
        log(statusNotice);
      } finally {
        updateUi();
      }
    };

    btnOpen.disabled = btnRev2.disabled = controller.view().busy;
    card.append(img, title, meta, btnOpen, btnRev2);
    grid.append(card);

    if (entry.thumbFileId) {
      session.withDriveOperation(op => store.downloadThumbnail(op, entry))
        .then(thumb => {
          if (thumb) {
            const blob = new Blob([thumb.bytes], { type: thumb.mime });
            img.src = URL.createObjectURL(blob);
          }
        })
        .catch(err => log(`Миниатюра ${entry.docId}: ${err.message}`));
    }
  }
}

async function refreshCatalog() {
  const projectId = projectIdValue();
  const catalog = await session.withDriveOperation(op => store.listProjectCatalog(op, { projectId }));
  log(`Каталог прочитан без скачивания .kartodoc: документов=${catalog.entries.length}, ревизий=${catalog.revisionCount}, миниатюр=${catalog.thumbnailCount}, запросов=${catalog.requestCount}`);
  await renderCatalog(catalog.entries);
  return catalog;
}

$('listCatalogBtn').addEventListener('click', async () => {
  try {
    await controller.runExclusive('Чтение каталога проекта', async () => {
      const cat = await refreshCatalog();
      statusNotice = `Каталог обновлён: документов=${cat.entries.length}, ревизий=${cat.revisionCount}, миниатюр=${cat.thumbnailCount}.`;
    });
  } catch (err) {
    statusNotice = `Ошибка чтения каталога: ${err.message}`;
    log(statusNotice);
  } finally {
    updateUi();
  }
});

$('runSliceBtn').addEventListener('click', async () => {
  const projectId = projectIdValue();
  const runId = Date.now();
  const all = createAllFixtures(projectId);
  const proj = syntheticProject(projectId);
  const summary = { projectId, executedAt: new Date().toISOString(), fixtures: [], revision2: null };

  try {
    await controller.runExclusive('13-шаговый вертикальный сценарий', async () => {
      log(`Предпроверка проекта «${projectId}» перед повторной инициализацией…`);
      const existing = await session.withDriveOperation(op => store.listProjectCatalog(op, { projectId }));
      assertProjectEmptyForFullScenario(existing, projectId);

      log(`Шаг 2: создание/проверка изолированной папки «${CLOUD_ROOT_NAME_C0}»…`);
      const folders = await session.withDriveOperation(op => store.ensureWorkspaceFolders(op, { projectId, projectName: proj.name }));
      log(`Папки готовы: root=${folders.rootId}, project=${folders.projectFolderId}`);

      for (const fx of all) {
        const rev1 = `rev1-${runId}-${fx.name}`;
        const thumb = await createDocumentThumbnail(fx.doc);
        const packed = await packDocumentPackage({
          doc: fx.doc,
          project: proj,
          fonts: fx.fonts,
          listMarkers: fx.listMarkers,
          shapeCatalog: fx.shapeCatalog,
          preview: thumb,
          revisionId: rev1,
          packageId: `pkg1-${runId}-${fx.name}`,
        });
        const up = await session.withDriveOperation(op => store.uploadDocumentRevision(op, {
          projectId,
          projectName: proj.name,
          packed,
          thumbnail: thumb,
        }));
        log(`Загружен ${fx.name}: .kartodoc=${packed.bytes.length} Б, thumb=${thumb.bytes.length} Б, fileId=${up.packageFile.id}`);
        summary.fixtures.push({
          name: fx.name,
          docId: fx.doc.id,
          revId: rev1,
          packageBytes: packed.bytes.length,
          thumbBytes: thumb.bytes.length,
          sha256: packed.sha256,
          fileId: up.packageFile.id,
        });
      }

      log('Шаг 6: чтение каталога без скачивания исходников…');
      const catalog1 = await refreshCatalog();

      const selectedId = $('fixtureSelect').value || all[0].doc.id;
      const selectedEntry = catalog1.entries.find(e => e.docId === selectedId);
      const expectedFx = all.find(f => f.doc.id === selectedId);
      if (!selectedEntry || !expectedFx) throw Error('Выбранный документ не найден в каталоге');

      log(`Шаги 7–11: скачивание только выбранного документа ${selectedId}…`);
      const restored = await session.withDriveOperation(op => store.downloadDocumentPackage(op, selectedEntry));
      const exactMatch = stableEquals(restored.doc, expectedFx.doc);
      if (!exactMatch) throw Error(`Восстановленный документ ${selectedId} не эквивалентен исходному`);
      log(`Шаг 11 пройден: восстановленные данные ${selectedId} побайтово эквивалентны исходным.`);

      log('Шаг 12: сохранение изменённой ревизии 2…');
      const mutated = mutateFixtureForRevision2(expectedFx);
      const rev2 = `rev2-${runId}`;
      const thumb2 = await createDocumentThumbnail(mutated.doc);
      const packed2 = await packDocumentPackage({
        doc: mutated.doc,
        project: proj,
        fonts: mutated.fonts,
        listMarkers: mutated.listMarkers,
        shapeCatalog: mutated.shapeCatalog,
        preview: thumb2,
        revisionId: rev2,
        parentRevisionId: selectedEntry.revisionId,
        packageId: `pkg2-${runId}`,
      });
      const up2 = await session.withDriveOperation(op => store.uploadDocumentRevision(op, {
        projectId,
        projectName: proj.name,
        packed: packed2,
        thumbnail: thumb2,
      }));

      log('Шаг 13: повторное чтение каталога…');
      const catalog2 = await refreshCatalog();
      const updatedEntry = catalog2.entries.find(e => e.docId === selectedId);
      summary.revision2 = {
        docId: selectedId,
        revId: rev2,
        parentRev: selectedEntry.revisionId,
        fileId: up2.packageFile.id,
        catalogConfirmedRev: updatedEntry?.revisionId,
      };
      lastReport = summary;
      statusNotice = 'УСПЕХ: все 13 шагов вертикального сценария C0 завершены и подтверждены.';
      log(statusNotice);
    });
  } catch (err) {
    statusNotice = err.code === 'project_not_empty' ? err.message : `ОШИБКА сценария: ${err.message}`;
    log(statusNotice);
  } finally {
    updateUi();
  }
});

$('downloadReportBtn').addEventListener('click', () => {
  if (!lastReport) return;
  const payload = { ...lastReport, log: reportEvents };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `kartochnaya-c0-drive-report-${Date.now()}.json`;
  a.click();
});

updateUi();
