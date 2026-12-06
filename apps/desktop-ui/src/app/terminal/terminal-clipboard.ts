/**
 * The clipboard escape sequence programs use to copy text through their terminal.
 *
 * OpenCode keeps its own selection — it turns on mouse reporting, so a drag never reaches xterm's —
 * and copies it on Ctrl+C by sending `OSC 52`. xterm ignores the sequence unless told otherwise,
 * which left nothing to paste in a remote browser, whose clipboard only the terminal can reach.
 */

/** The operating system command number of a clipboard operation. */
export const OSC_CLIPBOARD = 52;
const MAX_CLIPBOARD_IMAGE_BYTES = 8 * 1024 * 1024;

export function clipboardImage(data: DataTransfer | null): File | null {
  if (!data) return null;
  return Array.from(data.files).find((file) => file.type.startsWith('image/')) ??
    Array.from(data.items).find((item) => item.kind === 'file' && item.type.startsWith('image/'))?.getAsFile() ??
    null;
}

/** Used by the terminal's right-click paste when it did not receive a native paste event. */
export async function readBrowserClipboardImage(): Promise<Blob | null> {
  try {
    for (const item of await navigator.clipboard?.read?.() ?? []) {
      const type = item.types.find((entry) => entry.startsWith('image/'));
      if (type) return await item.getType(type);
    }
  } catch {
    // Some browsers only expose their text clipboard through the async API.
  }
  return null;
}

export function encodeClipboardImage(image: Blob, onProgress?: (percent: number) => void): Promise<string> {
  if (image.size > MAX_CLIPBOARD_IMAGE_BYTES) {
    return Promise.reject(new Error('Clipboard image exceeds 8 MiB'));
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress?.(Math.round((event.loaded / event.total) * 100));
      }
    };
    reader.onload = () => {
      const dataUrl = reader.result as string;
      resolve(dataUrl.slice(dataUrl.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error('Could not read clipboard image'));
    reader.readAsDataURL(image);
  });
}

/** What a program sends in place of the data to read the clipboard, which is never answered. */
const CLIPBOARD_QUERY = '?';

/**
 * The text an `OSC 52` payload asks to put on the clipboard, or null when it asks for anything else.
 *
 * The payload is `<targets>;<base64 text>`. A query would hand the clipboard to whatever runs in
 * the terminal and an empty one would wipe it, so both are refused along with data that is not
 * valid base64.
 */
export function readClipboardWrite(payload: string): string | null {
  const separator = payload.indexOf(';');
  if (separator < 0) {
    return null;
  }
  const data = payload.slice(separator + 1);
  if (!data || data === CLIPBOARD_QUERY) {
    return null;
  }
  try {
    const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    // Not base64: xterm's own reading of such a payload is to clear the selection, never to copy.
    return null;
  }
}
