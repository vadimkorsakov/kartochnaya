# 04. Контракт компактного каталога и миниатюр

## Контракт записи каталога

Каталог формируется из `files.list` / `changes.list` исключительно по метаданным Drive (`fields=nextPageToken,files(id,name,mimeType,size,createdTime,modifiedTime,parents,trashed,appProperties,headRevisionId,version)`), без скачивания тел `.kartodoc`:

| Поле | Тип | Источник |
| --- | --- | --- |
| `projectId` | `string` | `appProperties.projId` |
| `docId` | `string` | `appProperties.docId` |
| `docType` | `'card' \| 'template'` | `appProperties.docType` |
| `title` | `string` | `appProperties.title` (полный заголовок — в `manifest.json` после скачивания, если `titleTruncated === true`) |
| `createdAt` | `number` | `Number(appProperties.cAt)` |
| `updatedAt` | `number` | `Number(appProperties.uAt)` |
| `width` / `height` / `slideCount` | `number` | `appProperties.dims` (`<w>x<h>x<slides>`) |
| `sourceFileId` | `string` | Drive `file.id` головного файла `.kartodoc` |
| `sourceSizeBytes` | `number` | `Number(file.size)` |
| `sourceSha256` | `string` (64 hex) | `appProperties.docSha` |
| `thumbFileId` | `string \| null` | `appProperties.thumbId` |
| `revisionId` | `string` | `appProperties.revId` |
| `parentRevisionId` | `string \| null` | `appProperties.parentRev` |
| `heads` | `Array<Head>` | Список головных ревизий DAG (при `heads.length > 1` -> `conflict: true`) |
| `conflict` | `boolean` | Вычисляется из графа ревизий |
| `deleted` | `boolean` | `appProperties.deleted === '1'` |

## Миниатюры

- **Почему не `thumbnailLink` Google Drive**: поле `thumbnailLink` является краткоживущим URL с ограниченным сроком жизни, требует авторизованного/cookie-доступа, не гарантирует генерацию для пользовательских бинарных ZIP-пакетов (`.kartodoc`) и не содержит SHA-256 проверки.
- **Собственный механизм миниатюр**: при сохранении ревизии документа клиент КАРТОЧНОЙ рендерит обложку (первый холст, аналогично `paintDocument(c, slideAsDoc(d, 0), false)` и `createPreviewSurfaces` из `src/render/preview-surfaces.mjs`) в компактный `WebP` (210–240 px по ширине; fallback на PNG при отсутствии WebP-кодировщика в среде), ограничивает размер до `512 КиБ` (`THUMBNAIL_LIMITS`) и загружает отдельным файлом в `Миниатюры/` с `thumbSha` в `appProperties`.
- **Независимая загрузка**: при просмотре каталога загружается только список метаданных; миниатюры догружаются лениво для видимого viewport (`IntersectionObserver` / постраничный рендер) через `files/{thumbFileId}?alt=media` с проверкой magic header и SHA-256, и кэшируются локально в `cloud_thumbs`.

## Большие библиотеки и отказные режимы

- **Пагинация**: `files.list` с `pageSize=1000` (для 10 000 документов с парными файлами ревизии и миниатюры — 20 страниц, ~2 000 quota units при первичном холодном сканировании).
- **Инкрементальное обновление**: последующие проверки используют `changes.startPageToken` + `changes.list(pageToken)` (100 quota units на запрос), обновляя в локальном кэше каталога только изменённые или удалённые записи.
- **Поиск и сортировка**: выполняются локально по кэшу каталога (`title`, `createdAt`, `updatedAt`, `docType`, `slideCount`) с нулевым числом сетевых запросов.
- **Повреждённые/удалённые файлы**: если `thumbFileId` отсутствует, удалён (`404`/`trashed`) или не проходит SHA-256, карточка остаётся видимой в каталоге с placeholder-заглушкой и диагностикой, не блокируя открытие или восстановление исходника. Если удалён исходник ревизии, запись переводится в `missing-remote` без молчаливого удаления локальной копии.
