# UI-1-R1 — progress

## A — reference and cascade review

Base: UI-1 dd477c16166fc6c80bcbcc49152dd2037ddc867d, PR #265.
DESIGN-4A cccb9c80250c6eb6234c18249a57664251df86e2: reviewed README, principles and editor/dark/compact/menu/otherMode/sideOrFloat images. Browser file navigation was blocked; HTTP loopback server started but in-app browser timed out. Use published gallery plus local browser tests.

The legacy stylesheet contains repeated palettes and unconditional dark overrides, including important declarations. Replace their UI colors with semantic roles in place, preserving document and picker colors. Keep UI-1 fonts, licenses, preferences and reproducible embedding.

Next: B global themes and real computed-style checks; C desktop rail, permanent three-column canvases, layers; D inspector/typography and existing fill picker panel/float modes; E visual matrix, regressions, publication.

No product acceptance claimed. Mobile layout redesign and project library redesign remain UI-3/UI-4.
