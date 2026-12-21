# C0 — Архитектура облачного хранения КАРТОЧНОЙ на Google Drive

Этап C0 фиксирует архитектуру покомпонентного облачного хранения нативных документов КАРТОЧНОЙ на Google Drive и подтверждает её изолированным рабочим прототипом. Production-код редактора (`src/editor.js`), схема IndexedDB v3, ZIP-бэкапы и Figma-плагин в C0 не изменяются.

## Разделение ролей хранилищ

- **Google Drive** — опциональное облачное хранилище нативных пакетов документов (`.kartodoc`), миниатюр, метаданных и будущих очередей экспорта.
- **IndexedDB** — локальное хранилище локальных проектов, рабочих копий и управляемого кэша облачных документов.
- **ZIP (`kartochnaya-backup-v1`)** — независимые полные и выборочные резервные копии с прежней обратной совместимостью.
- **Figma** — дополнительный визуальный архив редактируемых дизайнов через пакетную выгрузку (не основное хранилище исходников).

## Структура документации

1. [01 — Аудит существующей архитектуры](01-architecture-audit.md)
2. [02 — Спецификация нативного пакета документа (`.kartodoc`)](02-native-document-package.md)
3. [03 — Физическая структура Google Drive, OAuth и транспорт](03-drive-layout-and-transport.md)
4. [04 — Контракт каталога и миниатюр](04-catalog-and-thumbnails.md)
5. [05 — Инструкция физической проверки на реальном Google Drive](05-manual-verification-guide.md)
6. [06 — Модель синхронизации, ревизий и конфликтов](06-sync-revisions-conflicts.md)
7. [07 — Контракт локального кэша и будущая миграция IndexedDB v4](07-local-cache-and-idb-v4.md)
8. [08 — Архитектура выборочного восстановления ZIP (этап C1)](08-selective-zip-restore-c1.md)
9. [09 — Архитектура пакетного бэкапа в Figma](09-figma-batch-backup.md)
10. [10 — Фактические измерения, масштабирование и roadmap C1–C8](10-measurements-and-roadmap.md)
11. [11 — Комплект ручной приёмки этапа C1](11-c1-manual-acceptance.md)
12. [12 — Нативные документы, контракт Drive и измерения C2](12-c2-native-documents.md)
13. [13 — Ручная приёмка и файлы C2](13-c2-acceptance.md)
14. [14 — Облачная библиотека C3, API и измерения](14-c3-library.md)
15. [15 — Миграция и ручная проверка C3](15-c3-acceptance.md)
16. [16 — Редактирование облачных документов, защита правок и проверка C4](16-c4-editor.md)
17. [17 — Единая библиотека, хранение и приёмка C4.1](17-c41-unified-library.md)
18. [18 — Повторная приёмка C4.1, управление копиями и снимки интерфейса](18-c41-acceptance.md)
19. [19 — Межустройственная синхронизация и разрешение конфликтов (C5)](19-c5-multi-device-sync.md)
20. [20 — Единая модель проектов, метаданные и восстановление синхронизации (C5.1)](20-c51-unified-projects.md)
21. [21 — Вкладки, названия документов, пакетные операции и приёмка (C5.1)](21-c51-library.md)
22. [22 — Хранилище устройства и безопасная очистка (C6)](22-c6-storage.md)
23. [23 — Визуальная история версий и именованные/защищённые ревизии (C6.1)](23-c61-revision-history.md)
24. [24 — Облачная ресурсная библиотека, шрифты и дедупликация (C6.2)](24-c62-resource-library.md)
25. [25 — Локальные действия, удаление и восстановление (C6.2.5)](25-c625-user-actions.md)

## Изолированный прототип и проверки

- Прототип: `research/drive-cloud-c0/` (`package.mjs`, `thumbnail.mjs`, `transport.mjs`, `layout.mjs`, `sync-model.mjs`, `fixtures.mjs`, `harness-guard.mjs`, `harness.html`, `harness.mjs`, `serve.mjs`, `measure.mjs`).
- Тесты: `tests/drive-cloud-c0-package.test.mjs`, `tests/drive-cloud-c0-drive.test.mjs`, `tests/drive-cloud-c0-sync.test.mjs` (`npm run test:c0`, также включены в `npm run test:drive`).
- Измерения: [measurements.json](measurements.json) (`npm run c0:measure`) и зафиксированные физические замеры в реальных браузерах Firefox и Brave в [10-measurements-and-roadmap.md](10-measurements-and-roadmap.md).
- Локальный стенд для ручной проверки на реальном Google Drive: `npm run c0:serve` -> `http://localhost:4191/research/drive-cloud-c0/harness.html` (порт `4191` по умолчанию вместо `4190`, зарезервированного для ManageSieve и блокируемого Firefox; переопределяется через `C0_PORT`).
- **Статус физической приёмки C0:** базовый 13-шаговый сценарий и кросс-браузерная проверка на реальном Google Drive успешно выполнены владельцем в Firefox и Brave (подробности в [05-manual-verification-guide.md](05-manual-verification-guide.md)).
