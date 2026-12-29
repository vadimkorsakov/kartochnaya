# UI-2.1 — desktop inspector

Base main: `612da4a5e824823fd71aadf5d856f7da2ff749ff`. Reference: DESIGN-4A #263 `cccb9c80250c6eb6234c18249a57664251df86e2`.
Mode: Operate. Scope: desktop inspector shell, object geometry and compact component finish. Preserve UI-1 tokens and all existing document, text, fill, effects and mobile contracts.

## A — shell

- Opened actual baseline distribution and autonomous DESIGN-4A in local Chromium; inspected editor, background and shape screenshots and source panels/position/documentFields/styles.
- Contextual object header retains editable name, real text editor and existing selection menu. Type and locked selection are identified; direct unlock respects inherited group locks. Existing mask editor has an inspector entry.
- Canvas section combines dimensions, background and series navigation; view uses existing ruler/fit actions. Document name, template release and exports remain available.
- Existing type-specific sections and property handlers retained. Appearance moved after type-specific properties. Desktop only CSS uses UI-1 tokens; actions wrap without clipping.
- Windows Chromium targeted shell/sections/live transform/locks: 18/18 PASS. Build PASS. A screenshots reviewed; geometry composition and further compact polish follow in B/C.

Owner acceptance UI-1 and UI-1-R2.1 recorded in context journal comment 8176256432. UI-2.1 acceptance is pending owner review.

## B — geometry

- Geometry now follows DESIGN-4A: X/Y, W/H, rotation/layer opacity, six existing alignment actions. Rounded geometry glyphs use the bundled UI-1 font. Corner radius moves into Figure. Appearance/blend, typography, fill, stroke and effects keep existing handlers.
- Single-layer fields retain data-key API, native steps/limits, Alt scrub and existing Escape/history paths. Transform disclosure exposes existing reflection semantics plus keyboard-equivalent 1 px / Shift 10 px nudges.
- Group and multi-selection bounds update during canvas movement. Numeric X/Y translate all selected layers. W/H resize proportionally around the selection bound; this intentional constraint preserves rotated frames without introducing skew. Mixed rotation/opacity show “Разные”. Layer opacity remains distinct from fill alpha.
- Multi-value numeric previews and scrubs use render-only projections until final change; Escape/blur cancellation cannot leak to export/IndexedDB. Final change is one history commit. Inherited locks and locked descendants prevent edits. Group name editing uses the existing group record.
- Browser checks cover numeric edits, scrub/release/Escape, mixed values, live drag, group proportions, inherited locks, Undo/Redo, IndexedDB, reopen and PNG. Existing numeric/section/live-transform checks retained; tests using removed generic panel heading now click the contextual heading with the same blur/dismiss intent.
