#!/usr/bin/env bash
set -euo pipefail

target=dist/figma-f4b-typography
nightly=dist/figma-nightly-acceptance
mkdir -p "$target/plugin" "$nightly/F2"
cp integrations/figma/dist/{manifest.template.json,main.js,ui.html} "$target/plugin/"
cp dist/figma-f3-basic-export/harness.html "$target/"
cp docs/figma-integration/19-figma-typography.md "$target/README.md"
cp docs/figma-integration/15-figma-development.md "$target/F2-installation.md"
git show --no-patch --format='%H %s' HEAD > "$target/HEAD.txt"

cp -R "$target/plugin" "$nightly/"
cp "$target/"{harness.html,F2-installation.md} "$nightly/"
cp -R integrations/figma/dist/fixtures/. "$nightly/F2/"
cp docs/figma-integration/20-nightly-acceptance.md "$nightly/README.md"
for pair in F3:figma-f3-basic-export F4a:figma-f4a-text F5a:figma-f5a-raster F4b:figma-f4b-typography; do
  stage="${pair%%:*}"
  source="dist/${pair#*:}"
  mkdir -p "$nightly/$stage"
  find "$source" -maxdepth 1 -type f ! -name harness.html ! -name F2-installation.md     -exec cp --target-directory="$nightly/$stage/" -- {} +
done
cp docs/figma-integration/16-kartochnaya-basic-export.md "$nightly/F3/README.md"
cat > "$nightly/commits.txt" <<COMMITS
main input 4f8463a787c03b4a8966d06c33d851c29f683c08
F2 e3833901ae04719ceb517ac3bc711a004996994c
F3 935c7800bbade1c5471e77458de8c47abf05f03c
integration b32da53d7aef22f28879e56b788a21a8d605524d
F4a db81cfd3f897836a9784aac31756c24d9492e4ac
F5a 8cd1110a1d2402bb72932330cbfad92fa7abedc6
F4b $(git rev-parse HEAD)
COMMITS
