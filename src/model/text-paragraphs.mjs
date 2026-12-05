/** LF and CRLF paragraph boundaries in source UTF-16 offsets. */
export function textParagraphs(text) {
  const paragraphs = [];
  let start = 0;
  for (let lf = text.indexOf('\n'); lf !== -1; lf = text.indexOf('\n', start)) {
    paragraphs.push({start, end:lf > start && text[lf - 1] === '\r' ? lf - 1 : lf, nextStart:lf + 1});
    start = lf + 1;
  }
  paragraphs.push({start, end:text.length, nextStart:text.length});
  return paragraphs;
}
