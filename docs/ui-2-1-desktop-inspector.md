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

## C — visual gate and finish

- Exact measured DESIGN-4A field geometry: inspector 308 px, two fields 133.5 × 32 px, 8 px gap, 16 px inset. Product fields use those dimensions at 1024, 1280 and 1920. Vertical comparison is relative to the inspector top: the accepted UI-1 tab bar is 2 px shorter than the research prototype.
- Transform disclosure is in the geometry header; all reflection/nudge controls are functional. Hover uses opacity/color changes without redistributing geometry. Long Russian layer names wrap in the real editable header. Radius and Save in Shapes share the Figure section.
- Inspected real baseline and final distributions plus DESIGN-4A at matched sizes. The before/after synthetic document is identical; reference content is the approved poster demo. No separate product mock page was used.
- Matrix: 3 sizes × 3 theme modes × 4 accents × 7 selection states = 252 checks. System mode also follows a live light→dark OS preference change. Raster, editable vector, mask, long name, hover and keyboard focus are additional checks.
- Measurements include button bounds, glyph range bounds and actual screenshot ink bounds. Alignment icon container centers differ by <0.6 px; glyph ink centers differ by ≤0.5 px. All paired controls have equal heights and no horizontal overflow in tested states.
- Impeccable detector: no findings. Its alignment browser opened Home and measured 0 editor elements; that inconclusive result is not used as evidence. Active editor geometry comes from Playwright and visual review.

## Deliberate differences / next stages

- Typography (quick and advanced), fill picker, stroke and effects retain their production internals. Their expanded sections can be taller than prototype placeholders. Replacing those internals belongs to subsequent tasks.
- Existing document name, template release, native/exchange/PNG/ZIP exports, image crop modes, masks, layer visibility and locking remain accessible. These functional controls are additional to the abbreviated prototype.
- View exposes the current ruler and fit-canvas operations. No new focus/free-canvas mode or floating-window system was introduced.
- Group/multiple W/H edits preserve aspect ratio and relative positions, including rotated objects; the linked-size meaning is stated in labels and the transform disclosure. Selection X/Y translate the whole selection. Mixed angle/opacity are explicit.
- Left panels, canvas chrome, context menu implementation, new/export dialogs, Home and mobile visual design remain outside UI-2.1. Physical Android / real IME and canonical Linux PNG comparison require the existing device/CI workflows.

## Validation

Windows / local Chromium. Source 17/17; unit 828/828; C8.2-LIVE-1 vector/image tests 10/10. Build and build:verify PASS; 19 historical release files and 17 PWA assets unchanged. Full browser regression and final geometry/matrix rerun are recorded in the PR and handoff. No PNG baselines were updated, no tests disabled. Owner acceptance remains pending; merge/deploy are owner actions.

Final targeted browser regression: **264/265 PASS**. The unchanged Nimbus Sans 32 native-metrics check fails with delta **10.671875 px** against ≤0.5 px; reproduced identically on clean main `612da4a`. This is a local environment/baseline limitation, not suppressed or rebaselined. After the final header/geometry finish, the affected component and visual suite passed **26/26**, including all 252 matrix states. Evidence summary: [validation.json](assets/ui-2-1/validation.json).
