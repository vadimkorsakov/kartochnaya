# 02. Спецификация нативного пакета документа (`.kartodoc`)

## Почему не `.kartofx`

Формат `.kartofx` (`kartochnaya-figma-exchange`) проектировался как совместимый промежуточный профиль между КАРТОЧНОЙ и Figma. Он не гарантирует 1:1 сохранение внутренних полей редактора, не подлежащих прямому round-trip в Figma (живая привязка `pathBoundary.sourceId` с авто-синхронизацией, `clipBaseId`-цепочки, `isFxRegion` со стеком эффектов `glass`/`frost`/`refraction`/`dispersion`/`noise`, профили кисти `inkTool`/`inkProfile`/`inkPoints`, локальные `rulers`, `palette`, `hasCustomName`, `isTitleLayer`, личные маркеры списков, ссылки `vectorId` на каталог фигур и произвольные `slides[]` метаданные).

Для облачного хранения введён самостоятельный версионируемый нативный формат **`.kartodoc`** (`format: "kartochnaya-document-v1"`, MIME `application/vnd.kartochnaya.document+zip`).

## Структура контейнера

Контейнер использует **строгий STORE-only ZIP v2.0** (compression method `0`), аналогично `src/exchange/zip.mjs` и `src/backup/archive.mjs`:
- изображения (PNG/WebP/JPEG) и WOFF2-шрифты уже сжаты, повторное сжатие не нужно;
- отсутствие `inflate` полностью устраняет класс уязвимостей zip-bomb при проверке заголовков;
- размер каждой записи известен до распаковки и равен размеру в архиве.

Порядок записей внутри `.kartodoc`:
1. `manifest.json` (обязательно запись №0)
2. `document.json` (полная нативная запись документа + `slides[]`, где Data URL заменены на `kartodoc-asset://<sha256>`)
3. `dependencies.json` (таблица MIME/prefix для `assets`, метаданные и ссылки на шрифты, использованные личные маркеры, использованные записи каталога фигур, контекст проекта)
4. `assets/<sha256>.<ext>` (отсортированы лексикографически; дедуплицируются по SHA-256 байт в рамках документа и всех его слайдов)
5. `fonts/<sha256>.<ext>` (отсортированы; только шрифты, реально упомянутые в `fontFamily` слоёв и `textRuns`)
6. `preview.<png|webp|jpg>` (опциональная встроенная миниатюра для автономного просмотра файла вне облака)

## Восстановление 1:1 и зависимости

- **Растр и маски**: при упаковке просматриваются и корень документа, и все `doc.slides[]` (включая скрытые слои!). Поля `imageSrc`, `rasterSrc`, `layerMaskSrc`, `effects[].maskSrc` с `data:...;base64,...` декодируются в бинарные `assets/<sha256>.<ext>`. В `dependencies.json` сохраняется точный исходный `prefix` (например, `data:image/png;base64,`), поэтому при распаковке восстанавливается побайтово идентичный Data URL.
- **Шрифты**: пользовательские/локальные шрифты из store `fonts` сопоставляются по `(family, weight, style)` и `family` и сохраняются в `fonts/<sha256>.<ext>` с восстановлением в полную запись шрифта при распаковке.
- **Личные маркеры и векторные фигуры**: извлекаются и встраиваются только фактически используемые документом маркеры (проверенные через `validateListMarker` и `!isBuiltinListMarker`) и используемые `vectorId` из каталога фигур.
- **Проверка целостности**: и при упаковке, и при распаковке запускается `analyzeProject()` из `src/model/project-integrity.mjs`. При любой ошибке целостности импорт/упаковка отклоняются без частичной записи.

## Безопасность и ресурсные ограничения

Инспектор `inspectDocumentContainer` (`research/drive-cloud-c0/package.mjs`) работает по принципу fail-closed:
- строгий allowlist путей (`manifest.json`, `document.json`, `dependencies.json`, `assets/[a-f0-9]{64}.(png|webp|jpg|gif|svg|bin)`, `fonts/[a-f0-9]{64}.(woff2|woff|ttf|otf|bin)`, `preview.(png|webp|jpg)`);
- запрет ZIP64, шифрования, data descriptors, extra fields, комментариев, симлинков, deflate (`method !== 0`), пробелов между записями и лишних байтов после EOCD;
- сверка CRC-32 каждой записи и SHA-256 каждого файла из `manifest.json` до сборки объекта документа;
- проверка `formatVersion === 1`, `minReaderVersion === 1` и пустого `requiredFeatures`.

### Лимиты пакета vs лимит 256 МиБ ZIP-бэкапов

Текущий лимит `MAX_CLOUD_BYTES = 256 * 1024 * 1024` относится только к монолитному ZIP всего рабочего пространства в `src/cloud/google-drive/client.mjs` и **не является ограничением Google Drive** (файлы в Drive могут достигать 5 ТБ). Для одного документа `.kartodoc` задаются независимые профильные лимиты (`DEFAULT_LIMITS` в `package.mjs`):
- по умолчанию на desktop/PWA: `maxArchiveBytes = 128 МиБ`, `maxDocumentJsonBytes = 16 МиБ`, `maxAssetBytes = 32 МиБ`, `maxFontBytes = 16 МиБ`, `maxAssets = 256`, `maxFonts = 32`, `maxEntries = 300`;
- на мобильных устройствах бюджет может быть ниже на этапе C3 (например, 64 МиБ) без изменения самого формата `.kartodoc`.

## Эволюция к дедупликации между документами (C5+)

В MVP C0–C4 пакеты самодостаточны: это исключает каскадные поломки при удалении файлов в Drive и делает каждый `.kartodoc` автономным файлом на диске владельца. На этапе C5+ возможен опциональный режим `shared-assets`: крупные общие ресурсы выносятся в `Ресурсы/<sha256>.<ext>` проекта, а в `dependencies.json` добавляется `driveFileId` и `sha256` как ссылка на уже загруженный объект при сохранении fallback-поддержки встроенных ресурсов.
