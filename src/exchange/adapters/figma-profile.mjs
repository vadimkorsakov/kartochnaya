/** The Figma development sandbox uses tighter limits than the exchange core. */
export const FIGMA_EXCHANGE_LIMITS = Object.freeze({
  archiveBytes: 24 * 1024 ** 2, nodes: 1500, diagnostics: 128,
  imageDimension: 4096, imagePixels: 8 * 1024 ** 2,
});
