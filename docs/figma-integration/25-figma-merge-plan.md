# Интеграция Figma · План слияния

Владелец подтвердил финальный Desktop QA F6.3 на `9c478812cea632ba44966c02f6551645769fdb6b` в объёме [отчёта о приёмке](23-figma-final-qa.md). На момент проверки `main` указывает на `4f8463a787c03b4a8966d06c33d851c29f683c08`, все перечисленные PR открыты как Draft. GitHub сообщает, что каждый PR сливается со своей текущей базой без конфликтов. Для `main` GitHub не показывает действующих правил обязательных проверок. В рамках приёмки нужны зелёные проверки редактора и Figma для подготовленного этапа.

| PR | Текущая base | Проверенный head | CI на исходном HEAD |
| --- | --- | --- | --- |
| [F2 #213](https://github.com/vadimkorsakov/kartochnaya/pull/213) | `main` · `4f8463a` | `codex/f2-figma-development` · `e3833901` | [Figma F2](https://github.com/vadimkorsakov/kartochnaya/actions/runs/47415180522), [Build HTML and PWA](https://github.com/vadimkorsakov/kartochnaya/actions/runs/47415180251) — success |
| [F3 #214](https://github.com/vadimkorsakov/kartochnaya/pull/214) | `main` · `4f8463a` | `codex/f3-figma-basic-export` · `935c7800` | [Figma F3](https://github.com/vadimkorsakov/kartochnaya/actions/runs/47416583473), [Build HTML and PWA](https://github.com/vadimkorsakov/kartochnaya/actions/runs/47416583194) — success |
| [F4a #218](https://github.com/vadimkorsakov/kartochnaya/pull/218) | `codex/figma-nightly-integration` · `b32da53` | `codex/f4a-figma-native-text` · `db81cfd3` | [Figma stacked development](https://github.com/vadimkorsakov/kartochnaya/actions/runs/47425390581) — success |
| [F5a #219](https://github.com/vadimkorsakov/kartochnaya/pull/219) | `codex/f4a-figma-native-text` · `db81cfd3` | `codex/f5a-figma-raster` · `8cd1110a` | [Figma stacked development](https://github.com/vadimkorsakov/kartochnaya/actions/runs/47425881511) — success |
| [F4b #220](https://github.com/vadimkorsakov/kartochnaya/pull/220) | `codex/f5a-figma-raster` · `8cd1110a` | `codex/f4b-figma-typography` · `977566f4` | [Figma stacked development](https://github.com/vadimkorsakov/kartochnaya/actions/runs/47427293214) — success |
| [F6 #223](https://github.com/vadimkorsakov/kartochnaya/pull/223) | `codex/f4b-figma-typography` · `977566f4` | `codex/f6-figma-stabilization` · Desktop `9c478812` | [Figma stacked development](https://github.com/vadimkorsakov/kartochnaya/actions/runs/47569205966) — success на SHA Desktop. Текущие head и CI фиксации QA указаны в [Checks #223](https://github.com/vadimkorsakov/kartochnaya/pull/223/checks). |
| [F6-prep #221](https://github.com/vadimkorsakov/kartochnaya/pull/221) | `codex/f4b-figma-typography` · `977566f4` | `codex/f6-prep-figma-import` · `696dd15d` | Отдельный Actions run для этого SHA отсутствует |

## Порядок после допуска

1. **#213.** Если refs и Checks совпадают с таблицей, владелец нажимает **Ready for review → Create a merge commit → Confirm merge**. Сообщает номер принятого PR. Родительская ветка пока нужна.
2. **#214.** После #213 агент сверяет новую `main`, дифф, mergeability и CI #214 относительно неё. Base уже `main`. После подтверждения агентом владелец выполняет те же действия в #214. Объединённое дерево #213 и #214 на проверенных refs совпадает с `b32da53^{tree}`.
3. **#218 → #219 → #220 → #223.** После каждого предыдущего слияния агент подготавливает только ближайший PR по инструкции ниже. Владелец переводит его в Ready и выполняет merge commit после подтверждения diff, mergeability и CI агентом. Перед #223 сверяют дерево кандидата с SHA Desktop и коммитом фиксации QA.
4. **#221.** Архитектурное ответвление от #220 остаётся открытым. Ветка #220 нужна и для его базы.

Репозиторий разрешает merge commit, squash и rebase. Отключено автоматическое удаление веток. Merge commit предпочтителен для этой цепочки, так как сохраняет предков. Держите родительские ветки до перенаправления дочерних PR. Даже при merge commit у `main` после #213 и #214 могут быть два merge-base с #218. Поэтому проверка диффа F4a обязательна.

Повторная симуляция merge commit на текущих refs дала дерево `877f8a4fe3df2b8fbbfe965d9828e9e29e21e019` после #214 и дерево `44fa2e70ed2dc7aa4d7bae61d2a2785a9201e5cb` после #223 на проверенном SHA Desktop. Диффы #218–#223 совпали с диффами этапов к их исходным базам. Для HEAD с фиксацией QA допустимы только отдельно сверенные изменения документации и адресных тестов. При движении `main` симуляцию повторяют от нового tip.

Предыдущая симуляция squash со сверенным обновлением дочерних веток дала то же итоговое дерево. Простой merge squash-базы в исходный #218 дал семь конфликтов add/add в коде плагина и fixtures. Для squash подготовьте эталон только из коммитов #218 поверх новой `main`. Обе симуляции использовали временные объекты Git без перемещения веток.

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
- Сначала запустите `Figma stacked development` на подготовленном head с текущей stacked base. Этот workflow проверяет head напрямую. Сохраните ссылку на прогон и сверьте, что при retarget дерево head совпадает с деревом будущего merge. `figma-stacked.yml` не включает `main` в фильтр base. Если итоговое дерево после retarget отличается, актуальный прогон stacked нужен на новом дереве или надо выполнить команды того же job на подтверждённом дереве до допуска.
- После retarget проверьте `Build HTML and PWA`, применимые по путям `Figma F2 development artifact` и `Figma F3 basic export artifact`, а также mergeability и Files changed. Простое изменение base может не создать новые runs. Если свежий прогон отсутствует, вызовите `synchronize` fast-forward обновлением подготовленного head, например пустым коммитом, и сверьте тождество деревьев со stacked-прогоном. Зафиксируйте SHA head, SHA актуальной `main`, ожидаемое итоговое дерево и ссылки CI перед передачей владельцу.

Агент может подготовить сравнения, линейные обновления и проверки после допуска. Подтверждение Desktop и действия merge остаются за владельцем.
