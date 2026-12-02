# Ручная приёмка development-плагина

Нужны Figma Desktop для macOS/Windows, право редактирования и пустой тестовый файл. Работать только с синтетикой. Стартовый пример уже есть в [черновике Figma](https://www.figma.com/design/Neq3Phvz44WhjoHIAtAlrA), его тестовые слои можно использовать для обратного чтения. У подключённой учётной записи в F0 был Starter/Full.

## Сборка и регистрация

Из корня репозитория:

```sh
cd research/figma-integration
npm ci
npm test
npm run build
node fixtures/generate.mjs
```

Команда пишет `dist/main.js`, `ui.html`, `manifest.template.json` и `dist/fixtures/`. Готовую сборку можно скачать из job артефактов PR в GitHub Actions под именем `figma-f0-development`. Она содержит тот же шаблон манифеста. В Desktop открыть пустой Figma Design, перейти в Plugins → Development → New plugin, выбрать Figma Design, указать имя и папку. Figma выдаст `id` в созданном `manifest.json`. Чтобы привязать F0 к выданному ID, есть два пути:

1. После скачивания скопировать `manifest.template.json` в `manifest.json` и заменить placeholder в поле `id` на выданное значение. В исходной папке можно выполнить `npm run build -- --plugin-id <Figma-assigned-id>`, затем запустить генератор fixtures.
2. Если ID зарегистрирован на исходную папку, сохранить путь регистрации. Положить `main.js` и `ui.html` рядом с выданным manifest и перенести в него настройки из шаблона, сохранив выданный `id`. Если место регистрации новое, использовать Plugins → Development → Import new plugin from manifest…; надёжность повторной привязки того же ID проверить в самом Desktop.
3. Открыть Plugins → Development → КАРТОЧНАЯ · F0. Community publish для этой проверки не требуется. [Инструкция Figma](https://help.figma.com/hc/en-us/articles/360042786733-Create-a-classic-plugin-for-development), [manifest](https://developers.figma.com/docs/plugins/manifest/).

## Порядок приёмки

| Сценарий | Шаги, ожидаемые результаты и артефакты |
| --- | --- |
| Основной импорт | Загрузить `template.f0.json`. Ожидать один frame 420×300, 6 нативных листовых объектов и 2 группы, порядок и имена как в fixture. Изменить имя, положение, цвет и семейство и начертание диапазона. Удостовериться, что TextNode правится штатно. Проверить дробные и отрицательные координаты, зеркальный эллипс, текст и два изображения. Кадрирование/маски исходного fixture отмечены предупреждениями. |
| Серия и шаблон | Загрузить `series.f0.json`. Проверить frame 320×240 и frame 420×300, порядок и горизонтальный gap 80. Обратная команда F0 создаёт по документу на frame. F8 проверит сборку серии, дубликаты имён и задаваемый активный слайд. |
| Ошибка и шрифты | `missing-font.f0.json` должен показать missing face без новых фреймов. Указать точные доступные family/style замены; проверить явный отчёт и отсутствие случайной подстановки. `invalid-hash.f0.json` должен остановить выполнение, состояние файла прежнее. При ошибке после начала записи подтвердить rollback и состояние Undo. |
| Нативный обратный экспорт | В отдельном фрейме вручную создать текст с двумя диапазонами, прямоугольник, группу и PNG. Экспортировать выбранный frame. Вынести UI-сохранённый JSON, посмотреть диагностику. JSON и PNG берутся отдельными командами. Проверить, что исходные узлы и metadata в Figma не менялись от экспорта. |
| Round-trip | Изменить текст, кегль, цвет, x/y, размер, поворот, изображение, видимость и порядок на экспортированном native frame. Дублировать слой и frame, переместить слой, разгруппировать, удалить clipping base, скопировать в другой тестовый файл. В обратной модели прочитать реальные изменения и диагностировать provenance даже при удалённых или недоступных метках. В dev console повторить проверку private pluginData с тем же выданным ID и измерить поведение копий. |
| Типографика | Проверить Inter Regular/Bold и пользовательский шрифт, пропущенный face, justify, смешанные размеры/цвет, underline/strike, индексы, список, combined accents, emoji/ZWJ, пустые строки, финальный LF и пробел. Для расширенных свойств 0.1 ожидаются сообщённые потери. Отдельно проверить Web/Desktop font catalog, связки keyboard/IME и вариативные оси. |
| Графика | Команда «Создать графический тест» создаёт синтетический фрейм из clip, radial gradient, dash, shadow и editable vector. Убедиться в правильном диапазоне маски и порядке при rotation, а также работе native crop. Снять рендеры для gradient endpoint и видимых границ эффектов. Сравнить перенос поддержанных объектов и отчёт о потерях остальных. |
| Ёмкость и host | Уточнить размеры сообщений UI, загрузить 10/100/300/1000 слоёв, 100/400 текстовых абзацев, несколько больших images. Отмечать latency, peak RSS если доступна, отмену и восстановления. Проверить, что сеть плагина выключена, а запуск происходит в актуальном Desktop на Starter. |

Преобразование выгрузки Figma в штатный JSON для отдельного профиля КАРТОЧНОЙ:

```sh
node fixtures/generate.mjs decode ./from-figma.json ./dist/decoded/
```

В КАРТОЧНОЙ открыть библиотеку чистого профиля и загрузить `document-1.json` через JSON import. При нескольких документах импортировать каждый отдельно. `diagnostics.json` содержит предупреждения. В браузере вызвать экспорт PNG для исходника, PNG из Figma через кнопку плагина и PNG новой копии. Сохранять размеры 1×, сведения о платформе, версии обоих приложений, цветовой профиль и точные faces. Сначала сравнить структуру и редактируемость, затем изображения.

Для пикселей использовать абсолютную ошибку, число отличных пикселей, SSIM и различие alpha по выровненным холстам. Для геометрии сравнивать вершины/координаты/габариты слоёв и render bounds, для текста — box, line breaks, baseline и widths, для масок — границу, мягкую alpha и размытие. Порог задаётся отдельно по классу после нескольких замеров. Исторические PNG-эталоны приложения не обновлять. [Замеры F0](10-spike-results.md).

Два адресных Playwright-сценария проверяют импорт и PNG в КАРТОЧНОЙ. Выполнять из корня с установленными зависимостями и доступным Chromium:

```sh
npm run build
node research/figma-integration/fixtures/generate.mjs
node research/figma-integration/fixtures/generate.mjs decode research/figma-integration/dist/fixtures/template.f0.json research/figma-integration/dist/decoded
node research/figma-integration/fixtures/generate.mjs decode research/figma-integration/dist/fixtures/figma-native.f0.json research/figma-integration/dist/decoded-native
npx playwright test -c research/figma-integration/playwright.config.cjs
```
