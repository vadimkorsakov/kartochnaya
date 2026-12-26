#!/usr/bin/env bash
# Из корня репозитория после сборки и сверки dist.
set -eu
R=research/redesign/design-1b
status=0
export TMPDIR="$PWD/$R/.run"
if [ "${ONLY_DRIVE:-}" != 1 ]; then
node_modules/.bin/playwright test -c "$R/checks.cjs" 'tests/(mobile-interactions|mobile-document-tabs|mobile-quick-bubble|mobile-quick-actions-gesture|mobile-panel-lifecycle|mobile-text-routing|template-series|layer-grouping|layer-mask-menu-ui|selected-text-formatting|document-save|restore-lifecycle|home-projects-redesign|crop-overlay-controls|backup-ui|mask-rendering|inspector-live-transform|navigation-export|zoom-controls|inline-text|paragraph-lists|effects-popover|active-canvas-fit|text-autofit|gradients|palette-management|template-card-opening|mobile-rich-text-app|numeric-input-enter|mobile-inline-text|mobile-drawer-alignment|editor-keyboard-zoom|layer-blur-cache|native-document.smoke)\.spec\.js' >"$R/.run/local.log" 2>&1 || status=1
tail -6 "$R/.run/local.log"
fi
if [ "${LOCAL_ONLY:-}" = 1 ]; then exit "$status"; fi
C61_CAPTURE="$PWD/$R/.run/history" MOCK_DRIVE=1 node_modules/.bin/playwright test -c "$R/checks.cjs" -g 'C5:|C6|C7|C51' 'tests/cloud-(revision-history|sync-c5|c7c-figma-batch|c621-ux)\.spec\.js' >"$R/.run/cloud.log" 2>&1 || status=1
tail -6 "$R/.run/cloud.log"
bash "$R/pwa-check.sh" || status=1
exit "$status"
