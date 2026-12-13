# C7a · Инструкция по ручной физической приёмке в Figma Desktop

> [!IMPORTANT]
> Автоматические проверки выполнялись только в Node.js (`v26.15.0`) и Playwright Chromium с `mockHost`.
> **Физическая приёмка в реальном Figma Desktop не проводилась и ожидает проверки владельцем.**

---

## 1. Подготовленные пути и артефакты (рабочая копия C7a)

- Рабочее дерево: `E:\Development\kartochnaya-c7a` (ветка `antigravity/c7a-figma-batch-archive`)
- Development-сборка плагина:
  - каталог: `E:\Development\kartochnaya-c7a\integrations\figma\dist\`
  - код sandbox: `E:\Development\kartochnaya-c7a\integrations\figma\dist\main.js`
  - интерфейс UI: `E:\Development\kartochnaya-c7a\integrations\figma\dist\ui.html`
  - шаблон манифеста C7a: `E:\Development\kartochnaya-c7a\integrations\figma\dist\c7a-dev-manifest.template.json`
  - сведения о сборке: `E:\Development\kartochnaya-c7a\integrations\figma\dist\build.json` (`HEAD.txt`)
- Набор тестовых пакетных архивов (`.kartobatch`):
  - каталог: `E:\Development\kartochnaya-c7a\integrations\figma\dist\batch-fixtures\`
  - генератор fixtures: `E:\Development\kartochnaya-c7a\scripts\figma-batch\generate-fixtures.mjs`
  - скрипт пересборки и подготовки комплекта: `node scripts/figma-batch/stage-acceptance.mjs`

---

## 2. Установка отдельной тестовой версии плагина в Figma Desktop

1. **Не перезаписывайте** production-манифест опубликованного Community-плагина.
2. В каталоге `E:\Development\kartochnaya-c7a\integrations\figma\dist\` скопируйте `c7a-dev-manifest.template.json` в `manifest.json`.
3. В Figma Desktop откройте **Plugins → Development → New plugin…** (для Figma Design) и создайте или выберите отдельную development-регистрацию, чтобы получить её `id` (либо используйте свой отдельный dev-ID от F2).
4. Подставьте этот `id` в `E:\Development\kartochnaya-c7a\integrations\figma\dist\manifest.json` вместо `REPLACE_WITH_FIGMA_ASSIGNED_ID`.
   Проверьте, что в `manifest.json` сохранены:
   - `"editorType": ["figma"]`
   - `"documentAccess": "dynamic-page"`
   - `"networkAccess": { "allowedDomains": ["none"] }`
5. В Figma Desktop выполните **Plugins → Development → Import plugin from manifest…** и укажите `E:\Development\kartochnaya-c7a\integrations\figma\dist\manifest.json`.

---

## 3. Подготовка тестового Draft-файла

1. Создайте новый **пустой Draft-файл** в Figma Design (например, `C7a Batch Test Draft`).
2. Не используйте реальные рабочие Draft-файлы.
3. Убедитесь, что в Figma доступны шрифты `Inter` (Regular, Bold) или `Roboto`, используемые в синтетических fixtures.

---

## 4. Чек-лист ручной физической приёмки (13 шагов)

Откройте плагин **Plugins → Development → КАРТОЧНАЯ · C7a Batch Dev**, перейдите по кнопке **«Архив»** в шапке плагина.

| № | Сценарий / Файл | Действие | Ожидаемый результат |
| --- | --- | --- | --- |
| 1 | Импорт в пустой Draft (`A-6-cards-same-day.kartobatch`) | Выберите файл, проверьте сводку (`6 документов`, `proj-c7a-main`), не ставьте галочку привязки → кнопка импорта отключена. Поставьте галочку привязки и нажмите **«Импортировать пакет»**. | Импортировано 6 фреймов; созданы секции `2026-03 · Март 2026` → `2026-03-10`; фреймы не перекрываются. |
| 2 | Проверка привязки проекта | Выберите тот же или другой файл `proj-c7a-main` (например `B-12-docs-3-weeks.kartobatch`). | Статус показывает `Файл привязан к этому проекту`, галочка привязки больше не требуется. |
| 3 | Редактируемость слоёв | Выделите любой импортированный фрейм, откройте внутренние слои (прямоугольник и текст). | Все слои нативные и редактируются (цвет, текст, размеры, позиция). |
| 4 | Группировка по датам (`B-12-docs-3-weeks.kartobatch`, `C-months-and-years.kartobatch`, `K-missing-dates.kartobatch`) | Импортируйте `B` (режим `week`), `C` (проверьте `2025-12-29` в `2026-W01`) и `K` (отсутствующие даты). | Документы разложены по ISO-неделям/месяцам без пересечения секций; документы без даты попали в секцию **`Без даты`**. |
| 5 | Проверка серий (`D-series-varied-sizes.kartobatch`, `E-rich-content.kartobatch`) | Импортируйте `D` и `E`. | Внутри секции даты для каждой серии создана вложенная секция серии; слайды идут строго слева направо в исходном порядке и в реальных пропорциях; в `E` перенесены текст, градиент и PNG/JPEG растры. |
| 6 | Повторный импорт без дубликатов (`F-reimport-new-export-timestamp.kartobatch`) | Выберите `F` (те же 6 карточек из `A`, но с другой датой экспорта `.kartofx`). | Плагин показывает `пропуск дубликатов: 6`, кнопка импорта отключена, дубликаты не создаются. |
| 7 | Изменённые и новые документы (`G-mixed-revisions.kartobatch`) | Выберите `G` (политика «Пропускать неизменённые, новые ревизии рядом») и импортируйте. | Импортировано: `4` (2 новые карточки + 2 новые ревизии с суффиксом `(rev rev-a-2)`), пропущено: `2`, старые ревизии не затёрты. |
| 8 | Сохранность ручного слоя | На той же странице (и внутри одной из секций) вручную нарисуйте свой фрейм/фигуру или секцию. Импортируйте `J-large-60-docs.kartobatch`. | Пользовательские слои и секции полностью нетронуты, новые секции и фреймы не перекрывают их. |
| 9 | Сохранность вручную переименованного и перемещённого фрейма | Переименуйте и перетащите один из фреймов `A` в сторону. Повторно откройте `A-6-cards-same-day.kartobatch`. | Переименованный/перемещённый фрейм распознан по `pluginData` и пропущен; имя, позиция и ручные правки сохранены. |
| 10 | Отказ при пакете другого проекта (`H-other-project.kartobatch`) | Выберите `H`. | Появляется красный блок `Импорт заблокирован: этот Draft привязан к проекту …`; кнопка импорта заблокирована. |
| 11 | Отказ при повреждённом пакете (`I-corrupt-container.kartobatch` и `I-corrupt-nested-kartofx.kartobatch`) | Поочерёдно выберите оба файла `I-*`. | Оба пакета отклоняются на этапе проверки CRC/декодирования до изменения документа Figma; на холсте нет лишних узлов. |
| 12 | Закрытие и повторное открытие файла Figma | Закройте вкладку Draft-файла (и окно плагина), затем откройте Draft заново и запустите плагин. | Плагин запускается без ошибок. |
| 13 | Сохранение метаданных после перезапуска | В повторно открытом Draft откройте вкладку «Архив» и выберите `A-6-cards-same-day.kartobatch`. | Привязка к `proj-c7a-main` и статус `пропуск дубликатов: 6` сохранились. |

---

## 5. Сбор диагностических данных при приёмке

1. После завершения пакетного импорта нажмите **«Скачать отчёт JSON»** (или **«Скопировать отчёт»**) в панели отчёта: сохранится файл `kartochnaya-batch-<jobId>.json` со статусом каждого документа, временем и диагностикой F0–F9.
2. В окне **⚙ Техническая диагностика** нажмите **«Скопировать сведения о сборке»** — сравните `sha` и `signature` с `E:\Development\kartochnaya-c7a\integrations\figma\dist\build.json`.
3. При обнаружении проблем в конкретном сценарии приложите `kartochnaya-batch-<jobId>.json`, номер сценария, версию Figma Desktop и скриншот расположения секций.
