import { createFrames, exportFrames } from './adapter.ts';
import { LIMITS, record, type Diagnostic } from '../exchange.ts';
import { makeGraphicsProbe } from './probe.ts';

declare const __F0_PROBE_PNG__: string;

figma.showUI(__html__, { width: 378, height: 504, themeColors: true });
let busy = false;

figma.ui.onmessage = async (message: unknown) => {
  if (!record(message) || busy || typeof message.requestId !== 'string' || !/^[a-f0-9]{32}$/.test(message.requestId)) return;
  const { action, requestId } = message;
  const reply = (result: { status: string; error?: true; diagnostics?: Diagnostic[]; json?: string; png?: Uint8Array }) =>
    figma.ui.postMessage({ type: 'f0-result', requestId, action, ...result });
  busy = true;
  try {
    if (action === 'import') {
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
      reply({
        status: result.missingFonts ? 'Укажите замену для отсутствующих шрифтов.' : 'Создано фреймов: ' + result.frames.length,
        diagnostics: result.diagnostics,
      });
    } else if (action === 'export') {
      const packet = await exportFrames(figma, figma.currentPage.selection);
      const json = JSON.stringify(packet);
      if (json.length > LIMITS.jsonBytes) throw new Error('Пакет слишком большой');
      reply({ status: 'Файл обмена готов.', json, diagnostics: packet.diagnostics });
    } else if (action === 'probe') {
      const frame = await makeGraphicsProbe(figma, __F0_PROBE_PNG__);
      figma.currentPage.selection = [frame];
      figma.viewport.scrollAndZoomIntoView([frame]);
      reply({ status: 'Создан проверочный фрейм.' });
    } else if (action === 'png') {
      const [node] = figma.currentPage.selection;
      if (figma.currentPage.selection.length !== 1 || node.type !== 'FRAME' ||
          node.width > 5000 || node.height > 5000) throw new Error('Выберите один фрейм до 5000 × 5000 px');
      const png = await node.exportAsync({ format: 'PNG', constraint: { type: 'SCALE', value: 1 } });
      reply({ status: 'PNG готов.', png });
    } else reply({ status: 'Неизвестная команда.', error: true });
  } catch (error) {
    reply({ status: error instanceof Error ? error.message : String(error), error: true });
  } finally { busy = false; }
};
