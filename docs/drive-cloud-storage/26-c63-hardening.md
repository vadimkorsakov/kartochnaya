# C6.3-A — Cloud Backup Safety & Storage Hardening

## Статус

Реализация этапа **C6.3-A** (GAP-1..GAP-4) с обязательными уточнениями безопасности ChatGPT по задаче [kartochnaya-context#8](https://github.com/vadimkorsakov/kartochnaya-context/issues/8).
Базовая линия: `main` (`97c257d0e610451b16adbb14ce764af65934518c`).
Схема хранилища **IndexedDB v4** (9 object stores) и формат резервной копии **`kartochnaya-backup-v1`** сохранены без миграции.

## 1. Решённые проблемы

### GAP-1 — Единый cloud-aware `preflightBackup`
- **Первопричина:** прежний `preflightBackup` (`src/cloud/google-drive/resources-ui.mjs`) проверял только нескачанные ресурсы и шрифты активной сессии, игнорируя облачные проекты/документы без локальной копии, черновики/outbox, конфликты, незавершённые операции, данные других аккаунтов и недоступность аккаунта. Кроме того, вкладка Google Drive ZIP (`src/cloud/google-drive/ui.mjs`) и Яндекс Диск не вызывали preflight вообще.
- **Решение:** создан единый модуль `src/cloud/google-drive/backup-preflight.mjs` (`inspectBackupCompleteness`, `materializeMissingForBackup`, `createBackupPreflight`) и диалог `#backupPreflightDialog`, подключённые ко всем пяти точкам входа:
  1. локальный ZIP (`src/backup/ui.mjs`, `local-zip`);
  2. страховочный ZIP перед заменой рабочего пространства (`src/backup/ui.mjs`, `replace-safety`);
  3. мультиоблачный диалог (`src/backup/cloud-ui.mjs`, `cloud-dialog`);
  4. вкладка Google Drive ZIP (`src/cloud/google-drive/ui.mjs`, `google-drive`);
  5. Яндекс Диск (`src/cloud/yandex-disk/ui.mjs` + `scripts/netlify.mjs`, `yandex-disk`).
- **Гарантии:**
  - Явное разграничение: ZIP v1 сохраняет актуальное состояние рабочего пространства, но не включает полную историю ревизий Google Drive.
  - Неизвестный или неполный состав никогда не выдаётся за полный бэкап.
  - Материализация скачивает только недостающие элементы активного аккаунта и **никогда не перезаписывает локальные правки** (используется атомарная проверка существования в `cloudLibraryHost.materializeForBackup`).
  - После скачивания выполняется обязательная повторная проверка фактического состава (`inspectBackupCompleteness`), а перед упаковкой — проверка отсутствия конкурентного дрейфа (`verifySnapshot`).
  - Данные разных аккаунтов не смешиваются молча; передача данных одного аккаунта в другой облачный получатель требует явного подтверждения.
  - Поле `manifest.extensions.c63BackupCoverage` содержит только числовые счётчики без PII, ID аккаунтов, Client ID или токенов.

### GAP-2 — Безопасное восстановление рабочего пространства (`replaceWorkspace`)
- **Первопричина:** `replaceWorkspace` (`src/backup/replace.mjs`) обновлял только 4 локальных store (`projects`, `docs`, `fonts`, `settings`), оставляя нетронутыми `cloud_*` — включая `draft`, `outbox`, `removal`, `state` и очереди.
- **Решение:** добавлен чистый классификатор `src/backup/cloud-safety.mjs` (без импортов из `src/cloud/google-drive/*`, автономный HTML остаётся независимым).
- **Гарантии:**
  - Безусловная очистка `cloud_*` **запрещена**.
  - `replaceWorkspace` и `createReplacementSession().prepare()` по умолчанию **блокируют** замену (`code: 'cloud_blockers'`) при любом потенциально необратимом или неподтверждённом состоянии: `draft`, `outbox`, неподтверждённая первая загрузка (`''` receipt), `removal`, `restore`, `resolution`, `history-copy`, `folders`, dirty/pending/conflict/error `state`, `pending_project_creation`, `pending_project_meta`, `pending_title`, `pending_rev_meta`, `pending_resource`, `pending_folder`, `pending_font`, `unverified_asset_blob`, `unverified_cloud_font`, а также любой неизвестный тег `cloud_docs` (fail-closed).
  - Вся проверка локальных 4 store, `cloud_*` и дрейфа выполняется **внутри одной атомарной `readwrite`-транзакции** по всем 9 store IndexedDB v4. При любом сбое или `abort` откатываются все 9 store.
  - Очистка `cloud_*` выполняется только после доказательства отсутствия блокеров и дрейфа; файлы в Google Drive не изменяются и не удаляются.
  - После commit сбрасывается только `kartochnaya-drive-workspace-v1`, останавливаются сессии/таймеры, что исключает возобновление устаревших очередей после перезагрузки.
  - Удерживаются `kartochnaya-workspace-v1` и `karto-device-cache` Web Locks, проверяются открытые вкладки Drive и поколения сессий (`checkCloud`).

### GAP-3 — Memory-safe очистка локального кэша и `metadataOnly` LRU
- **Первопричина:** `evictAssetBlob` (`src/cloud/google-drive/library.mjs`) выполнял `table.getAll(range(prefix))` по всему `cloud_docs`, загружая в память все `.kartodoc`, `history-cache`, `draft`, `outbox` и `asset-blob`. Режим `metadataOnly` в `storage-budget.mjs` брал `asset-blob` из удалённого `asset-blob-index` с `time: 0` и `verified: true`.
- **Решение:**
  - В `src/cloud/google-drive/asset-blobs.mjs` добавлена компактная метазапись `['asset-blob-meta', sha256]` (без бинарных байтов), записываемая атомарно в `cacheAssetBlobLocally` и обновляемая в `touchAssetBlobAccess` (с ленивым backfill для legacy-записей).
  - `evictAssetBlob` переведён на key-only cursor (`openKeyCursor`) с переходом по строковым `projectId` (`cursor.continue([...prefix, projId + '\u0000', '', ''])`) и узкой выборкой только `['res-state', '']..['res-state', []]`. При удалении атомарно удаляются и `asset-blob`, и `asset-blob-meta`.
  - `storage-budget.mjs` (`metadataOnly`) читает только `asset-blob-meta`, никогда не доверяет удалённому `asset-blob-index` для `verified`, `byteLength` или `lastAccessedAt`, и имеет ограниченный по памяти fallback (`LEGACY_META_INSPECT_CAP = 32`) для старых записей (fail-closed сверх лимита).

### GAP-4 — Актуализация индекса общих бинарников (`asset-blob-index` / `font-blob-index`)
- **Первопричина:** `changes-sync.mjs` выставлял `changedBlobs: true`, но `workspace-sync.mjs` его игнорировал, а `listAssetBlobs`/`listFontBlobs` только добавляли записи без снятия удалённых.
- **Решение:**
  - В `asset-blobs.mjs` добавлен `reconcileBlobIndex` (атомарное снятие устаревших ключей только в диапазоне текущего аккаунта после **полного** успешного пагинированного обхода Drive, включая случай `0` оставшихся объектов).
  - В `changes-sync.mjs` `unknownRemovedIds` (события `removed` без `file`/`appProperties`) проверяются по `fileId` относительно `resource-roots`, `asset-blob-index` и `font-blob-index` текущего аккаунта.
  - Флаги `reconcileAssetBlobs`, `reconcileFontBlobs`, `needResourceRoots` и `blobReconcileEpoch` сохраняются атомарно вместе с `changeToken` и очищаются через `clearBlobReconcileIntent` только при совпадении `expectedEpoch` после успешного завершения сверки.
  - `workspace-sync.mjs` выполняет сверку при `changedBlobs` / `reconcileAssetBlobs` / `reconcileFontBlobs` / `mode === 'full'` и обновляет `#cloudResourceStats`.

## 2. Замеры `evictAssetBlob` (fake-indexeddb, синтетические данные)

| Записей в `cloud_docs` | До: `binaryRecordsRead` | После: `binaryRecordsRead` | До: `getAllRecords` | После: `getAllRecords` | После: `openCursor` / `openKeyCursor` |
|---:|---:|---:|---:|---:|---|
| 100 | 68 | **1** | 100 | 33 (`res-state`) | 0 / 1 |
| 1 000 | 668 | **1** | 1 000 | 333 (`res-state`) | 0 / 1 |
| 10 000 | 6 668 | **1** | 10 000 | 3 333 (`res-state`) | 0 / 1 |

## 3. Оставшиеся ограничения

- `kartochnaya-backup-v1` остаётся архивом актуального рабочего пространства и **не** включает полную историю ревизий DAG Google Drive.
- Физический GC / удаление исторических `doc-rev` и общих бинарников в Google Drive не выполняются.
- Серверный OAuth, смена scope (`drive.file`) и миграция IndexedDB v4 → v5 не выполняются.
- C6.3-B отложен; C7c и C8 в рамках этого PR не начинались.
- Тесты и замеры `evictAssetBlob` выполнены в Node (`fake-indexeddb`) и Chromium/Firefox (mock Drive); физическое Android-устройство и реальный Google Drive требуют ручной приёмки владельцем.
- Наблюдение по Firefox (не относится к диффу C6.3-A): в `src/backup/instances.mjs:26` исключение из async-колбэка `navigator.locks.request(..., { ifAvailable: true })` в Gecko порождает `pageerror`, даже когда вызов завёрнут в `try/catch`; функциональные проверки конкурентной замены в `workspace-replace.spec.js` (28/29 pass в Firefox, 29/29 в Chromium) выполняются корректно.

## 4. Инструкция ручной приёмки владельцем (на тестовых данных)

1. **GAP-1 (резервные копии):**
   - Подключите тестовый аккаунт Google Drive с минимум 1 облачным проектом/документом без локальной копии и 1 нескачанным ресурсом/шрифтом.
   - Попробуйте создать локальный ZIP, резервную копию из мультиоблачного диалога и из вкладки Google Drive → убедитесь, что во всех трёх путях открывается `#backupPreflightDialog` с честным списком исключений и уведомлением об истории ревизий Drive.
   - Выберите «Создать неполную копию», сохраните ZIP и проверьте явное сообщение о неполном составе.
   - Повторите с «Скачать недостающие данные» при наличии локальной правки на другом документе → убедитесь, что локальная правка не перезаписана, а повторная проверка обновляет статус.
   - Проверьте отмену и попытку отправки данных аккаунта A в аккаунт B (требуется явный флажок согласия).
2. **GAP-2 (замена рабочего пространства):**
   - Оставьте офлайн-черновик или незавершённое удаление в тестовом аккаунте и нажмите «Подготовить замену» → убедитесь, что операция заблокирована с понятным перечнем причин, а данные не изменились.
   - Синхронизируйте/разрешите блокеры и повторите замену с валидным тестовым ZIP → убедитесь, что после перезагрузки локальные данные заменены, кэш/очереди Drive сброшены, файлы в самом Google Drive не тронуты, а после повторного входа нет старых очередей.
   - Проверьте на двух открытых вкладках: вторая вкладка должна блокировать замену.
3. **GAP-3 и GAP-4 (кэш и индекс ресурсов):**
   - На тестовом аккаунте загрузите изображение, затем удалите соответствующий `asset-blob` вручную в Google Drive (или в корзину) и нажмите «Обновить» → убедитесь, что счётчик уникальных бинарников в «Ресурсы и шрифты в Google Drive» обновился без перезапуска приложения.
   - Выполните очистку кэша на устройстве (особенно на Android / Chrome DevTools 360×640 и 390×844) → убедитесь, что диалоги помещаются в экран без горизонтальной прокрутки и закреплённые ресурсы остаются на месте.
