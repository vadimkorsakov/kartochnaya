# UI-2.1 — visual evidence

All product captures are real built distributions in local Chromium on Windows, device scale 1. Content is synthetic test material. DESIGN-4A captures come from approved commit `cccb9c80250c6eb6234c18249a57664251df86e2` without modifying its source.

## Matched before / after, 1280 × 720, light / Iris

| State | Main 612da4a | UI-2.1 |
|---|---|---|
| Canvas | [before](before-1280-light-canvas.png) | [after](after-1280-light-canvas.png) |
| Shape | [before](before-1280-light-shape.png) | [after](after-1280-light-shape.png) |
| Text | [before](before-1280-light-text.png) | [after](after-1280-light-text.png) |

## Final state samples

[Photo](after-1280-light-photo.png) · [Group](after-1280-light-group.png) · [Mixed selection](after-1280-light-multiple.png) · [Locked](after-1280-light-locked.png)

[1024 dark shape](after-1024-dark-shape.png) · [1024 dark text](after-1024-dark-text.png) · [1024 locked](after-1024-dark-locked.png) · [1024 long name / mask / focus](after-1024-long-name-mask.png)

[1920 system canvas](after-1920-system-canvas.png) · [1920 system group](after-1920-system-group.png)

## Reference and measured geometry

[DESIGN-4A 1280](reference-editor-1280.png) · [1024](reference-editor-1024.png) · [1920](reference-editor-1920.png)

[Product 1024](measurements-1024.json) · [1280](measurements-1280.json) · [1920](measurements-1920.json)

[Reference 1024](reference-measurements-1024.json) · [1280](reference-measurements-1280.json) · [1920](reference-measurements-1920.json)

The reports retain 84 theme/accent/state results per size and representative geometry, including actual icon ink bounds. Passing tests alone is not the visual comparison: the captures were inspected, and changes/intentional differences are described in [the implementation report](../../ui-2-1-desktop-inspector.md).

The `a-*` and initial `before-*1280.png` files are checkpoint history; matched comparisons above are the final review set. No test PNG baselines were changed.

## UI-2.1-R1 · Codex Cloud / Chromium

Одинаковый синтетический документ на исходном HEAD `55cdee4` и сборке R1. На сравнениях слева показано исходное состояние, справа — исправленное.

- [Холст без выделения при 1280 × 720](r1/canvas-before-after.png). Линейки и вписывание доступны над холстом. Экспорт открывается из верхней панели.
- [Расширенная типографика при 1280 × 720](r1/typography-before-after.png). Во всех восьми сочетаниях темы и акцента высота кнопок составляет 32 px, интервал в ряду — 4 px. В исходной сборке между подчёркиванием и его настройками измерено пересечение 1 px, а автоподбор занимал 53,8125 px. После исправления его ширина составляет 36 px.
- [Экспорт при 1024 × 768 в тёмной теме](r1/export-1024-dark.png). Все пять маршрутов доступны при выделенном объекте. Ширина окна составляет 308 px.

Проверены 1920 × 1080, 1280 × 720 и 1024 × 768, обе темы, системный режим и четыре акцента. Поля геометрии сохранили размер 133,5 × 32 px. Проверка типографики и экспорта добавляет 24 сочетания разрешения, темы и акцента. Результаты сборок и визуальных тестов записываются в каталоги артефактов Playwright.
