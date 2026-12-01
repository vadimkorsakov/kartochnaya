// The fallback is a trusted browser copy command on the current native
// selection. The session's copy handler supplies the canonical plain text.
export async function writeSelectedText(host, text) {
 if (typeof navigator.clipboard?.writeText === 'function') {
  await navigator.clipboard.writeText(text);
  return;
 }
 let accepted = false;
 const confirm = event => {
  accepted = event.isTrusted && event.defaultPrevented && event.clipboardData?.getData('text/plain') === text;
 };
 // Run after the host's session listener, while the event data is readable.
 host.addEventListener('copy', confirm);
 try {
  if (!document.execCommand('copy') || !accepted) throw new Error('Clipboard unavailable');
 } finally {
  host.removeEventListener('copy', confirm);
 }
}
