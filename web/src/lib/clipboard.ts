/**
 * Text onto the clipboard, wherever Latent is opened from.
 *
 * `navigator.clipboard` only exists on a secure page: HTTPS, or localhost.
 * Latent is usually opened over plain HTTP on the home network
 * (`http://192.168.…`), where Chrome leaves it undefined, so a copy button
 * built on it alone would do nothing on exactly the phone it is for. There
 * the older route still works: a hidden text box, selected, and the browser's
 * own copy command.
 *
 * Resolves to whether the text got there.
 */
export async function copyText(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Refused (no focus, no permission): try the other way.
    }
  }
  const box = document.createElement('textarea');
  box.value = text;
  box.setAttribute('readonly', '');
  // On screen but out of sight: iOS will not select text that is off it.
  box.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;';
  document.body.appendChild(box);
  try {
    box.select();
    box.setSelectionRange(0, text.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    box.remove();
  }
}

/** Text as a file the browser saves, for when it is too long to paste anywhere. */
export function saveText(text: string, filename: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
