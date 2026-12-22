/**
 * The webview side of the interface preferences (issue #236): reads them from the host's HTML and
 * turns them into CSS custom properties on the root element, which `index.css` falls back from.
 *
 * Properties set through CSSOM, never a `style` attribute in the markup or a `<style>` element:
 * the CSP allows neither. VS Code removes only its own `--vscode-*` properties from the root when
 * the theme changes, so these stay (read in VS Code's sources).
 */
import { createSignal, type Accessor } from 'solid-js';
import { readUiPreferences, type UiPreferences } from '../../src/shared/uiPreferences';

/** What {@link createUiPreferences} returns. */
export interface UiPreferencesState {
  /** The preferences in force. */
  current: Accessor<UiPreferences>;
  /** Replaces them: sets the properties of what is set and removes the rest. */
  apply(preferences: UiPreferences): void;
}

/**
 * Reads the `open-vs-code-ui` meta of the document. The meta is untrusted input like any DOM
 * content: absent or unreadable gives `{}`, so the webview starts with the theme's sizes. Never
 * throws.
 */
export function bootUiPreferences(doc: Document): UiPreferences {
  const raw = doc.querySelector('meta[name="open-vs-code-ui"]')?.getAttribute('content');
  if (!raw) return {};
  try {
    return readUiPreferences(JSON.parse(raw) as unknown);
  } catch {
    return {};
  }
}

/**
 * Applies `initial` to `root` (the document element) at once and keeps it up to date.
 *
 * `--ovc-inline-code-font-size` is `1em` whenever `chat.fontSize` is set, so inline code follows the
 * text around it; with no chat size it stays unset and inline code keeps the editor's size.
 */
export function createUiPreferences(initial: UiPreferences, root: HTMLElement): UiPreferencesState {
  const [current, setCurrent] = createSignal(initial);
  const set = (name: string, value: string | undefined): void => {
    if (value === undefined) root.style.removeProperty(name);
    else root.style.setProperty(name, value);
  };
  const apply = (preferences: UiPreferences): void => {
    const { fontSize, codeFontSize } = preferences;
    set('--ovc-font-size', fontSize === undefined ? undefined : `${String(fontSize)}px`);
    set(
      '--ovc-code-font-size',
      codeFontSize === undefined ? undefined : `${String(codeFontSize)}px`,
    );
    set('--ovc-inline-code-font-size', fontSize === undefined ? undefined : '1em');
    setCurrent(preferences);
  };
  apply(initial);
  return { current, apply };
}
