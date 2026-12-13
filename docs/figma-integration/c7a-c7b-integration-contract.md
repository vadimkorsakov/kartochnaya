# C7a → C7b · Контракт интеграции пакетного экспорта для КАРТОЧНОЙ

Этот документ фиксирует программный контракт, по которому на этапе **C7b** библиотека КАРТОЧНОЙ сможет формировать пакет `.kartobatch` из выбранных пользователем документов без изменения ядра `src/exchange/` и без привязки `batch-container` к IndexedDB или Google Drive.

---

## 1. Точка входа Builder

Модуль: `integrations/figma/src/batch-container.ts` (чистый ES/TS-модуль без зависимостей от DOM, IndexedDB, Google Drive или `figma` runtime).

Экспортируемые функции и константы:
- `buildBatchArchive(input: BatchBuildInput, options?: { hashStats?: Sha256Stats })`
- `inspectBatchArchive(bytes: Uint8Array, hashStats?: Sha256Stats)`
- `validateBatchPackages(inspected: InspectedBatch, options?)`
- `computeContentFingerprint(decodedExchangeValue, hashStats?)`
- `BATCH_FORMAT = 'kartochnaya-figma-batch-v1'`
- `BATCH_EXTENSION = '.kartobatch'`
- `BATCH_LIMITS`

Для использования в веб-сборке КАРТОЧНОЙ (`src/editor.js` / `esbuild`) C7b может импортировать `buildBatchArchive` напрямую (или через тонкий реэкспорт в `src/exchange/` на этапе C7b).

---

## 2. Входные данные `BatchBuildInput`

```ts
export type BatchBuildInput = {
  jobId?: string;                          // Уникальный ID задания (при отсутствии генерируется)
  createdAt?: string;                      // ISO 8601 (по умолчанию new Date().toISOString())
  producer?: { id: string; version: string }; // Например, { id: 'kartochnaya', version: '...' }
  project: {
    id: string;                            // Стабильный ID проекта КАРТОЧНОЙ (1..200 символов)
    name: string;                          // Отображаемое имя проекта
  };
  grouping: {
    mode: 'day' | 'week' | 'month';        // Правило группировки по умолчанию
    timeZone?: string;                     // IANA TZ (информационное поле, например 'Europe/Moscow')
    utcOffsetMinutes?: number;             // Сдвиг от UTC в минутах (-840..840) для вычисления дат без Intl
  };
  documents: BatchBuildDocumentInput[];    // 1..200 документов, суммарно <= 500 слайдов
  requiredCapabilities?: string[];         // По умолчанию ['batch.v1']
};

export type BatchBuildDocumentInput = {
  documentId: string;                      // Стабильный ID документа КАРТОЧНОЙ
  title?: string;                          // Название (если не передано, берётся из .kartofx)
  kind?: 'card' | 'template';              // Должно совпадать с внутренним .kartofx
  createdAt: string | null;                // ISO 8601 дата создания или null (НЕ дата экспорта!)
  updatedAt?: string | null;               // ISO 8601 дата последнего изменения или null
  calendar?: {                             // Опциональные предвычисленные ключи календаря
    date: string;                          // 'YYYY-MM-DD'
    week: string;                          // 'YYYY-Www' (ISO 8601)
    month: string;                         // 'YYYY-MM'
  };
  revisionId: string;                      // Уникальный ID ревизии в рамках документа (напр. revision/hash/seq)
  kartofxBytes: Uint8Array;                // Готовый пакет .kartofx, полученный от существующего экспортёра
};
```

---

## 3. Подготовка `.kartofx` для каждого документа

1. КАРТОЧНАЯ (C7b) получает снимки выбранных документов из актуального источника — **локального IndexedDB v3** или **облачного кэша/Drive** — в едином формате снапшота.
2. Каждый документ по отдельности кодируется существующим адаптером `encodeKartochnayaSnapshot(snapshot, { allSlides: true, ... })` (либо актуальным многослайдовым экспортёром КАРТОЧНОЙ).
3. Полученный `Uint8Array` передаётся в поле `kartofxBytes`.
4. **Важно (ограничение текущего `encodeKartochnayaSnapshot`)**:
   - В текущем `src/exchange/adapters/kartochnaya-export.mjs` параметр `allSlides` для многослайдовых серий необходимо проверить/обеспечить при реализации C7b (либо переиспользовать имеющийся многослайдовый экспорт редактора `src/editor/figma-exchange.mjs`, не меняя при этом `.kartofx` schema).
   - Для отпечатка `contentFingerprint` плагин считывает содержимое **только** из декодированного `.kartofx`, поэтому КАРТОЧНАЯ не обязана вычислять его отдельно для манифеста — `buildBatchArchive` вычислит `contentFingerprint` детерминированно при сборке пакета.

---

## 4. Фильтрация и выбор документов на стороне C7b

Рекомендуемый поток UI в C7b («Бэкап в Figma»):
1. Пользователь выбирает проект (локальный или облачный).
2. C7b предлагает режимы отбора:
   - **Новые и изменённые с последней выгрузки в Figma**: сравнение локального `contentFingerprint` (или `updatedAt` + `revisionId`) с журналом последних выгрузок проекта.
   - **За период дат создания/изменения** (`fromDate..toDate`).
   - **Отмеченные вручную** карточки/серии/шаблоны.
3. Если выбранных документов > 200 или суммарный размер > 120 МиБ, C7b должна предупредить пользователя или предложить разбить выгрузку на несколько последовательных `.kartobatch`.
4. C7b выставляет `grouping.utcOffsetMinutes = -new Date().getTimezoneOffset()` (и при наличии `Intl.DateTimeFormat().resolvedOptions().timeZone`), чтобы календарные дни/недели в Figma полностью совпадали с локальной датой создания у пользователя.

---

## 5. Хранение сведений о последней выгрузке на стороне КАРТОЧНОЙ

Так как C7a работает полностью офлайн без обратного канала от Figma к браузеру КАРТОЧНОЙ, фиксация факта выгрузки в C7b разделяется на два шага:
1. **Оптимистичная отметка при скачивании `.kartobatch`** (опционально с пометкой `pending-figma-import`): для каждого `(projectId, documentId)` сохраняются `{ revisionId, contentFingerprint, exportedAt, jobId }`.
2. **Подтверждение по диагностическому отчёту (опционально для C7b/C8)**: пользователь может загрузить скачанный из плагина `kartochnaya-batch-<jobId>.json` в КАРТОЧНУЮ, чтобы отметить фактически импортированные (`outcome: "imported"` / `"skipped"`) и переотправить только `"failed"` / `"pending"`.

---

## 6. Обработка частичных ошибок

- `buildBatchArchive` выполняет строгую проверку каждого `kartofxBytes` до выдачи `.kartobatch` и при проблеме в одном документе выбрасывает `BatchError(code, path, detail)` (например, `/documents/3/...`).
- C7b может либо показать адресную ошибку по конкретному документу (исключив его из задания по выбору пользователя), либо предварительно прогонять `encodeKartochnayaSnapshot` с диагностикой по каждому документу с прогресс-баром.
- На стороне плагина частичный отказ при импорте не теряет ранее завершённые документы и отражается в отчёте `kartochnaya-batch-<jobId>.json` со статусами по каждому `docIndex`.
