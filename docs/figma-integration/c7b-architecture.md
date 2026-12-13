# C7b · Пакетная архивация дизайнов в Figma из библиотеки КАРТОЧНОЙ

## 1. Назначение и пользовательский сценарий

Этап **C7b** реализует в КАРТОЧНОЙ пакетный экспорт выбранных локальных документов в формат `.kartobatch` (`kartochnaya-figma-batch-v1`), полностью совместимый с плагином Figma **C7a**.

Целевой сценарий пользователя:
1. Открыть раздел **Экспорт и импорт** на главной странице КАРТОЧНОЙ.
2. Нажать кнопку **«Бэкап в Figma»** рядом с **«Экспорт в Figma»**.
3. Выбрать локальный проект.
4. Отфильтровать документы («Новые и изменённые», «За выбранный период» или «Ручной выбор», карточки/шаблоны, поиск) и отметить нужные.
5. Выбрать группировку для Figma (по дням, по неделям ISO или по месяцам) и нажать **«Сформировать пакет»**.
6. Скачать один или несколько сформированных файлов `.kartobatch`.
7. Импортировать их в связанный Draft-файл Figma через вкладку **«Архив»** плагина C7a.
8. При необходимости загрузить в КАРТОЧНУЮ JSON-отчёт плагина (`kartochnaya-batch-<jobId>.json`) для подтверждения фактического импорта.

Ограничения этапа:
- Прямой транспорт между браузером и Figma без скачивания файлов относится к будущему этапу **C8**.
- Пакетный экспорт считывает только подтверждённое сохранённое состояние в IndexedDB; несохранённые правки открытых вкладок, предпросмотр истории, незавершённое кадрирование и незавершённые мобильные текстовые жесты не выгружаются.

---

## 2. Подключение без изменений `src/editor.js`

Для исключения конфликтов с параллельной веткой C3 (`codex/c3-cloud-library`) C7b подключается исключительно через существующую точку входа `installFigmaExchange()` в [figma-exchange.mjs](file:///e:/Development/kartochnaya-c7b/src/editor/figma-exchange.mjs):

- Используются только существующие callbacks `installFigmaExchange()`: `getProjects`, `getProjectId`, `getContext`, `getFonts`, `createExport` (`buildFigmaPackage`), `download`, `report`.
- [figma-batch-ui.mjs](file:///e:/Development/kartochnaya-c7b/src/editor/figma-batch-ui.mjs) штатными DOM API один раз добавляет кнопку `#homeFigmaBatchExportBtn` («Бэкап в Figma») сразу после `#homeFigmaExportBtn` и диалог `#figmaBatchExportDialog` в `document.body`.
- Стили диалога изолированы через `document.adoptedStyleSheets` (с fallback на `<style id="figmaBatchExportStyle">`) без изменения `src/styles/` и `src/index.template.html`.
- Обеспечена взаимная блокировка с одиночным диалогом `#figmaExchangeDialog`: пока открыт один диалог Figma, второй не запускается.

---

## 3. Единые модули контейнера и календаря

Чтобы исключить расхождение форматов и при этом соблюсти контракт сборки `tests/source-extraction.test.mjs` (который копирует только `src/` во временный каталог и проверяет ацикличный граф импортов esbuild):
- Реализация контейнера `.kartobatch` и `computeContentFingerprint` вынесена в [figma-batch-container.mjs](file:///e:/Development/kartochnaya-c7b/src/editor/figma-batch-container.mjs).
- Календарная арифметика ISO 8601 и DST-корректные локальные расчёты вынесены в [figma-batch-calendar.mjs](file:///e:/Development/kartochnaya-c7b/src/editor/figma-batch-calendar.mjs).
- Модули плагина [batch-container.ts](file:///e:/Development/kartochnaya-c7b/integrations/figma/src/batch-container.ts) и [batch-calendar.ts](file:///e:/Development/kartochnaya-c7b/integrations/figma/src/batch-calendar.ts) сохраняют прежние TypeScript-типы и реэкспортируют общую реализацию без изменения wire-формата и layout engine C7a.

---

## 4. Источник документов и совместимость с IndexedDB v3 / v4

Локальный источник реализован в [figma-batch-source.mjs](file:///e:/Development/kartochnaya-c7b/src/editor/figma-batch-source.mjs):
- Использует только уже открытое соединение приложения `getContext().db`.
- Никогда не вызывает `indexedDB.open(..., 3)`, поэтому работает без изменений как на схеме v3, так и на будущей схеме v4 с дополнительными object stores и полями.
- Список документов проекта читается через `readonly` курсор (`store.openCursor()`) с извлечением компактных метаданных и без удержания тяжёлых слоёв/изображений всей библиотеки в памяти.
- При подготовке каждого документа снимок заново считывается через `runStoreRequest(db, 'docs', 'readonly', store => store.get(documentId), signal)`, проверяются `projectId === selectedProject.id`, целостность структуры и `savedSignature` (выявление изменений или удаления документа между выбором и экспортом).
- Вызывается `structuredClone` на одиночном снимке; исходные записи в IndexedDB не изменяются.

---

## 5. Календарная группировка, идентичность ревизий и разделение пакетов

- **Календарные ключи**: `computeCalendarKeys(createdAt, timeZone)` рассчитывает `{ date, week, month }` отдельно для каждой исторической даты с учётом IANA `timeZone` и действовавшего на этот момент смещения (включая переходы на летнее/зимнее время). Дата выполнения экспорта никогда не подставляется вместо `createdAt`; документы без даты получают `createdAt: null` и попадают в явную секцию `Без даты`.
- **Идентичность ревизий**: каждый документ упаковывается через `createExport(signal, true, snapshot)` (`buildFigmaPackage` со всеми слайдами серии в исходном порядке). Из декодированного `.kartofx` вычисляется канонический `contentFingerprint` (SHA-256 по семантике дизайна без `createdAt` экспорта), и `revisionId = 'rev-' + contentFingerprint.slice(0, 12)`. Повторный экспорт неизменённого документа с новым timestamp даёт те же `contentFingerprint` и `revisionId` и пропускается в C7a как `exact-duplicate`.
- **Разделение по лимитам `BATCH_LIMITS`**: `planBatchParts()` в [figma-batch-exporter.mjs](file:///e:/Development/kartochnaya-c7b/src/editor/figma-batch-exporter.mjs) использует единые константы `BATCH_LIMITS` (до `200` документов, `500` холстов, `128 МиБ` / `124 МиБ` полезной нагрузки на контейнер, `24 МиБ` на один `.kartofx`). Серии не дробятся. Если один документ превышает `24 МиБ`, выдаётся адресная ошибка с пояснением, что разбиение контейнера не уменьшает размер отдельного документа.

---

## 6. Журнал выгрузок и подтверждение по отчёту Figma

- **Локальный журнал** ([figma-batch-history.mjs](file:///e:/Development/kartochnaya-c7b/src/editor/figma-batch-history.mjs)): хранит версионированные метаданные (`kartochnaya-figma-batch-history-v1` в `localStorage`, лимит до 50 заданий и 180 000 символов) без исходников, изображений, шрифтов и OAuth-токенов.
- **Строгое разделение статусов**:
  - `built` — пакет сформирован;
  - `downloaded` — файл выдан браузеру для скачивания;
  - `imported` — импорт в Figma подтверждён отчётом;
  - `skipped` — пропущен в Figma как существующий;
  - `failed` — импорт завершился ошибкой;
  - `unknown` — результат неизвестен (например, отменён или `pending`).
- **Семантика «Новые и изменённые»**: `built` и `downloaded` **не считаются** подтверждённым архивом, поэтому неподтверждённые документы не исключаются из следующей выгрузки.
- **Проверка отчёта C7a** ([figma-batch-report.mjs](file:///e:/Development/kartochnaya-c7b/src/editor/figma-batch-report.mjs)): проверяет размер (≤ 2 МиБ), формат JSON, `schemaVersion` (если задан — только `1`), наличие `jobId` в журнале, совпадение `projectId`, соответствие `docIndex`, `documentId` и `revisionId` исходному заданию и допустимые `outcome`. Применение идемпотентно; кнопка **«Выбрать неподтверждённые»** позволяет быстро переотправить только `failed` / неподтверждённые документы.

---

## 7. Безопасность и известные ограничения

- В `.kartobatch` не включается исполняемый код; все `.kartofx` и `.kartobatch` проверяются строгими валидаторами C7a.
- Сетевые запросы по URL из документов не выполняются; OAuth-токены в плагин и журнал не передаются; production-манифест плагина не изменяется.
- Журнал выгрузок локален для текущего браузера/устройства и не синхронизируется между устройствами до реализации следующих этапов.
- Отчёт плагина является пользовательским подтверждением, а не криптографическим доказательством состояния файла Figma.
