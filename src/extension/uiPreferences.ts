// Which of VS Code's chat settings count as interface preferences of the webviews (issue #236).
// Pure (no `vscode`) so Vitest drives it: `chatLifecycle.ts` passes it what `inspect` returns.

import { readUiPreferences, type UiPreferences } from '../shared/uiPreferences';

/** The fields of `WorkspaceConfiguration.inspect()` this module reads: the values a user wrote. */
export interface InspectedSetting {
  globalValue?: unknown;
  workspaceValue?: unknown;
  workspaceFolderValue?: unknown;
}

/** The keys read inside the `chat` section of the settings (they belong to VS Code, not to us). */
export type ChatSettingKey = 'fontSize' | 'editor.fontSize';

/** Where the chat surfaces read the current preferences from, at the moment they need them. */
export interface UiPreferencesSource {
  current(): UiPreferences;
}

/**
 * The number the user set for a setting: folder, then workspace, then user settings; a value that
 * is not a finite number is skipped. `undefined` when the user set none.
 *
 * Why `inspect` and never `get`: `chat.editor.fontSize` has a default of its own (14, 12 on macOS)
 * that does not follow `editor.fontSize`, so honouring the default would change the code size of
 * someone who never touched a setting. The price: a value that a policy imposes arrives as the
 * default and is not honoured (read in VS Code's sources, not run).
 */
export function explicitValue(inspected: InspectedSetting | undefined): number | undefined {
  const values = [
    inspected?.workspaceFolderValue,
    inspected?.workspaceValue,
    inspected?.globalValue,
  ];
  return values.find(
    (value): value is number => typeof value === 'number' && Number.isFinite(value),
  );
}

/** The preferences the settings ask for; sizes outside the accepted range come out clamped. */
export function resolveUiPreferences(
  inspectOf: (key: ChatSettingKey) => InspectedSetting | undefined,
): UiPreferences {
  return readUiPreferences({
    fontSize: explicitValue(inspectOf('fontSize')),
    codeFontSize: explicitValue(inspectOf('editor.fontSize')),
  });
}

/** True when both ask for the same, so a configuration event that changes nothing is not sent. */
export function sameUiPreferences(a: UiPreferences, b: UiPreferences): boolean {
  return a.fontSize === b.fontSize && a.codeFontSize === b.codeFontSize;
}

/** The log line of a change; the integration suite waits for this exact text. */
export function describeUiPreferences(preferences: UiPreferences): string {
  const size = (value: number | undefined): string =>
    value === undefined ? 'default' : String(value);
  return `ui preferences: font size ${size(preferences.fontSize)}, code font size ${size(preferences.codeFontSize)}`;
}
