# FIX-UX-1-R4.1 — копирование подтверждённого crop

Исходный HEAD: `3ca7b475b1380f728b24a29110997411030f6e1f`.
Ветка и существующий Draft PR #262 сохранены. Начальное дерево чистое;
удалённый HEAD совпал, main — `a45e694daeb9fe32abec0a777d26ceebe76a5a4e`.
Успех полного R4 CI, Figma CI, Firefox 23/23 и Preview сообщён владельцем;
здесь он не выдаётся за независимо полученный результат R4.1.

## Воспроизведение

На неизменённом R4 Playwright/штатный Chromium воспроизвёл оба дефекта:
Ctrl+D во время crop и Ctrl+C → Cancel → Ctrl+V дали FAIL. Копии содержали
cropX=14.43, cropY=10.2, cropZoom=1.2214027581601699, imageFit=crop
вместо исходных 0/0/1/fill. Контроль копирования после Done прошёл.
Итого исходный прогон: 2 FAIL / 1 PASS.

Три теста используют настоящие mouse drag/wheel, сочетания клавиатуры и кнопки.
Фото находится в произвольном замкнутом векторе; проверяются original/copy,
параметры контура, реальные записи IndexedDB и документ после reload.
Наблюдение модели — существующий JSON-экспорт, IDB — readonly transaction complete.

## Исправление и семантика

Одна строка в selectedCanvasGraph: selectCanvasGraph получает
cropConfirmedDocument(app.doc). ID выделения и групп прежние. Модельный граф
и remapCanvasGraph не изменялись, включая правила групп, clipping, boundary,
внутренних/внешних ссылок и переноса между документами/холстами.

Copy не завершает crop и копирует подтверждённое состояние. Duplicate строит
подтверждённую копию; последующая смена выделения по прежнему отменяет crop
оригинала. После Done активной сессии нет, проекция возвращает подтверждённый
документ с новым crop. Новая архитектура и новый формат данных не вводились.

## Проверки

- Chromium: 80/80 PASS — crop-transaction (26, включая три новых), canvas-graph (22), interaction-lock (9), layer-grouping (23).
- C8.2-LIVE-1: 2/2 PASS, Chromium и standalone.
- test:source: 17/17 PASS; test:unit: 828/828 PASS.
- build и build:verify: PASS; git diff --check: PASS.
- Исходные два браузерных FAIL превратились в PASS; контроль после Done остался PASS.

Свежий GitHub CI/Preview для R4.1 здесь не проверен: GitHub API запрещён политикой среды. Firefox локально повторно не запускался; новый набор включён в существующий Firefox crop suite CI.
Логи RED/GREEN сохранены отдельно в Cloud workspace. Глобальный аудит и полная
многочасовая CI-матрица локально не повторяются. GitHub API/browser по прежнему
недоступны при selected_only; handoff готовится отдельным Markdown-файлом.
Merge, production deploy и перевод PR из Draft не выполняются.
