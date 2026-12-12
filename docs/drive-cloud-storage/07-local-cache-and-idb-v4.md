# 07. Контракт локального кэша и будущая миграция IndexedDB v4

## Почему облачный каталог нельзя смешивать с v3 `docs`

В текущей версии (`src/storage/indexeddb.mjs`, `kartochnaya_local_v1` v3) хранилища `docs`, `projects`, `fonts`, `settings` рассчитаны на то, что **каждая запись в `docs` содержит полный документ** (`elements`, `slides`, встроенные Data URL) и загружается целиком при старте (`loadAll()` в `src/editor.js`), а также попадает целиком в `createBackup()`.

Если поместить облачные «заглушки» (`remote-only`) в store `docs`, это:
- сломает `analyzeProject` и `createBackup` (заглушка без холстов/элементов будет отвергнута как повреждённый документ или исказит локальный ZIP-бэкап);
- заставит старый код редактора пытаться отрисовать пустые миниатюры из несуществующих слоёв.

Поэтому в C0 схема v3 **не изменяется**, а для этапов C3–C4 проектируется **строго аддитивная миграция IndexedDB v3 -> v4**.

## Проектируемая схема IndexedDB v4 (`kartochnaya_local_v1`, version 4)

Существующие stores (`docs`, `projects`, `fonts`, `settings`) остаются полностью нетронутыми — все локальные проекты пользователя сохраняют 100% офлайн-совместимость. Добавляются изолированные облачные stores:

| Store | `keyPath` | Назначение |
| --- | --- | --- |
| `cloud_projects` | `id` | Привязка облачных проектов (`id`, `name`, `accountId`, `driveFolderId`, `changesToken`, `lastCatalogSyncAt`, `quotaBudgetBytes`). |
| `cloud_catalog` | `docId` | Компактные метаданные каталога (без тяжёлых бинарных слоёв): `projectId`, `docType`, `title`, `width`, `height`, `slideCount`, `revisionId`, `parentRevisionId`, `sourceFileId`, `sourceSizeBytes`, `sourceSha256`, `thumbFileId`, `syncState`, `pinned`, `localSha256`, `remoteConfirmedSha256`, `hasUnconfirmedRevision`, `conflictHeads`, `lastAccessedAt`, `cachedBytes`. |
| `cloud_thumbs` | `thumbFileId` | Бинарные `Blob`/`Uint8Array` миниатюр, `mime`, `sha256`, `byteLength`, `lastAccessedAt`. |
| `cloud_docs` | `docId` | Полные локальные рабочие копии открытых/закэшированных/закреплённых облачных документов (нативный `doc` + распакованные ссылки зависимостей, `localSha256`, `baseRevisionId`). |
| `cloud_fonts` | `id` | Локальный кэш пользовательских шрифтов облачных документов (ключ по `sha256`/слоту). |

## Контракт управления кэшем и безопасной очистки

Функция-страж `canEvictLocalCopy` уже реализована и протестирована в `research/drive-cloud-c0/sync-model.mjs`. Удаление локальной рабочей копии (для освобождения места пользователем или будущим LRU-контролем бюджета) **строго запрещено** при выполнении хотя бы одного условия:

1. `syncState !== 'synced'` — запрещено удалять `dirty`, `pending-upload`, `conflict`, `downloading`, `error`, `missing-remote`, `cached` без подтверждённой синхронизации.
2. `entry.pinned === true` (`pinned-offline`) — закреплено пользователем для офлайн-доступа.
3. `entry.hasUnconfirmedRevision === true` — есть неподтверждённая загрузка.
4. `!entry.remoteConfirmedSha256 || entry.remoteConfirmedSha256 !== entry.localSha256` — нет побайтового подтверждения на Drive.
5. `isOpenInActiveTab === true` — документ открыт в активной или фоновой вкладке редактора.
6. `sharedResourceRefCount > 0` — ресурс/шрифт используется другим незакрытым или локальным документом.

Только когда все 6 проверок пройдены, локальная запись из `cloud_docs` может быть удалена, а `cloud_catalog.syncState` переводится в `remote-only` (при сохранении записи каталога и миниатюры в `cloud_thumbs`). В C0 автоматическая очистка кэша не включается.
