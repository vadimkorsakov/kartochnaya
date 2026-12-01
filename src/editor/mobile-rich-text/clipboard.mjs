export async function writeSelectedText(host, text) {
 if (typeof navigator.clipboard?.writeText === 'function') {
  await navigator.clipboard.writeText(text);
  return;
 }
 const focused = document.activeElement === host;
 const target = focused ? host : document;
 let accepted = false;
 const confirm = event => {
  // With the editor blurred the copy event has no session handler. Supply
  // the captured plain text without bringing a text input back into focus.
  if (!focused && event.isTrusted && event.clipboardData) {
   event.clipboardData.setData('text/plain', text);
   event.preventDefault();
  }
  accepted = event.isTrusted && event.defaultPrevented && event.clipboardData?.getData('text/plain') === text;
 };
 target.addEventListener('copy', confirm);
 try {
  if (!document.execCommand('copy') || !accepted) throw new Error('Clipboard unavailable');
 } finally {
  target.removeEventListener('copy', confirm);
 }
}
