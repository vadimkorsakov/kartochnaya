# Матрица совместимости КАРТОЧНАЯ ↔ Figma

Матрица классифицирует возможности целевой архитектуры. Код F0 покрывает подмножество. Класс A/B оценивает семантику поля, а совпадение пикселей измеряется отдельно. Источник указывает подтверждённую часть соответствия, например наличие API или конкретный тест. [Машиночитаемые строки с раздельными полями для обоих направлений](compatibility-matrix.json).

| Класс | Визуальный результат | Редактируемость | Round-trip | Метаданные | Fallback |
| --- | --- | --- | --- | --- | --- |
| A | близкое при штатном рендере | полная | нативные поля | обычно без метаданных | сообщить об ошибке |
| B | зависит от перевода единиц/движка | основная сохраняется | для согласованного подмножества | метка для неоднозначных исходных параметров | нативное приближение и предупреждение |
| C | зависит от стека и композиции | частичная; составные слои | условно при нетронутых производных | ID владельца и признаки производных | изолировать или пропустить несовместимую часть |
| D | визуальная копия отдельного объекта | положение/контур; потеря исходных параметров | только с достоверной исходной семантикой | описание fallback, источник при согласии | локальный вектор или растр |
| E | свойство визуально отсутствует | исходное свойство не редактируется | условно с метаданными | обязательны, применять по зависимостям | предупреждение и перенос базового объекта |
| F | эквивалент отсутствует | нет | нет | адресное предупреждение | пропуск возможности |
| U | измерений недостаточно | не определена | не определена | определить после проверки | приёмка до допуска в релиз |

P1 — ядро MVP, P2 — расширение, P3 — отдельная оценка. Всего 127 возможностей.

| Направление | A | B | C | D | E | F | U |
| --- | --- | --- | --- | --- | --- | --- | --- |
| КАРТОЧНАЯ → Figma | 15 | 61 | 21 | 5 | 5 | 17 | 3 |
| Figma → КАРТОЧНАЯ | 14 | 67 | 14 | 7 | 13 | 8 | 4 |

F0.1 подтверждает на одном Desktop-экспорте порядок слоёв, вложенность, перенос геометрии с отражением, базовые диапазоны текста, повторное использование PNG и чтение private pluginData с прежним ID. Классы и счётчики отражают заявленную семантику по всей матрице. [Результаты и пределы проверки](10-spike-results.md).

## Структура

| Возможность | КАРТОЧНАЯ | Figma | К → F | F → К | Преобразование и пределы | P | Источник |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Координаты дробные и отрицательные | x,y | relativeTransform | B | B | Перевести локальную матрицу в систему холста | 1 | [10 · локальный прототип](10-spike-results.md) |
| Размер и bounds | w,h; контур painter | width,height, absoluteBoundingBox, absoluteRenderBounds | A | A | Сравнивать локальные размеры и render bounds отдельно | 1 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Точка привязки и центр вращения | центр w/h | аффинная матрица | B | B | Учитывать смещение центра в обе стороны | 1 | [10 · локальный прототип](10-spike-results.md) |
| Вращение | rotation, Canvas y вниз | relativeTransform | B | B | Матрица, а не присвоение угла из UI | 1 | [10 · локальный прототип](10-spike-results.md) |
| Отражение и отрицательный масштаб | flipX/Y | отрицательный детерминант | B | B | Сохранить ось как метку только при неизменной матрице | 1 | [10 · локальный прототип](10-spike-results.md) |
| Масштаб | w/h и размеры paint | resize, scale | B | B | Разложить масштабы осей; отдельно text/stroke | 1 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Shear | геометрия без shear | общая affine | F | D | Контур/растр слоя либо предупреждение | 3 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Вложенные матрицы | геометрия листьев в холсте | absoluteTransform | B | B | inv(root) × absolute; исключить размещение самого фрейма | 1 | [10 · локальный прототип](10-spike-results.md) |
| Группы и вложенность | groups, groupId, parentId | GroupNode | B | B | Вложить непрерывные интервалы; группы Figma через рассчитанные матрицы | 1 | [10 · нативный сценарий MCP](10-spike-results.md) |
| Перемежающиеся группы | плоский стек | поддерево рисуется целиком | C | F | Развернуть группу с флагами наследования в прежнем z-порядке | 2 | [10 · локальный прототип](10-spike-results.md) |
| Пустые группы | группа без потомков | Frame без fill или omit | C | B | Пустой прозрачный контейнер с меткой либо пропуск | 3 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Наложение и очередность | elements снизу вверх | children снизу вверх | A | A | Соблюдать порядок; проверить Auto Layout counter-axis stroke/z-order отдельно | 1 | [10 · нативный сценарий MCP](10-spike-results.md) |
| Имена | name/title/label | name | A | A | Сохранить строки, дубликаты разрешены | 1 | [10 · локальный прототип](10-spike-results.md) |
| Видимость | visible и предки | visible и предки | A | A | Скрытые узлы входят в пакет | 1 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Блокировка | locked и предки | locked и предки | A | A | Флаг слоя и флаг контейнера | 1 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Прозрачность слоя | 0..100 | 0..1 | A | A | Нормировать; не умножать paint opacity дважды | 1 | [10 · локальный прототип](10-spike-results.md) |
| Прозрачность группы | нет группового буфера модели | group.opacity | F | C | Точное схлопывание требует буфера на пересечениях; допускается локальный растр | 3 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Фон, альфа и весь холст | background, backgroundAlpha | Frame fills | A | A | Однотонный paint фона; сложный фон отдельным нижним слоем | 1 | [10 · локальный прототип](10-spike-results.md) |
| Обрезка за границей | полотно конечного размера | clipsContent | A | B | Сохранять слой за границей; помечать добавленную обрезку | 1 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Вложенные фреймы | группы и плоский холст | FrameNode | C | C | Группа + подложка; clipping/opacity отдельными операциями | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Проект и папки ресурсов | projects + docs + resources | Page/section + manifest | E | E | Связь проекта ограничить меткой, никаких соседних записей | 3 | [01 · исходная модель](01-current-model-audit.md) |
| Серия слайдов | card.slides + activeSlideIndex | несколько FrameNode | B | B | Серия/порядок в package; вкладка и root mirror локальны | 2 | [10 · локальный прототип](10-spike-results.md) |
| Шаблон | doc type template | FrameNode + role | B | B | Копия шаблона, тип — происхождение | 2 | [10 · локальный прототип](10-spike-results.md) |
| Палитра, направляющие, title layer, collapsed | palette/rulers/isTitleLayer/collapsed | нет единой семантики | E | F | Переносить только необходимое для восстановления своей модели | 3 | [01 · исходная модель](01-current-model-audit.md) |

## Фигуры

| Возможность | КАРТОЧНАЯ | Figma | К → F | F → К | Преобразование и пределы | P | Источник |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Прямоугольник | rect, corner | RectangleNode | A | A | Прямоугольник остаётся параметрическим | 1 | [10 · нативный сценарий MCP](10-spike-results.md) |
| Круг и эллипс | circle/ellipse с независимыми w/h | EllipseNode | A | A | Только полный эллипс | 1 | [10 · нативный сценарий MCP](10-spike-results.md) |
| Треугольник | triangle с фиксированными вершинами | Polygon 3 / Vector | B | B | Проверить геометрию вершин для заданных w/h | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Шестиугольник | hexagon, точки четвертей на грани | Polygon 6 / Vector | B | B | Совпадение формы проверяется по контуру | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Пятиугольник | pentagon | Polygon 5 / Vector | B | B | Проверить конструкцию bounds и положение вершин | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Восьмиугольник | octagon | Polygon 8 / Vector | B | B | Явная ориентация и контур | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Звезда | star 5 лучей, ratio 0.4 | StarNode | B | B | Custom ratio при импорте переходит в vector | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Ромб | diamond | VectorNode | B | B | Четыре нормализованные вершины; исходный режим в метке | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Параллелограмм | parallelogram | VectorNode | B | B | Явный path; фиксированный наклон при возврате только по совпадению | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Трапеция | trapezoid | VectorNode | B | B | Явный path из painter | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Шеврон | chevron | VectorNode | B | B | Шесть вершин; открыть редактирование контура | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Стрелка | arrow заполненная | VectorNode | B | B | Отличать от штрихового наконечника | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Крест | cross | VectorNode | B | B | Замкнутый path из вершин | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Сердце | heart Bézier | VectorNode | B | B | Сохранить ручки и видимый контур | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Облачко | speech два подконтура | VectorNode / Group | B | B | Проверить winding и прозрачность в перекрытии | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Полуэллипс | semicircle | Ellipse arc / Vector | B | B | Проверить угол, центр и алгоритм эллипса | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Контур пера | pathNodes, pathClosed | vectorPaths/vectorNetwork | B | B | Сохранить ручки и открытость; для сложной сети сохранить vector | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Вектор и пользовательский каталог | vectorD/Parts/ViewBox/Line/Id | VectorNode/group | B | B | Нормализовать viewBox и локальные матрицы; привязка к каталогу опциональна | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Кисть, перо и штриховые профили | inkTool/inkPoints/inkProfile | VectorNode/outline | B | D | Контур round; текстурные профили запечь по одному слою | 3 | [01 · исходная модель](01-current-model-audit.md) |
| Булевы операции | контур/части | BooleanOperationNode | F | D | Прочитать итоговую геометрию без изменения исходника | 3 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Единое скругление | corner | cornerRadius | A | A | Ограничить половиной меньшей стороны | 1 | [10 · локальный прототип](10-spike-results.md) |
| Раздельные углы и smoothing | только один corner | индивидуальные радиусы и smoothing | F | B | Контур с Bézier; потеря параметрических ручек | 3 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Дуги и кольца | некоторые примитивы/вектор | Ellipse.arcData | B | B | Неподдерживаемую дугу выразить вектором | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |

## Заливки

| Возможность | КАРТОЧНАЯ | Figma | К → F | F → К | Преобразование и пределы | P | Источник |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Цвет и alpha | hex, fillOpacity | SolidPaint, opacity | A | A | RGB и проценты; векторный цвет не смешивать с общей alpha слоя | 1 | [10 · локальный прототип](10-spike-results.md) |
| Линейный градиент | gradientStart/End/Stops + legacy angle | GRADIENT_LINEAR | B | B | Преобразовать вектор и нормализованную матрицу; тест не квадратный | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Радиальный градиент | центр A, радиус distance(A,B) | GRADIENT_RADIAL | B | B | Круг в px превращается в эллипс в нормализованных единицах | 2 | [10 · нативный сценарий MCP](10-spike-results.md) |
| Ромбический и угловой | аналог отсутствует | GRADIENT_DIAMOND/ANGULAR | F | D | Локальный растр paint или пропуск с предупреждением | 3 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Stops, порядок и прозрачность | pos 0..100, color, alpha | position 0..1, RGBA | B | B | Стабильная сортировка; проверить совпадающие позиции и premultiplied RGBA | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Цветовой профиль и интерполяция | CSS/Canvas hex | RGB Figma и настройки профиля файла | U | U | Сравнить sRGB / P3, градиент и полупрозрачную композицию | 2 | [12 · физическая проверка](12-manual-acceptance.md) |
| Несколько paints и strokes | одна заливка/обводка | массивы Paint | F | C | Дублировать геометрию на paint; связь редактирования теряется | 3 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Толщина и центр | strokeWidth, canvas center | strokeWeight, CENTER | A | A | Равномерная толщина и самостоятельная alpha | 1 | [10 · локальный прототип](10-spike-results.md) |
| Inside / outside | Canvas center | strokeAlign | F | B | Перестроить путь/контур; простой stroke совпадает только в центре | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Пунктир и точки | strokeStyle, длины от толщины | dashPattern, strokeCap | B | B | Обратно классифицировать только известные паттерны | 2 | [10 · нативный сценарий MCP](10-spike-results.md) |
| Концы, miter и join | butt/miter или round по контексту | strokeCap, strokeJoin, miterLimit | B | B | Сохранить простые значения; контур произвольного штриха | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Режимы смешивания | blendMode Canvas | BlendMode Figma | B | B | Whitelist равнозначных режимов; проверить порядок и группу | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |

## Ресурсы

| Возможность | КАРТОЧНАЯ | Figma | К → F | F → К | Преобразование и пределы | P | Источник |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Встроенное изображение | imageSrc data URL | ImagePaint и imageHash | B | B | Обрабатывать байты, separate asset; валидировать размеры | 1 | [10 · нативный сценарий MCP](10-spike-results.md) |
| Ресурс проекта | resource src копируется в imageSrc | ImagePaint | B | E | Ограничить выбранными слоями; исходный каталог по согласию | 2 | [01 · исходная модель](01-current-model-audit.md) |
| Растровый слой | rasterSrc | ImagePaint | B | B | Сохранить исходный доступный растр и редактируемую рамку | 1 | [10 · локальный прототип](10-spike-results.md) |
| Дедупликация и переиспользование | несколько одинаковых src | imageHash | B | B | SHA-256 байтов, одно изображение на пакет, лимит разворачивания | 1 | [10 · локальный прототип](10-spike-results.md) |
| WebP, PNG, JPEG, GIF | обычный импорт после WebP-компрессии | createImage PNG/JPEG/GIF | B | B | Нужен транскод WebP; оригинал и производную различать; анимацию оговорить | 1 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Fit/fill, zoom, crop offset | imageFit/cropX/Y/Zoom | FIT/FILL/CROP + imageTransform | B | B | Вывести нормализованное image-to-node отображение, протестировать zoom ниже cover | 2 | [10 · нативный сценарий MCP](10-spike-results.md) |
| Внутренний поворот изображения | cropRotation, центр изображения | imageTransform/rotation | B | B | Композиция вокруг центра в системе изображения | 2 | [10 · нативный сценарий MCP](10-spike-results.md) |
| Прозрачность и отражения | fillOpacity, flip слоя | paint opacity + transform | B | B | Разделить прозрачность слоя и ресурса | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Фильтры и цветокоррекция | эффекты/растр | image filters | D | D | Запечь производную с ссылкой на доступный исходник | 3 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Тайлинг | аналог отсутствует | TILE | F | C | Повтор внутри рамки; лимит узлов, иначе растр paint | 3 | [02 · Plugin API](02-figma-api-feasibility.md) |

## Эффекты

| Возможность | КАРТОЧНАЯ | Figma | К → F | F → К | Преобразование и пределы | P | Источник |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Внешняя тень | dropShadow | DROP_SHADOW | B | B | Калибровать radius, spread и alpha, помнить порядок эффектов | 2 | [10 · нативный сценарий MCP](10-spike-results.md) |
| Внутренняя тень | innerShadow | INNER_SHADOW | B | B | Проверять маску и premultiplied alpha | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Размытие слоя | layerBlur | LAYER_BLUR | B | B | Оценить границы и режимы progressive blur | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Размытие фона | backgroundBlur читает backdrop | BACKGROUND_BLUR | B | B | Только одинаковый порядок и контекст композиции | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Гауссово размытие | gaussianBlur | LAYER_BLUR / группа | B | B | Профиль blur и отступ тестировать; область — отдельный случай | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Пикселизация | pixelate blockSize | визуальная декорация | D | F | Запечь только слой или область при разрешении | 3 | [01 · исходная модель](01-current-model-audit.md) |
| Шум | noise, seed/density/amount | NOISE | C | C | Сохранить поля; различается генератор и форма шума | 3 | [02 · TypeScript 1.143.0](02-figma-api-feasibility.md) |
| Текстура | texture | TEXTURE | C | C | Оценить геометрию края и плотность; предлагать fallback | 3 | [02 · TypeScript 1.143.0](02-figma-api-feasibility.md) |
| Стекло | glass с backdrop | GLASS | C | C | Проверить размер, глубину, дисперсию и соседние слои | 3 | [02 · TypeScript 1.143.0](02-figma-api-feasibility.md) |
| Подсветка | textGlow | DROP_SHADOW или несколько | C | C | Ограничить spread и выбрать локальное приближение | 3 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Эхо | textEcho | слои текста/векторы | C | E | Производные от текста требуют пересборки после редактирования | 3 | [01 · исходная модель](01-current-model-audit.md) |
| Фон текста | textBackdrop | плашки по строкам | C | E | Сохранять TextNode, обновление плашек по явной команде | 3 | [01 · исходная модель](01-current-model-audit.md) |
| Совмещение | textCombine | несколько слоёв | C | E | Разделить нативный текст и декоративные копии | 3 | [01 · исходная модель](01-current-model-audit.md) |
| Искажение | textGlitch | вектор/растр | D | E | Растеризовать только эффект/слой по выбору | 3 | [01 · исходная модель](01-current-model-audit.md) |
| Свечение mobile | mobileGlow, mobileGlowColor | тень без смещения | C | B | Калибровать radius, сохранять legacy flag только по метаданным | 3 | [01 · исходная модель](01-current-model-audit.md) |
| Плашка mobile | mobileBackground + отступ/цвет | плашка и TextNode | C | E | Предупреждать при изменении длины текста | 3 | [01 · исходная модель](01-current-model-audit.md) |
| Контур mobile | strokeWidth | TextNode.strokes | B | B | Общий штрих текста; диапазоны отдельно | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Эффекты области и коррекция | isFxRegion, canvas mask | композиция нижних слоёв | D | F | Локальный компенсирующий растр/пропуск, без полной растеризации | 3 | [01 · исходная модель](01-current-model-audit.md) |
| Порядок/маска/opacity эффекта | effects, maskSrc, enabled | effects массив, mask sibling | C | C | Проверка порядка буферов; эффекты группы сохранить отдельно | 3 | [02 · Plugin API](02-figma-api-feasibility.md) |

## Маски

| Возможность | КАРТОЧНАЯ | Figma | К → F | F → К | Преобразование и пределы | P | Источник |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Пиксельная маска слоя | layerMaskSrc модели в координатах холста | ALPHA/LUMINANCE image mask | C | C | Перегнать серый в alpha; wrapper и точные трансформации | 2 | [10 · нативный сценарий MCP](10-spike-results.md) |
| Векторная маска | контур выделения в PNG | VECTOR mask | D | D | Сохранить фигуру отдельно или дискретизировать PNG | 3 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Инверсия | инвертированные пиксели | отрицание через геометрию/PNG | C | D | Инверсия в пределах целевого холста | 3 | [01 · исходная модель](01-current-model-audit.md) |
| Обтравка и маски изображения/текста | clipped/clipBaseId | группа с mask sibling | C | C | Изолировать siblings и сохранить видимую базу отдельно | 2 | [10 · локальный прототип](10-spike-results.md) |
| Маски групп и вложенные маски | маски листьев; group link | группы, vector/alpha mask | C | C | Перевести каждый контекст в local space; сплющивание только по выбору | 3 | [10 · нативный сценарий MCP](10-spike-results.md) |

## Текст

| Возможность | КАРТОЧНАЯ | Figma | К → F | F → К | Преобразование и пределы | P | Источник |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Источник и UTF-16 | text | characters | A | A | Без вставки переносов; сохранить пустые строки и ZWJ | 1 | [10 · нативный сценарий MCP](10-spike-results.md) |
| Семейство и начертание | fontFamily, weight/style | FontName и доступные faces | B | B | Точное совпадение или явная замена; отсутствующий font preflight | 1 | [10 · нативный сценарий MCP](10-spike-results.md) |
| Кегль | fontSize / runs unit px | fontSize | A | A | При fit взять effective style size, исходную базу хранить отдельно | 1 | [10 · локальный прототип](10-spike-results.md) |
| Оси вариативных шрифтов | семейство/вес/курсив | variationSettings | U | E | Непроверенные оси пакетировать отдельно; обратный статический face | 3 | [02 · TypeScript 1.143.0](02-figma-api-feasibility.md) |
| Смешанные размеры, шрифты, цвет и прозрачность | textRuns, fillOpacity | setRange*, getStyledTextSegments | B | B | Свернуть sparse overrides в эффективные сегменты | 1 | [10 · нативный сценарий MCP](10-spike-results.md) |
| Трекинг | letterSpacing px | PIXELS/PERCENT | B | B | Проценты переводить по effective fontSize | 1 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Межстрочный интервал | lineHeight множитель | PERCENT/PIXELS/AUTO | B | B | AUTO приблизить при reverse; сверить реальный line box | 1 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Выравнивание горизонтальное, vertical и justify | textAlign/verticalAlign | оба textAlign* | B | B | Сравнить оправку, строки и baseline | 1 | [10 · нативный сценарий MCP](10-spike-results.md) |
| Фиксированный блок и авторазмер | w/h, fixed | textAutoResize | B | B | Передавать вычисленные размеры; обратный авторазмер запечь | 1 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Автоподбор кегля | autoFontSize, textRunsBaseFontSize | фиксированный кегль/размер фрейма | B | E | Показать эффективный размер; метаданные условны | 2 | [10 · локальный прототип](10-spike-results.md) |
| Перенос, пробелы, shaping, bidi | layout Canvas, редакторская проекция | движок Figma | U | U | Проверять строки, глиф-метрики, grapheme и видимый overflow | 1 | [12 · физическая проверка](12-manual-acceptance.md) |
| Подчёркивание и зачёркивание | underline, strikethrough | TextDecoration | B | B | Совмещённые декорации выбрать явно/декорировать отдельно | 1 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Волнистое/точки/цвет/толщина/отступ | underlineDetails | setRangeTextDecoration* | B | B | Проверять единицы px/%, skip ink и форму волн | 2 | [10 · нативный сценарий MCP](10-spike-results.md) |
| Верхние/нижние индексы | baselineShift: super/sub | OpenType features или отдельный слой | C | C | Шрифтовые glyphs не гарантированы; проверять вертикальные метрики | 3 | [02 · TypeScript 1.143.0](02-figma-api-feasibility.md) |
| Пять режимов регистра | original/upper/lower/title/sentence | ORIGINAL/UPPER/LOWER/TITLE/SMALL_CAPS… | B | B | Согласовать локали; sentence/small caps требуют компромисса | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Базовые списки | paragraphRuns | setRangeListOptions | B | B | Тип абзаца и допустимые уровни отступа; текст без маркеров | 2 | [10 · нативный сценарий MCP](10-spike-results.md) |
| Пресеты, номера, Unicode и независимые paint/размер | listMarker/listCounterStyle/listStart/listMarker* | нет эквивалента параметров | E | F | Редактируемый текст; составные маркеры только по выбору | 3 | [01 · исходная модель](01-current-model-audit.md) |
| Висячие отступы и интервалы | listIndent/listGap/listItemSpacing | indentation/listSpacing | B | B | Дискретные уровни 0..5 против пикселей; предупреждать | 2 | [10 · нативный сценарий MCP](10-spike-results.md) |
| Автотипографика, дроби, время | typography, projection | OpenType subset / Unicode | E | E | Сохранить исходный текст и флаги, не применять декоративный текст поверх | 3 | [01 · исходная модель](01-current-model-audit.md) |
| Градиент и изображение в тексте | fillType gradient/image | TextNode fills / диапазоны | B | B | Сравнить размер поля paint; групповой проход Canvas отличается | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Обводка текста и диапазонов | stroke*, textRuns | TextNode strokes | C | B | Слой нативно, диапазоны требуют контура/декорации и меток | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Вертикальный режим | textMode vertical | композиция TextNodes | C | F | Спецрежим или один горизонтальный редактируемый fallback | 3 | [01 · исходная модель](01-current-model-audit.md) |
| Текст по кривой и дуге | textPathPoints, mobileArcRadius | TextPathNode | B | B | Сопоставить segment/position, glyph placement и размер | 3 | [10 · нативный сценарий MCP](10-spike-results.md) |
| Текст по границе фигуры | pathBoundary.sourceId/fallback | TextPathNode со снимком контура | C | E | Два объекта, связь K только provenance, fallback геометрия | 3 | [10 · нативный сценарий MCP](10-spike-results.md) |
| Текст внутри произвольной фигуры | нет отдельного режима заполнения области | текст в контейнере; прямоугольная рамка | F | F | Компоновать отдельный визуальный слой при согласии | 3 | [01 · исходная модель](01-current-model-audit.md) |
| Ссылки, paragraph spacing, cap height, truncation, OpenType | часть layout без этих моделей | hyperlink, leadingTrim, truncation, features | F | E | Предупреждать; допустимые метаданные и статическая геометрия | 3 | [02 · TypeScript 1.143.0](02-figma-api-feasibility.md) |

## Только Figma

| Возможность | КАРТОЧНАЯ | Figma | К → F | F → К | Преобразование и пределы | P | Источник |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Auto Layout и constraints | ручная геометрия | layoutMode, constraints | F | B | Импортировать вычисленные позиции, не менять источник | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Компоненты, variants, instances, sets | шаблоны и копии | Component/Set/Instance + properties | F | C | Читаемый инстанс материализовать как группу без detach | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Переменные и режимы | локальные палитры | boundVariables, collections/modes | F | B | Взять resolved values и предупреждать о потерянной привязке | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Стили и библиотеки | локальные поля | Paint, Text, Effect style IDs | F | B | Обратно взять текущие значения значимых полей | 2 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Prototype connections | нет | reactions, interactions | F | F | Пропуск, без исполнения ссылок | 3 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Layout grids и guides | rulers | layoutGrids, guides | E | E | В первой версии пропуск или метаданные, без влияния на PNG | 3 | [02 · Plugin API](02-figma-api-feasibility.md) |
| Секции, слайсы, embed, media, widget, таблицы | нет аналога редактора | Section/Slice/Embed/Media/Widget/Table | F | U | Секции могут работать как входной контейнер позднее; остальные явно пропускать | 3 | [02 · TypeScript 1.143.0](02-figma-api-feasibility.md) |
| PASS_THROUGH и изоляция | плоский Canvas стек | композит группы | F | U | Отдельная проверка потомков и фона, иначе локальный fallback | 3 | [12 · физическая проверка](12-manual-acceptance.md) |
