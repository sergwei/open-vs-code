import { describe, expect, it } from 'vitest';
import { MAX_FONT_SIZE, MIN_FONT_SIZE, readUiPreferences } from './uiPreferences';

/**
 * Guards the one reader of untrusted preference values (issue #236): the webview feeds it the
 * `<meta>` of its document and the host what `settings.json` holds. All inputs are fabricated.
 */
describe('readUiPreferences', () => {
  /** A hand-edited `settings.json` or a broken meta must mean "not set", never a thrown error. */
  it.each([
    ['nothing', undefined],
    ['null', null],
    ['a string', '20'],
    ['a number', 20],
    ['no fields', {}],
    ['text sizes', { fontSize: '20', codeFontSize: 'big' }],
    ['non-finite sizes', { fontSize: Number.NaN, codeFontSize: Number.POSITIVE_INFINITY }],
  ])('reads %s as not set', (_name, value) => {
    expect(readUiPreferences(value)).toEqual({});
  });

  /**
   * Protects the accepted range (both ends and just outside them) and that nothing but the two
   * known fields gets through to the document.
   */
  it('keeps the two sizes, clamps them and drops anything else', () => {
    expect(readUiPreferences({ fontSize: 20, codeFontSize: 17.5, extra: 1 })).toStrictEqual({
      fontSize: 20,
      codeFontSize: 17.5,
    });
    expect(readUiPreferences({ fontSize: 5, codeFontSize: 101 })).toStrictEqual({
      fontSize: MIN_FONT_SIZE,
      codeFontSize: MAX_FONT_SIZE,
    });
    expect(readUiPreferences({ codeFontSize: 18 })).toStrictEqual({ codeFontSize: 18 });
  });
});
