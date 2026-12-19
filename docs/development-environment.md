# Среда разработки КАРТОЧНОЙ

## Инструменты

В корне checkout проверь `git --version`, `node -v`, `npm.cmd -v` и `gh --version`.
Нужен Git с поддержкой worktree и switch. GitHub CLI нужен для команд `gh` с доступом
к репозиторию, сборка работает без него. Для PR и Actions также подходит подключённый GitHub.

Минимум Node.js задаёт `engines.node` в [package.json](../package.json). Для совпадения
с [CI](../.github/workflows/build.yml) установи версию из [.node-version](../.node-version)
со штатным npm. Отдельная версия npm не закреплена. Зависимости и версию Playwright
определяет [package-lock.json](../package-lock.json). После установки проверь
`npx.cmd --no-install playwright --version`. В Linux используй `npm` и `npx` без `.cmd`.

## Windows и второй ПК

Клонируй репозиторий в удобный каталог. Буква диска и расположение worktree произвольны.
Не копируй `node_modules` и служебные файлы Git с первого ПК. Проверь доступ к origin
через `git ls-remote origin refs/heads/main`. Авторизация Git и `gh` проверяется отдельно.

До запуска среды выбери доступный для записи каталог браузеров вне worktree.
Пример для текущего процесса PowerShell и его будущих дочерних процессов

```powershell
$env:PLAYWRIGHT_BROWSERS_PATH = Join-Path $HOME '.cache\ms-playwright'
```

Передай одинаковое значение процессам установки и тестирования, включая Codex Desktop.
Переменная в отдельном терминале не меняет среду уже открытого приложения.
Без неё Setup Script выбирает `.cache\ms-playwright` от корня worktree только внутри
своего процесса. Тогда для последующих команд в корне задай
`$env:PLAYWRIGHT_BROWSERS_PATH = Join-Path $PWD '.cache\ms-playwright'`.
См. [управление браузерами Playwright](https://playwright.dev/docs/browsers).

### Codex Desktop

Открой корень проекта, проверь [локальную среду](https://developers.openai.com/codex/app/local-environments/)
`kartochnaya` и выбери её при создании worktree от актуальной базы.
[environment.toml](../.codex/environments/environment.toml) содержит команды интерфейса
и `setup.win32`. Управляй им через интерфейс Codex, перед публикацией проверяй diff
на секреты и локальные пути. Setup проверяет Node.js, выполняет `npm ci`, готовит
Chromium, пытается установить Firefox и запускает сборку. Ошибка установки Firefox
даёт предупреждение. Проверь его отдельно, если задача зависит от Firefox.

До повторной установки или сборки проверь журнал подготовки, `.cache/npm/_logs/`,
`node_modules`, `dist`, `git status -sb` и `git rev-parse HEAD`. При detached HEAD
создай ветку для новой задачи до правок. При передаче используй уже существующую ветку.

### Antigravity Local и ручная подготовка

В новом неподготовленном checkout выполни команды по порядку. В Windows PowerShell 5.1
и PowerShell 7 используй `npm.cmd` и `npx.cmd` для явного запуска командных файлов.
После каждой команды проверяй `$LASTEXITCODE` и остановись при ошибке. Оператор `&&`
не поддерживается в 5.1. `npm ci` заменяет установленное дерево зависимостей.

```powershell
npm.cmd ci --no-audit --no-fund
npx.cmd --no-install playwright install chromium
npx.cmd --no-install playwright install firefox
npm.cmd run build
```

### Codex Cloud (Linux)

Windows-скрипт здесь не применяется. Проверь подготовку контейнера и доступные браузеры.
Для чистого окружения используй `npm ci`, при необходимости `npx --no-install playwright install chromium`
и `npm run build`. Для тестов Firefox подготовь его отдельно. Если задан подходящий
`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`, используй его с основной конфигурацией.
При ошибке `proxy:8080` проверь разрешённый сетевой доступ Cloud. Не меняй прокси,
TLS и политики безопасности. Не восстанавливай репозиторий по файлам через API.

## Проверка и диагностика

После автоматической или ручной подготовки проверь сборку и свободный порт 4173,
затем запусти smoke из корня

```powershell
npm.cmd run build:verify
npx.cmd --no-install playwright test tests/smoke.spec.js --project=chromium
```

- [Основной сервер](../playwright.config.js) занимает 4173, [Netlify](../playwright.netlify.config.js)
  использует 4174. Оба запрещают повторное использование сервера. Проверь
  `Get-NetTCPConnection -State Listen | Where-Object LocalPort -in 4173,4174`
  или `ss -ltn` в Linux. Сопоставь OwningProcess с PID, командой и журналом запуска.
  При занятом порте дождись освобождения. Завершай только подтверждённый собственный сервер.
- В отдельных запусках в песочнице Windows наблюдались аварийный выход Firefox
  и зависание при остановке сервера после тестов. Проверь путь и версию браузера,
  журнал запуска, итоговый код Playwright и освобождение порта. При необходимости
  сравни с разрешённым запуском в другой среде. Не изменяй защиту системы.
  Локальная диагностика Windows не заменяет сравнение PNG в Linux CI.
- При HTTP 401 проверь `gh auth status --hostname github.com` и доступ нужного аккаунта.
  [Переменные gh](https://cli.github.com/manual/gh_help_environment) могут иметь приоритет
  над сохранённой авторизацией. Проверяй только наличие через `Test-Path Env:GH_TOKEN`
  и `Test-Path Env:GITHUB_TOKEN`. Не выводи значения и не меняй авторизацию автоматически.
- Если заблокирован `setup_wrapper.ps1`, запиши текст ошибки без личных путей,
  проверь `$PSVersionTable.PSVersion`, `Get-ExecutionPolicy` и
  [Get-ExecutionPolicy -List](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.security/get-executionpolicy)
  в соответствующей оболочке. Уточни ограничения у администратора. Если разрешено,
  подготовь зависимости вручную и отметь, что автоматический запуск не проверен.

## Передача работы

Следуй [правилам проекта](../AGENTS.md). В одном worktree дождись остановки предыдущего
агента, сравни `git status -sb`, `git diff` и `git diff --cached` с отчётом.
На другом ПК или в Cloud получи опубликованную ветку через `git fetch origin`,
сверь SHA с отчётом и продолжи тот же PR. Неопубликованные правки через GitHub
не передаются. При расхождении сначала выясни, кто и что успел изменить.
