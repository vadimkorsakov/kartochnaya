import {richTextSpans, resolveRichTextStyle} from '../render/rich-text-layout.mjs';
import {sameLineHeight} from '../model/line-height.mjs';

export const mobileWholeLayerRunKeys = new Set(['underline', 'strikethrough', 'fillOpacity', 'stroke', 'strokeOpacity']);

// Read effective document units, including inherited gaps and LF. This is a
// mobile adapter; desktop retains its own Mixed and caret-affinity contracts.
export function mobileTextStyle(element, target, key) {
 if (!element || target.kind === 'unsupported') return {kind:'unsupported',reason:target.reason};
 if (key === 'opacity') return {kind:'value',value:element.opacity ?? 100};
 if (target.rich && element.fillType === 'gradient') {
  if (key === 'textColor' || key === 'fillOpacity' && target.kind === 'range')
   return {kind:'unsupported',reason:'Градиент · Весь слой. Снимите выделение для настройки заливки.'};
  if (key === 'fillOpacity') return {kind:'value',value:element.fillOpacity ?? 100};
 }
 if (key === 'textAlign') return {kind:'value',value:element.textAlign || 'left'};
 const read = style => {
  if (key === 'fontVariant') return `${style.fontWeight}:${style.fontStyle}`;
  if (key === 'bold') return Number(style.fontWeight) >= 600;
  if (key === 'italic') return style.fontStyle === 'italic';
  if (key === 'textColor' || key === 'stroke') return String(style[key]).toLowerCase().replace(/^#([\da-f])([\da-f])([\da-f])$/, '#$1$1$2$2$3$3');
  return style[key];
 };
 const layerRuns = target.includeLayerRuns && target.kind === 'layer' && mobileWholeLayerRunKeys.has(key) && element.text.length;
 const styles = target.kind === 'range' || layerRuns
  ? richTextSpans(element).filter(p=>layerRuns||p.start<target.end&&p.end>target.start).map(p=>p.style)
  : [resolveRichTextStyle(element)];
 if (!styles.length) return {kind:'unsupported',reason:'Выделение пусто.'};
 const values=styles.map(read);
 if (values.some(v=>v===undefined)) return {kind:'unsupported',reason:'Свойство недоступно.'};
 return values.every(v=>sameLineHeight(v,values[0]))?{kind:'value',value:values[0]}:{kind:'mixed'};
}
