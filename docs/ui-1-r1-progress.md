# UI-1-R1 — progress

## A — reference and cascade review

Base: UI-1 dd477c16166fc6c80bcbcc49152dd2037ddc867d, PR #265.
DESIGN-4A cccb9c80250c6eb6234c18249a57664251df86e2: reviewed README, principles and editor/dark/compact/menu/otherMode/sideOrFloat images. Browser file navigation was blocked; HTTP loopback server started but in-app browser timed out. Use published gallery plus local browser tests.

The legacy stylesheet contains repeated palettes and unconditional dark overrides, including important declarations. Replace their UI colors with semantic roles in place, preserving document and picker colors. Keep UI-1 fonts, licenses, preferences and reproducible embedding.

Next: B global themes and real computed-style checks; C desktop rail, permanent three-column canvases, layers; D inspector/typography and existing fill picker panel/float modes; E visual matrix, regressions, publication.

No product acceptance claimed. Mobile layout redesign and project library redesign remain UI-3/UI-4.

## B — first verified theme pass
Legacy UI literals now use semantic roles; document/picker graphics excluded. Replaced dock PNG icons with local Rounded glyphs; rulers and selection handles follow UI appearance. Export labels have explicit spans; all four previously failing viewports pass. Applied-style tests cover home primary button, toolbar, desktop panels and selected tool in eight theme/accent combinations at 1280 and 390. Inspected light desktop/mobile and dark desktop screenshots and fixed white icons, purple selected rows and dark rulers. Existing document/PNG invariance and settings tests pass. Further menu/mobile rich-text and full matrix review remains in E.

## C+D — contrast, topbar, rail geometry and test contracts (checkpoint `afc4427`)
Resumed from Codex WIP checkpoint `cde67d7` (pushed to PR #265 before edits).
- Fixed `tests/source-extraction.test.mjs` fixture insertion point so legacy 19-PNG compiler checks stay strict and run before `<script>` (`test:source`: 17/17 PASS).
- Fixed accent background vs ink contrast bugs in `src/styles/legacy-02.css` (`--d4-accent-fg` for active typography/decoration/case/auto-font/typography-trigger buttons; `--d4-warning` and `--d4-ink-2` for save/emergency indicators) and `src/styles/legacy-01.css` (`.font-drop-plus` color, remaining hardcoded `#9f87f8` / `#b898ff` → `var(--d4-accent)`).
- Restored desktop hover/focus visibility policy for `#layers .layer-sort > .layer-actions` with fixed column sizing so `tests/layer-mask-menu-ui.spec.js` passes without jumping columns.
- Connected `--d4-*` semantic tokens (with fallbacks) in `src/editor/mobile-rich-text/view.css` without altering `#source` document editor colors.
- Desktop topbar: placed `#documentTabsPlus` right beside the last tab (`flex: 0 1 auto`) and hid `#desktopHistorySlot`, `#desktopSaveSlot`, `#desktopExportTrigger` on the Home screen via `.is-home-view`.
- Synchronized `[data-ui-font-search]` / `[data-ui-font-filter]` with `.font-family-menu` controls in `v41RefreshDesktopFonts`, and always cleared inline `max-height` on `closeFillPopover`.
- Updated 5 Playwright specs (`fit-canvas-between-toolbars`, `stage-unbounded-pan`, `rich-text-rendering`, `editor-stage-scrollbars`, `effects-popover`) for the vertical `#desktopToolRail` and `DESIGN-4A` float fill picker contracts.
- Verified: `build` + `build:verify` PASS, `test:source` 17/17, `test:unit` 828/828, targeted Chromium 194/198 PASS (100% of desktop tests passed; 4 failures were inside `tests/mobile-rich-text-app.spec.js`: 3 Windows CRLF clipboard mismatches + 1 Android 360 flaky touch scroll).

## E — visual polish, matrix, standalone smoke and documentation
- Updated `tests/module-bundle.smoke.spec.js` to verify the 19 embedded `span.ds-symbol[role="img"]` Material Symbols Rounded glyphs (`Kartochnaya Symbols` loaded, zero external PNG/script requests). `test:bundle-smoke`: 6/6 PASS.
- Fixed 3 visual polish defects found in screenshot review:
  - `#seriesSidebarList .series-slide-num` and `.series-actions`: legible light-on-dark inactive badges and `--d4-accent` / `--d4-accent-fg` active badges, plus replaced `#9b7cff` with `var(--d4-accent)` on `.canvas-host`.
  - `#fillPopover .cp-channels` / `.cp-opacity`: comfortable spacing for `100%` in both 308 px panel mode and 322 px float mode.
  - `.desktop-font-metrics`: 2-column grid with full-width `Интерлиньяж` row so numeric input, unit selector and reset button are never clipped.
- Expanded `tests/ui-1-r1.spec.js` to cover Home screen (`1280×720` light/dark), desktop text inspector with active `U` button contrast, compact layers, 3-column canvas series, and `1024×768` / `1920×1080` light/dark viewports. Inspected refreshed screenshots in `docs/assets/ui-1-r1/` (see [gallery README](assets/ui-1-r1/README.md)).
- Final local checks: `build` + `build:verify` PASS, `test:source` 17/17 PASS, `test:unit` 828/828 PASS, `test:bundle-smoke` 6/6 PASS, Chromium UI suite (`compact-left-panel`, `design-system`, `navigation-export`, `ui-1-r1-fill`, `ui-1-r1`) 20/20 PASS, Firefox (`text-decorations.spec.js` via `playwright.selection.config.js`) 14/15 PASS (1 Windows dblclick `[0,7]` vs `[0,6]`).
- Known environment limits: Windows word dblclick (`selected-text-interaction.spec.js`, `text-decorations.spec.js`), Windows clipboard CRLF (`mobile-rich-text-app.spec.js`), physical Android and real IME require Linux CI / real device checks. Mobile layout redesign and project library redesign remain UI-3/UI-4.
