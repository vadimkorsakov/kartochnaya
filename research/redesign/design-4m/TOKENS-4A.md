# Общие роли DESIGN-4A → DESIGN-4M-R1

Эталон cccb9c8, style.css, projects.js, DESIGN-3 model.js. Принципы [HIG](https://developer.apple.com/design/human-interface-guidelines/) для иерархии, групп и контекстных команд, [M3](https://m3.material.io/) для касания. Размеры в CSS px.

| Роль | 4A | R1 |
|---|---|---|
| Рабочая область | desk #e9ebf1 / #15161d | ground, canvas-bg |
| Меню, панели, карточки | surface #fff / #22232b | surface |
| Поля, сегменты, миниатюры | field #f2f4f8 / #30323d | surface-2 |
| Разделители | line #e6e8ee / #393b46 | border, 1 px |
| Текст | ink #21232e / #f4f4fa | ink |
| Вторичный | sub #5b6071 / #b8bdcc | ink-2, ink-3 |
| Тень | shadow | shadow-pop, shadow-sheet |
| Шрифт | Manrope 12/13/16/28 | Manrope 12/14/16/20 |
| Шаги | 4/8/12/16/24 | sp-2/4/5/6/8 |
| Скругление | 8/13/16 | 8/14/16 |
| Поле, кнопка | 32, плотный 29 | 40–44, ряд слоя 38 |
| Значки | Rounded 19/22 | Rounded 18/20/22 |
| Выделение, нажатие | a, тон акцента | accent-ink, accent-soft, active-bg |
| Фокус, отключение | 2 px a, 52% | 2 px accent, 52% |
| Удаление | отдельная группа | danger, danger-soft |
| Основное действие | a/on | accent/accent-fg |

| 4A | Базовый цвет | R1 | Старые ключи |
|---|---|---|---|
| Ирис | #7457ed | indigo | indigo, violet |
| Хвоя | #006d65 | teal | teal, green |
| Рубин | #b73559 | rose | rose, amber |
| Синий | #2759c6 | blue | blue, graphite |

Алгоритм 4A корректирует яркость до ≤ 0,14 в светлой теме и ≥ 0,405 в тёмной. Явная и системная темы используют одинаковые значения. Цвета рисунка, заливки и контрастного фона текста принадлежат документу.
