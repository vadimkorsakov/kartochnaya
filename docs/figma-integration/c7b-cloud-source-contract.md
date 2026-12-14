# C7b → C3/C4 · Контракт источника документов для облачной библиотеки

Этот документ фиксирует программный интерфейс источника документов (`BatchDocumentSource`), реализованный локально в [figma-batch-source.mjs](file:///e:/Development/kartochnaya-c7b/src/editor/figma-batch-source.mjs) и используемый пакетным экспортёром [figma-batch-exporter.mjs](file:///e:/Development/kartochnaya-c7b/src/editor/figma-batch-exporter.mjs) и UI [figma-batch-ui.mjs](file:///e:/Development/kartochnaya-c7b/src/editor/figma-batch-ui.mjs).

Цель контракта — подключить облачную библиотеку (C3/C4) через отдельный адаптер без переписывания UI, фильтров, контейнера `.kartobatch` и журнала истории.

---

## 1. Интерфейс `BatchDocumentSource`

```ts
export type BatchSourceCapabilities = {
  sourceKind: 'local' | 'cloud';
  savedOnly: boolean;
  thumbnails: boolean;
  supportsDependencyCheck?: boolean;
};

export type BatchSourceProject = {
  id: string;                 // Стабильный ID проекта
  name: string;               // Отображаемое имя
  sourceKind: 'local' | 'cloud';
  accountId?: string;         // Стабильный ID облачного аккаунта (для C3/C4)
  createdAt: string | null;   // ISO 8601
  updatedAt: string | null;   // ISO 8601
};

export type BatchSourceDocumentMeta = {
  documentId: string;         // Стабильный ID документа
  projectId: string;          // Стабильный ID проекта
  accountId?: string;         // Стабильный ID облачного аккаунта
  revisionId?: string;        // Опциональная облачная/локальная ревизия до скачивания
  title: string;
  rawTitle?: string;
  kind: 'card' | 'template';
  isSeries: boolean;
  slideCount: number;
  width: number;
  height: number;
  createdAt: string | null;   // ISO 8601 или null (не подменять временем экспорта)
  updatedAt: string | null;   // ISO 8601 или null
  hasDate: boolean;
  validStructure: boolean;
  invalidReason: string | null;
  savedSignature: string;     // Компактная подпись состояния для контроля изменений до экспорта
  thumbnailUrl: string | null;
  isCachedLocally?: boolean;  // Подсказка облачного адаптера (метаданные без скачивания исходника)
};

export type BatchFontDiagnostics = {
  ready: boolean;
  missingFamilies: string[];
  details?: string[];
};

export interface BatchDocumentSource {
  readonly capabilities: Readonly<BatchSourceCapabilities>;

  listProjects(options?: { signal?: AbortSignal }): Promise<BatchSourceProject[]>;

  /** Возвращает компактные метаданные без загрузки полных исходников и слоёв. */
  listDocuments(
    projectId: string,
    options?: { signal?: AbortSignal },
  ): Promise<BatchSourceDocumentMeta[]>;

  /** По требованию загружает один сохранённый снимок документа (и его актуальные метаданные). */
  getDocumentSnapshot(
    projectId: string,
    documentId: string,
    options?: { signal?: AbortSignal },
  ): Promise<{ snapshot: Record<string, unknown>; meta: BatchSourceDocumentMeta }>;

  getFonts(options?: { signal?: AbortSignal }): Promise<unknown[]>;

  /** Опционально: получение зависимостей и проверка доступности шрифтов до экспорта. */
  getDependencies?(
    projectId: string,
    documentId: string,
    options?: { signal?: AbortSignal },
  ): Promise<{ fonts: unknown[]; resources?: unknown[] }>;

  diagnoseFonts?(
    projectId: string,
    documentIds: readonly string[],
    options?: { signal?: AbortSignal },
  ): Promise<BatchFontDiagnostics>;
}
```

---

## 2. Инварианты адаптера

1. **Метаданные без скачивания исходников**: `listDocuments()` должен возвращать только индексные метаданные (название, тип, число холстов, размеры, даты, `revisionId`/`savedSignature`), не скачивая полные JSON-исходники и растры всех документов проекта.
2. **Ленивая загрузка по одному документу**: `getDocumentSnapshot()` вызывается пакетным экспортёром строго последовательно по одному документу, чтобы не удерживать многогигабайтную библиотеку в памяти.
3. **Проверка принадлежности и изменений**: `getDocumentSnapshot()` обязан проверять, что документ существует и принадлежит `projectId`, а при удалении или несоответствии проекта выбрасывать `BatchSourceError` с кодом `source.doc-missing`, `source.project-mismatch`, `source.doc-invalid` или `operation.cancelled`.
4. **Поддержка `AbortSignal`**: все сетевые и транзакционные операции должны проверять `signal` и прерывать ожидание при отмене пользователем.
5. **Изоляция учётных данных**: OAuth-токены облачного адаптера остаются внутри облачной подсистемы браузера и никогда не попадают в `.kartobatch`, `batch-manifest.json`, журнал выгрузок или UI плагина Figma.

---

## 3. Коды ошибок источника (`BatchSourceError`)

| Код | Значение |
| --- | --- |
| `source.db-unavailable` | Локальная база или облачный индекс недоступен |
| `source.project-required` | Не выбран проект |
| `source.doc-missing` | Документ отсутствует или удалён |
| `source.project-mismatch` | Документ принадлежит другому проекту |
| `source.doc-invalid` | Сохранённый снимок документа повреждён |
| `source.network-unavailable` | Облачный снимок недоступен офлайн |
| `operation.cancelled` | Операция отменена через `AbortSignal` |
