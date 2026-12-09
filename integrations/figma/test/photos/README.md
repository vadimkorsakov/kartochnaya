# Фотографии для QA-15

- [Портрет Айлин Коллинз, NASA](https://scikit-image.org/docs/stable/api/skimage.data.html#skimage.data.astronaut). Публичное достояние. Обрезка и варианты JPEG и WebP, полупрозрачная кромка в RGBA PNG и WebP.
- [Запуск Falcon 9, SpaceX](https://scikit-image.org/docs/stable/api/skimage.data.html#skimage.data.rocket). CC0 по сведениям scikit-image. Варианты JPEG, PNG, GIF и WebP.
- JPEG с несколькими последовательными сканами получен в libjpeg-turbo 2.1.5 через `cjpeg -quality 83 -scans scans.txt`. Содержимое `scans.txt` — `0; 1; 2;`. Прогрессивный и baseline с DRI сформированы Pillow 13 с `restart_marker_blocks=7`.
- Профили sRGB сгенерированы через Little CMS. Ориентация 6 задана вместе с поворотом исходных пикселей. Indexed PNG записан с Adam7, RGBA PNG содержит iCCP, zTXt и iTXt.
