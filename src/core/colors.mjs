import { clamp } from './primitives.mjs';

function rgbHex(r,g,b){return '#'+[r,g,b].map(v=>Math.max(0,Math.min(255,Math.round(Number(v)||0))).toString(16).padStart(2,'0')).join('')}
function hexRgb(hex){return [1,3,5].map(i=>parseInt(hex.slice(i,i+2),16))}
function relativeLuminance(hex) {
 const [r, g, b] = hexRgb(hex).map(channel => {
  const s = channel / 255;
  return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4;
 });
 return .2126 * r + .7152 * g + .0722 * b;
}
function hsvRGB(h,s,v){h=(h%360+360)%360;s=clamp(s,0,100)/100;v=clamp(v,0,100)/100;const c=v*s,x=c*(1-Math.abs((h/60)%2-1)),m=v-c;const arr=h<60?[c,x,0]:h<120?[x,c,0]:h<180?[0,c,x]:h<240?[0,x,c]:h<300?[x,0,c]:[c,0,x];return arr.map(n=>Math.round((n+m)*255))}
function rgbHSV(r,g,b){r/=255;g/=255;b/=255;const max=Math.max(r,g,b),min=Math.min(r,g,b),delta=max-min;let h=0;if(delta){if(max===r)h=60*(((g-b)/delta)%6);else if(max===g)h=60*((b-r)/delta+2);else h=60*((r-g)/delta+4)}return [(h+360)%360,max===0?0:delta/max*100,max*100]}
function rgbHSL(r,g,b){r/=255;g/=255;b/=255;const max=Math.max(r,g,b),min=Math.min(r,g,b),d=max-min,l=(max+min)/2;let h=0,s=0;if(d){s=d/(1-Math.abs(2*l-1));if(max===r)h=60*(((g-b)/d)%6);else if(max===g)h=60*((b-r)/d+2);else h=60*((r-g)/d+4)}return[(h+360)%360,s*100,l*100]}
function hslRGB(h,s,l){h=((h%360)+360)%360;s=clamp(s,0,100)/100;l=clamp(l,0,100)/100;const c=(1-Math.abs(2*l-1))*s,x=c*(1-Math.abs((h/60)%2-1)),m=l-c/2;const arr=h<60?[c,x,0]:h<120?[x,c,0]:h<180?[0,c,x]:h<240?[0,x,c]:h<300?[x,0,c]:[c,0,x];return arr.map(n=>Math.round((n+m)*255))}
function normalizeHex(raw){let v=String(raw||'').trim();if(/^#[0-9a-f]{3}$/i.test(v))return '#'+v.slice(1).split('').map(x=>x+x).join('');if(/^[0-9a-f]{6}$/i.test(v))v='#'+v;return /^#[0-9a-f]{6}$/i.test(v)?v.toLowerCase():null}
function cpFormatValues(hex,format){const rgb=hexRgb(hex);if(format==='RGB')return rgb.map(Math.round);if(format==='HSB')return rgbHSV(...rgb).map(Math.round);if(format==='HSL')return rgbHSL(...rgb).map(Math.round);return [format==='CSS'?`rgb(${rgb.join(', ')})`:hex.toUpperCase()]}

export { rgbHex, hexRgb, relativeLuminance, hsvRGB, rgbHSV, rgbHSL, hslRGB, normalizeHex, cpFormatValues };
