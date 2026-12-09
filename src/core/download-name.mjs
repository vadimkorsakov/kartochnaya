const invalid = /[<>:"/\\|?*\p{Cc}]/gu;
const reserved = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9¹²³])(?:\s*\.|$)/iu;
const knownExtensions = /(?:\.(?:kartofx|png))+$/iu;

function baseName(value) {
  return value.replace(/[\uD800-\uDFFF]/gu, "").normalize('NFC').replace(invalid, ' ').trim().replace(/[. ]+$/u, '')
    .replace(knownExtensions, '').replace(/[. ]+$/u, '').trim();
}

export function downloadStem(title, fallback = 'КАРТОЧНАЯ', limit = 100) {
  let value = baseName(typeof title === 'string' ? title : '') || fallback;
  if (reserved.test(value)) value = '_' + value;
  let stem = '';
  for (const point of value) {
    if (stem.length + point.length > limit) break;
    stem += point;
  }
  return stem.replace(/[. ]+$/u, '') || fallback;
}

export function exchangeDownloadName(title, extension, remaining = 0) {
  const suffix = remaining ? ' +' + remaining : '';
  return downloadStem(title, 'КАРТОЧНАЯ', 100 - suffix.length) + suffix + '.' + extension;
}
