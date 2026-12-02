import { createFrames, exportFrames } from './adapter.ts';
import { LIMITS, record } from '../exchange.ts';
import { makeGraphicsProbe } from './probe.ts';

declare const __F0_PROBE_PNG__: string;

figma.showUI(__html__, { width: 378, height: 504, themeColors: true });
let busy = false;

figma.ui.onmessage = async (message: unknown) => {
  if (!record(message) || busy) return;
  busy = true;
  try {
    if (message.action === 'import') {
      if (typeof message.json !== 'string' || message.json.length > LIMITS.jsonBytes) throw new Error('Пакет слишком большой');
      const family = typeof message.family === 'string' ? message.family.trim() : '';
      const style = typeof message.style === 'string' ? message.style.trim() : '';
      if (family.length > 200 || style.length > 200 || !!family !== !!style) {
        throw new Error('Укажите семейство и начертание для замены');
      }
      const result = await createFrames(figma, JSON.parse(message.json), family && style ? { family, style } : undefined);
      if (result.frames.length) {
        figma.currentPage.selection = result.frames;
        figma.viewport.scrollAndZoomIntoView(result.frames);
      }
      figma.ui.postMessage({
        status: result.missingFonts ? 'Укажите замену для отсутствующих шрифтов.' : 'Создано фреймов: ' + result.frames.length,
        diagnostics: result.diagnostics,
      });
    } else if (message.action === 'export') {
      const packet = await exportFrames(figma, figma.currentPage.selection);
      const json = JSON.stringify(packet);
      if (json.length > LIMITS.jsonBytes) throw new Error('Пакет слишком большой');
      figma.ui.postMessage({ status: 'Файл обмена готов.', json, diagnostics: packet.diagnostics });
    } else if (message.action === 'probe') {
      const frame = await makeGraphicsProbe(figma, __F0_PROBE_PNG__);
      figma.currentPage.selection = [frame];
      figma.viewport.scrollAndZoomIntoView([frame]);
      figma.ui.postMessage({ status: 'Создан проверочный фрейм.' });
    } else if (message.action === 'png') {
      const [node] = figma.currentPage.selection;
      if (figma.currentPage.selection.length !== 1 || node.type !== 'FRAME' ||
          node.width > 5000 || node.height > 5000) throw new Error('Выберите один фрейм до 5000 × 5000 px');
      const png = await node.exportAsync({ format: 'PNG', constraint: { type: 'SCALE', value: 1 } });
      figma.ui.postMessage({ status: 'PNG готов.', png });
    } else figma.ui.postMessage({ status: 'Неизвестная команда.' });
  } catch (error) {
    figma.ui.postMessage({ status: error instanceof Error ? error.message : String(error), error: true });
  } finally { busy = false; }
};
