# UI-1-R1 — progress

## A — reference and cascade review

Base: UI-1 dd477c16166fc6c80bcbcc49152dd2037ddc867d, PR #265.
DESIGN-4A cccb9c80250c6eb6234c18249a57664251df86e2: reviewed README, principles and editor/dark/compact/menu/otherMode/sideOrFloat images. Browser file navigation was blocked; HTTP loopback server started but in-app browser timed out. Use published gallery plus local browser tests.

The legacy stylesheet contains repeated palettes and unconditional dark overrides, including important declarations. Replace their UI colors with semantic roles in place, preserving document and picker colors. Keep UI-1 fonts, licenses, preferences and reproducible embedding.

Next: B global themes and real computed-style checks; C desktop rail, permanent three-column canvases, layers; D inspector/typography and existing fill picker panel/float modes; E visual matrix, regressions, publication.

No product acceptance claimed. Mobile layout redesign and project library redesign remain UI-3/UI-4.

## B — first verified theme pass
Legacy UI literals now use semantic roles; document/picker graphics excluded. Replaced dock PNG icons with local Rounded glyphs; rulers and selection handles follow UI appearance. Export labels have explicit spans; all four previously failing viewports pass. Applied-style tests cover home primary button, toolbar, desktop panels and selected tool in eight theme/accent combinations at 1280 and 390. Inspected light desktop/mobile and dark desktop screenshots and fixed white icons, purple selected rows and dark rulers. Existing document/PNG invariance and settings tests pass. Further menu/mobile rich-text and full matrix review remains in E.
