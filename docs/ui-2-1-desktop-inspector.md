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
