# Интеграция Figma · План слияния

Перед началом владелец завершает финальные проверки Desktop из [чек-листа F6.3](23-figma-final-qa.md) и подтверждает SHA проверенного комплекта. На момент проверки `main` указывает на `4f8463a787c03b4a8966d06c33d851c29f683c08`, все перечисленные PR открыты как Draft. GitHub сообщает, что каждый PR сливается со своей текущей базой без конфликтов. Состояние после смены базы проверяется заново.

| PR | Текущая base | Проверенный head | CI на исходном HEAD |
| --- | --- | --- | --- |
| [F2 #213](https://github.com/vadimkorsakov/kartochnaya/pull/213) | `main` · `4f8463a` | `codex/f2-figma-development` · `e3833901` | Figma F2 и Build HTML and PWA — success |
| [F3 #214](https://github.com/vadimkorsakov/kartochnaya/pull/214) | `main` · `4f8463a` | `codex/f3-figma-basic-export` · `935c7800` | Figma F3 и Build HTML and PWA — success |
| [F4a #218](https://github.com/vadimkorsakov/kartochnaya/pull/218) | `codex/figma-nightly-integration` · `b32da53` | `codex/f4a-figma-native-text` · `db81cfd3` | Figma stacked development — success |
| [F5a #219](https://github.com/vadimkorsakov/kartochnaya/pull/219) | `codex/f4a-figma-native-text` · `db81cfd3` | `codex/f5a-figma-raster` · `8cd1110a` | Figma stacked development — success |
| [F4b #220](https://github.com/vadimkorsakov/kartochnaya/pull/220) | `codex/f5a-figma-raster` · `8cd1110a` | `codex/f4b-figma-typography` · `977566f4` | Figma stacked development — success |
| [F6 #223](https://github.com/vadimkorsakov/kartochnaya/pull/223) | `codex/f4b-figma-typography` · `977566f4` | `codex/f6-figma-stabilization` | F6.2 `a90da92e` — success. Статус F6.3 на вкладке Checks. |
| [F6-prep #221](https://github.com/vadimkorsakov/kartochnaya/pull/221) | `codex/f4b-figma-typography` · `977566f4` | `codex/f6-prep-figma-import` · `696dd15d` | Отдельный Actions run для этого SHA отсутствует |

## Порядок после допуска

1. **#213 → #214**. Владелец последовательно переводит PR в ready и сливает в `main` после проверки Checks. Оба PR исходно направлены на `main`. После #213 обновите оценку конфликтов и diff #214. Дерево их проверенного объединения совпадает с `b32da53^{tree}`. Сравните с новой `main` с учётом любых других принятых изменений.
2. **#218 → #219 → #220 → #223**. По одному PR после принятия непосредственной зависимости переведите base на `main`. Сначала подготовьте сравнение в локальной ветке по инструкции ниже. Проверьте Files changed, mergeability, проверки редактора и Figma именно для нового сочетания base/head. Владелец сливает каждый PR только после этих проверок.
3. **#221** остаётся документационным ответвлением от #220. Сохраните его head для отдельного решения после интеграции.

Репозиторий разрешает merge commit, squash и rebase. Отключено автоматическое удаление веток. Merge commit предпочтителен для этой цепочки, так как сохраняет предков. Держите родительские ветки до перенаправления дочерних PR. Даже при merge commit у `main` после #213 и #214 могут быть два merge-base с #218. Поэтому проверка диффа F4a обязательна.

Локальная симуляция на проверенных refs дала одинаковое итоговое дерево для merge commit и для squash со сверенным обновлением дочерних веток. Простой merge squash-базы в исходный #218 дал семь конфликтов add/add в коде плагина и fixtures. На ветке squash сразу подготавливайте эталон только из коммитов #218 поверх новой `main`. Симуляция использовала временные объекты Git без перемещения веток.

### Перенаправление дочернего PR

- Зафиксируйте прежние base/head из таблицы и получите актуальную `main`. Сохраните ожидаемую дельту этапа `git diff <старый-base> <старый-head>`. Сравните с `git diff origin/main...<head>` и проверьте число merge-base.
- Если дифф повторяет родителей, особенно после squash/rebase, независимо подготовьте временный эталон от `origin/main`. Перенесите через cherry-pick только коммиты диапазона `<старый-base>..<старый-head>` в исходном порядке и сверьте дифф. Для обновления существующего head влейте в него обычным merge commit ту же `origin/main` и сравните результат с эталоном. При воспроизведённых add/add конфликтах используйте дерево проверенного эталона и обоих родителей в локальном кандидате:

  ```sh
  tree=$(git rev-parse "$reference^{tree}")
  candidate=$(git commit-tree "$tree" -p "$old_head" -p "$main_tip" -m 'Reconcile stacked Figma branch with main')
  git merge-base --is-ancestor "$old_head" "$candidate"
  git diff --check "$main_tip" "$candidate"
  git diff --exit-code "$reference" "$candidate"
  ```

  Здесь `reference` — результат переноса только коммитов данного этапа, `old_head` — текущий head PR, `main_tip` — проверенная `origin/main`. Сверьте трёхточечный diff с `main`, протестируйте кандидат и опубликуйте fast-forward в прежнюю ветку PR. Затем убедитесь в актуальности `main` и смените base. Если эталонный перенос неоднозначен либо публикация запрещена, остановите слияние этапа до разбора и сохраните обе ссылки.
- `figma-stacked.yml` на родительских головах фильтрует целевые ветки. После retarget на `main` заново проверьте список Checks. Если stacked job отсутствует, выполните команды этого job на проверенном объединённом дереве или подготовьте запуск того же CI на `main` для retarget PR до merge. Успешный прогон со старой базой сам по себе не подтверждает новый дифф.

Агент может подготовить сравнения, линейные обновления и проверки после допуска. Подтверждение Desktop и действия merge остаются за владельцем.
