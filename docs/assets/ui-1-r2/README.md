# UI-1-R2 · проверка редактора ПК

Эталон [DESIGN-4A](https://github.com/vadimkorsakov/kartochnaya/tree/cccb9c80250c6eb6234c18249a57664251df86e2/research/redesign/design-4a) · [компактный режим](https://github.com/vadimkorsakov/kartochnaya/blob/cccb9c80250c6eb6234c18249a57664251df86e2/research/redesign/design-4a/shots/compact.jpg).

Снимки сделаны в Chromium через Playwright на Windows, масштаб устройства 1. В точке B использован документ с текстом и фигурой. В точке C использован импортированный тестовый документ с фотографией, текстом, контуром, фигурами и вложенными группами. Для фото взят `art.jpg` из DESIGN-2. Сравнение R1 сделано после B, до изменения дерева.

| Проверка | До | После |
| --- | --- | --- |
| Масштаб, направляющие через центр кнопки, увеличение 8× | [R1](before-guides.png) | [R2](after-guides.png) |
| Панель инструментов | [R1](before-rail-dark.png) | [R2](after-rail-dark.png) |
| Тема и акцент | [R1](before-settings-light.png) | [R2](after-settings-light.png) |
| Числовые поля | [R1](before-fields-light.png) | [R2](after-fields-light.png) |
| Экспорт | [R1](before-export-light.png) | [R2](after-export-light.png) |
| Компактные слои | [R1](r1-icons-light.png) | [R2](r2-icons-light.png) |
| Компактные слои, тёмная тема | [R1](r1-icons-dark.png) | [R2](r2-icons-dark.png) |
| Миниатюры | [R1](r1-tree-light.png) | [R2](r2-tree-light.png) |
| Миниатюры, тёмная тема | [R1](r1-tree-dark.png) | [R2](r2-tree-dark.png) |

[Нажатие](after-pressed.png) · [Фокус](after-focus.png) · [Недоступный повтор](after-history.png) · [Наведение на слой](r2-hover.png) · [1280×720](after-1280-light.png) · [1440×900](after-editor-light.png) · [1920×1080](after-1920-dark.png) · [390×844](after-mobile.png).

Центры значков измерены по `getBoundingClientRect()` относительно кнопок. Смещение по X у обеих кнопок масштаба уменьшилось с +2,5 до 0 px. По Y у трёх значков темы уменьшилось с −2,09 до 0 px. На снимках с направляющими центр видимой части знаков масштаба отличается от центра кнопки максимум на 0,5 px после правки.

В компактном режиме высота строки уменьшилась с 36 до 32 px. В документе на 1440×900 левый край кнопки блокировки теперь на X=177, видимости на X=207 во всех восьми строках. Ранее обе колонки смещались на 10 px между корнем и вторым уровнем. Вложенность ограничена тремя шагами по 16 px, в узкой панели двумя по 8 px. Полное имя доступно в подсказке.
