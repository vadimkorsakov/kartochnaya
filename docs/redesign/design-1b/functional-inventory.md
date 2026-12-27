# Функциональный реестр

[Реестр с условиями и входами](command-registry.json) · [Миграция](feature-migration-map.md) · [Индекс интерфейсных связей](../../../research/redesign/design-1b/bindings.json)

Единица учёта — операция в конкретном контексте. Включены переходы, параметры и автоматические реакции. Один смысл с несколькими входами объединён, одинаковая надпись у разных получателей разделена. Пресеты размеров, фигуры, шрифты и экземпляры элементов считаются значениями параметра. Число строк не измеряет размер продукта или востребованность.

Desktop и mobile указывают семейство входов для поиска в исходниках. Указание панели не доказывает видимость каждой ветви. Доступность проверяют по типу объекта, правам, состоянию и конкретной сборке. Прочерк означает отсутствие установленного отдельного сочетания или жеста. Ссылки на тесты обозначают ближайшие контракты подсистемы, а не утверждение, что тест вызывает каждое действие. Строка исходника — опорная точка разбора семейства.

|Раздел|Операций|ПК|Телефон|Исходник|Связанный тест|
|---|---:|---|---|---|---|
|Библиотека|17|Главная|Главная / разделы|[editor.js](../../../src/editor.js)|[home-projects-redesign.spec.js](../../../tests/home-projects-redesign.spec.js)|
|Проект|17|Главная · проект и меню файла|Главная · меню файла|[editor.js](../../../src/editor.js)|[project-integrity.spec.js](../../../tests/project-integrity.spec.js)|
|Ресурсы|10|Проект · Ресурсы / док|Ресурсы / папки|[editor.js](../../../src/editor.js)|[home-resources-and-template-card.spec.js](../../../tests/home-resources-and-template-card.spec.js)|
|Шрифты|8|Мои шрифты / выбор гарнитуры|Шрифты / поиск|[editor.js](../../../src/editor.js)|[font-categories.spec.js](../../../tests/font-categories.spec.js)|
|Документы|13|Верхняя лента / плюс|Заголовок / список вкладок|[editor.js](../../../src/editor.js)|[mobile-document-tabs.spec.js](../../../tests/mobile-document-tabs.spec.js)|
|Вид|14|Панель масштаба / линейки|Верхние кнопки / два пальца|[editor.js](../../../src/editor.js)|[editor-keyboard-zoom.spec.js](../../../tests/editor-keyboard-zoom.spec.js)|
|История|5|Док / история|Верх / системная навигация|[editor.js](../../../src/editor.js)|[inline-text.spec.js](../../../tests/inline-text.spec.js)|
|Выбор|13|Холст / дерево|Касание / быстрые действия|[editor.js](../../../src/editor.js)|[layer-grouping.spec.js](../../../tests/layer-grouping.spec.js)|
|Объект|31|Холст / инспектор / ПКМ|Рамка / Ещё / свойства|[editor.js](../../../src/editor.js)|[inspector-live-transform.spec.js](../../../tests/inspector-live-transform.spec.js)|
|Слои|13|Дерево слева / меню|Слои / ⋯ / Выбрать|[editor.js](../../../src/editor.js)|[layer-grouping.spec.js](../../../tests/layer-grouping.spec.js)|
|Текст|16|Док / двойной клик / инспектор|Текст / правка / Готово|[editor.js](../../../src/editor.js)|[inline-wysiwyg.spec.js](../../../tests/inline-wysiwyg.spec.js)|
|Набор|21|Инспектор · текст|Лента формата / интервалы|[editor.js](../../../src/editor.js)|[selected-text-formatting.spec.js](../../../tests/selected-text-formatting.spec.js)|
|Оформление|13|Текст · оформление|Формат / дополнительные параметры|[editor.js](../../../src/editor.js)|[text-decorations.spec.js](../../../tests/text-decorations.spec.js)|
|Списки|16|Текст / списки|Формат / список|[editor.js](../../../src/editor.js)|[paragraph-lists.spec.js](../../../tests/paragraph-lists.spec.js)|
|Мобильный ввод|10|Настройки режима телефона|Редактор текста / панель|[app-view.mjs](../../../src/editor/mobile-rich-text/app-view.mjs)|[mobile-rich-text-app.spec.js](../../../tests/mobile-rich-text-app.spec.js)|
|Текст вдоль границ|10|ПКМ / выделенная область|Ещё / лента|[editor.js](../../../src/editor.js)|[canvas-graph.spec.js](../../../tests/canvas-graph.spec.js)|
|Изображение|13|Док / инспектор / ПКМ|Фото / кадрирование|[editor.js](../../../src/editor.js)|[crop-overlay-controls.spec.js](../../../tests/crop-overlay-controls.spec.js)|
|Фигуры|12|Док / каталог|Фигуры|[editor.js](../../../src/editor.js)|[shape-catalog.test.mjs](../../../tests/shape-catalog.test.mjs)|
|Перо|9|Док / узлы|Скрыто CSS 1089|[editor.js](../../../src/editor.js)|[vector-tight-bounds.spec.js](../../../tests/vector-tight-bounds.spec.js)|
|Рисование|11|Кисть / ПКМ|Скрыто CSS 1089|[editor.js](../../../src/editor.js)|[brush-performance.spec.js](../../../tests/brush-performance.spec.js)|
|Область|16|Док / ПКМ по выделению|Лента / область|[editor.js](../../../src/editor.js)|[region-effects.spec.js](../../../tests/region-effects.spec.js)|
|Маски|8|ПКМ по слою / миниатюра|Слои / ⋯|[editor.js](../../../src/editor.js)|[layer-mask-menu-ui.spec.js](../../../tests/layer-mask-menu-ui.spec.js)|
|Окраска|26|Инспектор / палитра|Цвет / градиент|[editor.js](../../../src/editor.js)|[gradients.spec.js](../../../tests/gradients.spec.js)|
|Эффекты|20|Инспектор / эффекты|Лента / эффекты|[editor.js](../../../src/editor.js)|[effects-popover.spec.js](../../../tests/effects-popover.spec.js)|
|Серия|10|Холсты / плюс|Холсты / список|[editor.js](../../../src/editor.js)|[template-series.spec.js](../../../tests/template-series.spec.js)|
|Экспорт|12|Справа или Главная / Экспорт|Меню документов / Экспорт|[editor.js](../../../src/editor.js)|[navigation-export.spec.js](../../../tests/navigation-export.spec.js)|
|Импорт|6|Главная / Экспорт / перетаскивание|Главная / Экспорт|[editor.js](../../../src/editor.js)|[native-document.smoke.spec.js](../../../tests/native-document.smoke.spec.js)|
|Запись|5|Статус / закрытие|Экстренное действие при ошибке|[editor.js](../../../src/editor.js)|[document-save.spec.js](../../../tests/document-save.spec.js)|
|Локальные копии|12|Резервные копии / ZIP|Главная / копии|[ui.mjs](../../../src/backup/ui.mjs)|[zip-backup.spec.js](../../../tests/zip-backup.spec.js)|
|Облачные копии|13|Резервные копии / провайдер|Копии / провайдер|[cloud-ui.mjs](../../../src/backup/cloud-ui.mjs)|[cloud-backup.spec.js](../../../tests/cloud-backup.spec.js)|
|Аккаунт|8|Netlify / пространство / управление|Меню пространства|[library-ui.mjs](../../../src/cloud/google-drive/library-ui.mjs)|[cloud-c63b-drive-auth.spec.js](../../../tests/cloud-c63b-drive-auth.spec.js)|
|Облачная библиотека|17|Netlify / проекты / меню|Проект / меню и выбор|[workspace-ui.mjs](../../../src/cloud/google-drive/workspace-ui.mjs)|[cloud-library.spec.js](../../../tests/cloud-library.spec.js)|
|Кэш|8|Настройки хранилища и меню документа|Настройки устройства|[storage-settings.mjs](../../../src/cloud/google-drive/storage-settings.mjs)|[cloud-sync-c5.spec.js](../../../tests/cloud-sync-c5.spec.js)|
|Синхронизация|12|Статус Drive / баннер|Статус / диалог|[conflict-ui.mjs](../../../src/cloud/google-drive/conflict-ui.mjs)|[cloud-sync-c5.spec.js](../../../tests/cloud-sync-c5.spec.js)|
|Версии|13|Меню документа / статус редактора|Меню / просмотр версии|[history-ui.mjs](../../../src/cloud/google-drive/history-ui.mjs)|[cloud-revision-history.spec.js](../../../tests/cloud-revision-history.spec.js)|
|Приложение|5|Главная / настройки и статус|Статус PWA / настройки|[runtime.mjs](../../../src/pwa/runtime.mjs)|[pwa-runtime.test.mjs](../../../tests/pwa-runtime.test.mjs)|
|Обмен Figma|11|Главная / Экспорт / .kartofx|Экспорт / Figma|[figma-exchange.mjs](../../../src/editor/figma-exchange.mjs)|[exchange-import-storage.test.mjs](../../../tests/exchange-import-storage.test.mjs)|
|Пакет Figma|23|Экспорт / пакет|Экспорт / пакет|[figma-batch-ui.mjs](../../../src/editor/figma-batch-ui.mjs)|[cloud-c7c-figma-batch.spec.js](../../../tests/cloud-c7c-figma-batch.spec.js)|
|Плагин Figma|19|Окно плагина|Нет отдельного Android-клиента|[ui.ts](../../../integrations/figma/src/ui.ts)|[round-trip.test.ts](../../../integrations/figma/test/round-trip.test.ts)|
|Плагин · архив|14|Архив|Только Figma|[batch-ui.ts](../../../integrations/figma/src/batch-ui.ts)|[batch-controller.test.ts](../../../integrations/figma/test/batch-controller.test.ts)|
|Диагностика Figma|11|Инструменты плагина|Только Figma|[ui.ts](../../../integrations/figma/src/ui.ts)|[qa-sha.test.ts](../../../integrations/figma/test/qa-sha.test.ts)|
|Параметры документа|6|Инспектор без выбора|Настройки холста|[editor.js](../../../src/editor.js)|[document-save.spec.js](../../../tests/document-save.spec.js)|
|Групповая типографика|3|Инспектор множества|Проверить применимость в ленте|[editor.js](../../../src/editor.js)|[selected-text-formatting.spec.js](../../../tests/selected-text-formatting.spec.js)|

Всего 550 операций в 43 разделах. Индекс охватывает 53 файла с совпадениями, включая служебные атрибуты. Это лексический поиск. Ссылки на dataset, маркеры событий @ и узлы с # могут относиться к одному действию. Генераторы с вычисляемыми именами требуют чтения вручную.

## Дополнительные связи

Состояния открытия и доступности подтверждать по исходникам и журналам из [покрытия](coverage.md). Модули без прямого DOM влияют на действия через ограничения модели. Ниже указаны места, в которых нельзя менять контракт при переносе.

|Семейство|Контракт и зависимость|
|---|---|
|Слои, импорт, серия|src/model/canvas-graph.mjs и group-plan.mjs сохраняют связи и порядок. src/storage/indexeddb.mjs определяет границы транзакции.|
|Текст|model/rich-text.mjs, paragraph-style.mjs, render/rich-text-layout.mjs, editor/wysiwyg-session.mjs, editor/mobile-rich-text/session.mjs. Не хранить второй канонический текст.|
|Объекты|core/geometry.mjs, pen-path.mjs, gradient-model.mjs, shape-catalog.mjs, zoom.mjs. Ручки рисуются в экранных координатах.|
|Печать и эффекты|render/layer-masks.mjs, card-paint.mjs и export-resources.mjs. Проверять загрузку ресурсов перед PNG.|
|Восстановление|backup/archive.mjs, prepared.mjs, replace.mjs, selective-restore.mjs, instances.mjs. Не менять атомарность или блокировки вкладок.|
|Провайдеры|cloud/google-drive/gis.mjs, session.mjs, working-copy.mjs, revision-restore.mjs. Для Яндекса отдельны cloud/yandex-disk/oauth.mjs и oauth/yandex-callback.html.|
|Обмен|exchange/contract.mjs, zip.mjs, storage/exchange-import.mjs, editor/figma-batch-container.mjs. Плагин отдельно проверяет пакет в integrations/figma/src/preflight.ts.|
|Оболочка|pwa/editor-hook.js, sw.js и runtime.mjs. Различать автономный файл, ZIP PWA и Netlify.|
