#!/usr/bin/env bash
# beforeAll в netlify.spec.js создаёт work/ относительно каталога тестов.
# Запускаем неизменённую копию только внутри изолированной папки.
set -eu
R=research/redesign/design-1b
run="$PWD/$R/.run"
folder="$run/pwa-check"
mkdir -p "$folder/tests" "$folder/work/netlify-site"
cp tests/{helpers,netlify.spec}.js "$folder/tests/"
cp -R "$run/netlify/." "$folder/work/netlify-site/"
TMPDIR="$run" MOCK_DRIVE=1 PWA_COPY=1 node_modules/.bin/playwright test -c "$R/checks.cjs" -g 'offline reload, editing|manifest, installability' --workers=1
