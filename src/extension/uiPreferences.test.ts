import { describe, expect, it } from 'vitest';
import {
  describeUiPreferences,
  explicitValue,
  resolveUiPreferences,
  sameUiPreferences,
  type InspectedSetting,
} from './uiPreferences';

/**
 * Guards which settings values count (issue #236). The `inspect` results are fabricated in the
 * shape `WorkspaceConfiguration.inspect` declares; that a real VS Code reports an untouched
 * `chat.fontSize` without a user value is the integration case of `settings.test.ts`.
 */
describe('explicitValue', () => {
  /**
   * The regression it stands for: honouring a default would change the code size of users who
   * never set `chat.editor.fontSize`.
   */
  it('ignores the default and a missing inspection', () => {
    expect(explicitValue(undefined)).toBeUndefined();
    expect(explicitValue({ defaultValue: 14 } as InspectedSetting)).toBeUndefined();
  });

  /** Same precedence as VS Code's own, and a value of the wrong type does not hide a valid one. */
  it('takes the folder over the workspace over the user, skipping what is not a number', () => {
    expect(explicitValue({ globalValue: 15 })).toBe(15);
    expect(explicitValue({ globalValue: 15, workspaceValue: 16 })).toBe(16);
    expect(explicitValue({ globalValue: 15, workspaceValue: 16, workspaceFolderValue: 17 })).toBe(
      17,
    );
    expect(explicitValue({ globalValue: 15, workspaceValue: '16' })).toBe(15);
    expect(explicitValue({ globalValue: null })).toBeUndefined();
  });
});

describe('resolveUiPreferences', () => {
  /** Each field comes from its own key, clamped like any other value; an unset one is absent. */
  it('reads chat.fontSize and chat.editor.fontSize', () => {
    expect(
      resolveUiPreferences((key) => ({ globalValue: key === 'fontSize' ? 500 : 18 })),
    ).toStrictEqual({ fontSize: 100, codeFontSize: 18 });
    expect(resolveUiPreferences(() => undefined)).toStrictEqual({});
  });
});

describe('sameUiPreferences and describeUiPreferences', () => {
  /** A difference in either field must be sent, or a change would not reach the documents. */
  it('compares both sizes', () => {
    expect(sameUiPreferences({}, {})).toBe(true);
    expect(sameUiPreferences({ fontSize: 20 }, { fontSize: 20 })).toBe(true);
    expect(sameUiPreferences({ fontSize: 20 }, {})).toBe(false);
    expect(sameUiPreferences({ codeFontSize: 18 }, { codeFontSize: 19 })).toBe(false);
  });

  /** The integration case waits for this text, so it is pinned here too. */
  it('writes one stable log line', () => {
    expect(describeUiPreferences({ fontSize: 20 })).toBe(
      'ui preferences: font size 20, code font size default',
    );
  });
});
