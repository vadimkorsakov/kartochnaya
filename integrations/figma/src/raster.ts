import { decodeRaster as validateRaster } from '../../../src/exchange/raster-pixels.mjs';
import { GateError, type Asset } from './model.ts';

export function decodeRaster(asset: Asset, allowOrientation = false) {
  try { validateRaster(asset, { allowOrientation }); }
  catch (error) {
    throw new GateError((error as { diagnostic?: { code: string } })?.diagnostic?.code ?? 'image.pixels');
  }
}
