// The interface preferences the host reads from VS Code's settings and hands to the webviews: the
// contract of both ends (issue #236). The host writes them into the HTML of every new document and
// posts them again as `ui.preferences` when they change. No `vscode`, no DOM, no Node.

/** Smallest font size accepted, in pixels: the `minimum` VS Code declares for `chat.fontSize`. */
export const MIN_FONT_SIZE = 6;
/**
 * Largest font size accepted, in pixels: the `maximum` VS Code declares for `chat.fontSize`.
 * `chat.editor.fontSize` declares none; it gets the same bounds so a typo cannot blank the chat.
 */
export const MAX_FONT_SIZE = 100;

/** What the webview needs to know of the user's settings. An absent field means "not set". */
export interface UiPreferences {
  /** `chat.fontSize` in pixels: the text of the chat and of the Quick start box. */
  fontSize?: number;
  /** `chat.editor.fontSize` in pixels: code blocks, tool output and diffs. */
  codeFontSize?: number;
}

/** Host to webview: the whole preferences, which REPLACE what the document holds. */
export interface UiPreferencesMessage {
  type: 'ui.preferences';
  preferences: UiPreferences;
}

/** A finite number brought into the accepted range, or `undefined` for anything else. */
function readFontSize(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, value));
}

/**
 * Turns an untrusted value (a parsed `<meta>`, a posted message, what a setting holds) into
 * preferences. Never throws: what is not an object gives `{}`, a size that is not a finite number
 * is left out, one outside the range is clamped, and unknown fields are dropped.
 */
export function readUiPreferences(value: unknown): UiPreferences {
  if (typeof value !== 'object' || value === null) return {};
  const source = value as Record<string, unknown>;
  const fontSize = readFontSize(source['fontSize']);
  const codeFontSize = readFontSize(source['codeFontSize']);
  return {
    ...(fontSize === undefined ? {} : { fontSize }),
    ...(codeFontSize === undefined ? {} : { codeFontSize }),
  };
}
