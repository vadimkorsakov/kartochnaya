#!/usr/bin/env bash
set -euo pipefail

target=dist/figma-f5a-raster
mkdir -p "$target/plugin"
cp integrations/figma/dist/{manifest.template.json,main.js,ui.html} "$target/plugin/"
cp dist/figma-f3-basic-export/harness.html "$target/"
cp docs/figma-integration/18-figma-raster.md "$target/README.md"
cp docs/figma-integration/15-figma-development.md "$target/F2-installation.md"
cp docs/figma-integration/17-figma-native-text.md "$target/F4a-acceptance.md"
git show --no-patch --format='%H %s' HEAD > "$target/HEAD.txt"
