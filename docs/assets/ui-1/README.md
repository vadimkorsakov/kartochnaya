# UI-1 · Сравнение реального приложения

Исходный HTML собран из main 644409242a96673a99b734469870ac76da51a8ff. Новый HTML собран из ветки UI-1 после контрольной точки C и поправки плотности D. Оба варианта сняты в Playwright Chromium из автономных HTML на одном локальном HTTP origin. Размер CSS viewport равен размеру кадра; DPR = 1. Физический Android не использовался.

## Одинаковые сценарии до и после

| Сценарий | До | После |
|---|---|---|
| Настройки, desktop 1280 × 720, тёмная тема | [Кадр](before-desktop-1280-dark.png) | [Кадр](after-desktop-1280-dark.png) |
| Редактор, desktop 1280 × 720, пустой документ 320 × 240 | [Кадр](before-desktop-1280-editor.png) | [Кадр](after-desktop-1280-editor.png) |
| Настройки, mobile 390 × 844, тёмная тема | [Кадр](before-mobile-390-dark.png) | [Кадр](after-mobile-390-dark.png) |
| Редактор, mobile 390 × 844, пустой документ 320 × 240 | [Кадр](before-mobile-390-editor.png) | [Кадр](after-mobile-390-editor.png) |

## Матрица после внедрения

| Размер | Тёмная | Светлая |
|---|---|---|
| Desktop 1024 × 768 | [Кадр](after-desktop-1024-dark.png) | [Кадр](after-desktop-1024-light.png) |
| Desktop 1280 × 720 | [Кадр](after-desktop-1280-dark.png) | [Кадр](after-desktop-1280-light.png) |
| Desktop 1920 × 1080 | [Кадр](after-desktop-1920-dark.png) | [Кадр](after-desktop-1920-light.png) |
| Mobile 320 × 640 | [Кадр](after-mobile-320-dark.png) | [Кадр](after-mobile-320-light.png) |
| Mobile 360 × 800 | [Кадр](after-mobile-360-dark.png) | [Кадр](after-mobile-360-light.png) |
| Mobile 390 × 844 | [Кадр](after-mobile-390-dark.png) | [Кадр](after-mobile-390-light.png) |
| Mobile 430 × 932 | [Кадр](after-mobile-430-dark.png) | [Кадр](after-mobile-430-light.png) |

[matrix.json](matrix.json) содержит измерения для 7 размеров × 2 тем × 4 акцентов. Во всех 56 случаях у экрана настроек и содержимого карточек горизонтальное переполнение равно нулю. Отдельный браузерный тест проверяет контраст основного действия, вторичного текста и выбранного состояния, фокус, сохранение предпочтений и побайтовое равенство PNG до и после смены оформления.

Граница UI-1: остальные разделы главного экрана и часть старой навигации сохраняют прежнюю палитру. На 320 px подпись «Резервные копии» в навигации тесная уже в исходной версии. Их общая переработка относится к UI-4.
