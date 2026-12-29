# UI-1-R1 · Галерея и матрица визуальных проверок

Снимки сняты в Playwright Chromium (Windows, DPR = 1) из локальной сборки `src/` с подключёнными общими токенами `src/styles/design-system.css`, встроенными Manrope и Material Symbols Rounded. Физические устройства Android и системный IME не проверялись.

## Редактор: 2 темы × 4 акцента

### Desktop 1280 × 720
| Акцент | Светлая | Тёмная |
|---|---|---|
| Ирис (`indigo`) | [Кадр](editor-1280-light-indigo.png) | [Кадр](editor-1280-dark-indigo.png) |
| Хвоя (`teal`) | [Кадр](editor-1280-light-teal.png) | [Кадр](editor-1280-dark-teal.png) |
| Рубин (`rose`) | [Кадр](editor-1280-light-rose.png) | [Кадр](editor-1280-dark-rose.png) |
| Синий (`blue`) | [Кадр](editor-1280-light-blue.png) | [Кадр](editor-1280-dark-blue.png) |

### Mobile 390 × 844
| Акцент | Светлая | Тёмная |
|---|---|---|
| Ирис (`indigo`) | [Кадр](editor-390-light-indigo.png) | [Кадр](editor-390-dark-indigo.png) |
| Хвоя (`teal`) | [Кадр](editor-390-light-teal.png) | [Кадр](editor-390-dark-teal.png) |
| Рубин (`rose`) | [Кадр](editor-390-light-rose.png) | [Кадр](editor-390-dark-rose.png) |
| Синий (`blue`) | [Кадр](editor-390-light-blue.png) | [Кадр](editor-390-dark-blue.png) |

## Расширенная desktop-матрица (Ирис)

| Сценарий | Светлая | Тёмная |
|---|---|---|
| Главный экран 1280 × 720 (без «Экспорта» и истории редактора) | [Кадр](home-1280-light.png) | [Кадр](home-1280-dark.png) |
| Текстовый инспектор 1280 × 720 (3 холста, активный `U`, полный `Интерлиньяж`) | [Кадр](editor-text-1280-light.png) | [Кадр](editor-text-1280-dark.png) |
| Компактные слои 1280 × 720 | [Кадр](editor-compact-1280-light.png) | [Кадр](editor-compact-1280-dark.png) |
| Desktop 1024 × 768 | [Кадр](editor-1024-light.png) | [Кадр](editor-1024-dark.png) |
| Desktop 1920 × 1080 | [Кадр](editor-1920-light.png) | [Кадр](editor-1920-dark.png) |

## Редактор заливки (`DESIGN-4A`)

| Режим | Снимок |
|---|---|
| В панели (`fill-in-panel`) | [Кадр](fill-panel.png) |
| Плавающее окно (`float`) | [Кадр](fill-float.png) |

## Границы этапа

- Мобильная перекомпоновка панелей и переработка библиотеки проектов относятся к UI-3 и UI-4.
- Прогон `tests/selected-text-interaction.spec.js` и буфер обмена в `tests/mobile-rich-text-app.spec.js` требуют Linux CI из-за особенностей Windows (`[0,7]` vs `[0,6]` при dblclick и CRLF в буфере обмена).
- Автономный HTML, PWA ZIP и 19 исторических файлов `kartochnaya v0.45/` сохранены без нарушений контракта.
