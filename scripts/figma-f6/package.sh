#!/usr/bin/env bash
set -euo pipefail

target=dist/figma-qa-stabilization
rm -rf -- "$target"
mkdir -p "$target/"{plugin,F2,F3,F4a,F4b,F5a,Perf,diagnostics,licenses}
cp integrations/figma/dist/{manifest.template.json,main.js,ui.html} "$target/plugin/"
cp docs/figma-integration/21-figma-stabilization.md "$target/F6-stabilization.md"
cp docs/figma-integration/23-figma-final-qa.md "$target/README.md"
cp docs/figma-integration/24-figma-production-sha256.md "$target/F6.3-SHA256.md"
cp docs/figma-integration/25-figma-merge-plan.md "$target/F6-merge-plan.md"
cp integrations/figma/node_modules/fast-sha256/LICENSE "$target/licenses/fast-sha256-1.3.0.txt"
cp docs/figma-integration/22-figma-sha256.md "$target/F6.2-SHA256.md"
cp docs/figma-integration/15-figma-development.md "$target/F2-installation.md"
for doc in F6-stabilization.md F6.2-SHA256.md F6.3-SHA256.md F6-merge-plan.md; do
  sed -i -e 's/](22-figma-sha256.md)/](F6.2-SHA256.md)/g' -e 's/](23-figma-final-qa.md)/](README.md)/g' "$target/$doc"
done
cp dist/figma-f3-basic-export/harness.html "$target/harness.html"
cp integrations/figma/dist/fixtures/{minimal,desktop,missing-font,invalid-crc}.kartofx "$target/F2/"
cp integrations/figma/dist/fixtures/{assets-8mib,assets-18mib}.{kartofx,manifest.json} "$target/Perf/"
cp dist/figma-f3-basic-export/{basic,geometry}.{kartofx,png,json} "$target/F3/"
cp dist/figma-f4a-text/{mixed,missing}.{kartofx,png,json} "$target/F4a/"
cp dist/figma-f4a-text/mixed.canvas-*.json "$target/diagnostics/"
cp dist/figma-f4b-typography/native.{kartofx,png,json} dist/figma-f4b-typography/limitations.json "$target/F4b/"
cp dist/figma-f5a-raster/combined.{kartofx,png,json} dist/figma-f5a-raster/unsupported-animation.json "$target/F5a/"
cp dist/figma-f6-targeted/variable-font.{kartofx,png,json,expected.json} "$target/F2/"
cp dist/figma-f6-targeted/{text-position,clipping}.{kartofx,png,json,expected.json} "$target/F4a/"
cp dist/figma-f6-targeted/{empty-paragraph,list-boundaries,marker-style}.{kartofx,png,json,expected.json} "$target/F4b/"
cp scripts/figma-f6/observations/figma-api-* "$target/diagnostics/"
cp integrations/figma/dist/browser-measurements.json "$target/diagnostics/transport-samples.json"
cp integrations/figma/dist/sha-benchmark-chromium.txt "$target/diagnostics/"
node scripts/figma-f6/benchmark-report.mjs "$target/diagnostics/transport-samples.json" > "$target/diagnostics/transport.md"
cat > "$target/commits.txt" <<COMMITS
main 4f8463a787c03b4a8966d06c33d851c29f683c08
F2 e3833901ae04719ceb517ac3bc711a004996994c
F3 935c7800bbade1c5471e77458de8c47abf05f03c
integration b32da53d7aef22f28879e56b788a21a8d605524d
F4a db81cfd3f897836a9784aac31756c24d9492e4ac
F5a 8cd1110a1d2402bb72932330cbfad92fa7abedc6
F4b 977566f46eae2b7df0a07ea095584f7e24001725
F6 $(git rev-parse HEAD)
COMMITS
(
  cd "$target"
  find . -type f ! -name SHA256SUMS -print0 | LC_ALL=C sort -z | xargs -0 sha256sum > SHA256SUMS
  sha256sum --quiet -c SHA256SUMS
  rm -f ../figma-qa-stabilization.zip ../figma-development-plugin.zip
  zip -q -r ../figma-qa-stabilization.zip .
  zip -q -r ../figma-development-plugin.zip plugin licenses README.md F2-installation.md F6-stabilization.md F6.2-SHA256.md F6.3-SHA256.md F6-merge-plan.md commits.txt
)
(
  cd dist
  sha256sum figma-qa-stabilization.zip figma-development-plugin.zip > figma-qa-SHA256SUMS.txt
)
