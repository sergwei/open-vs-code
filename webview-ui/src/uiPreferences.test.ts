import { afterEach, describe, expect, it } from 'vitest';
import { bootUiPreferences, createUiPreferences } from './uiPreferences';

/**
 * Guards the webview end of the interface preferences (issue #236). The documents and values are
 * fabricated; jsdom has no layout, so the sizes on screen are the job of `test:visual` step 56.
 */

/** A document whose `open-vs-code-ui` meta holds `content`, or with no meta at all. */
function documentWith(content: string | undefined): Document {
  const doc = document.implementation.createHTMLDocument('');
  if (content !== undefined) {
    const meta = doc.createElement('meta');
    meta.name = 'open-vs-code-ui';
    meta.content = content;
    doc.head.append(meta);
  }
  return doc;
}

afterEach(() => {
  document.documentElement.removeAttribute('style');
});

describe('bootUiPreferences', () => {
  /** A missing or broken meta must start the webview with the theme's sizes, not stop it. */
  it('reads the meta, and reads a missing or broken one as not set', () => {
    expect(bootUiPreferences(documentWith('{"fontSize":20}'))).toEqual({ fontSize: 20 });
    expect(bootUiPreferences(documentWith(undefined))).toEqual({});
    expect(bootUiPreferences(documentWith('{"fontSize":'))).toEqual({});
    expect(bootUiPreferences(documentWith('null'))).toEqual({});
  });
});

describe('createUiPreferences', () => {
  /**
   * A setting that is removed must REMOVE its property, or the old size would stay until the
   * document is rebuilt; and `body` gets no style, which `test:visual` checks in the whole chat.
   */
  it('sets the three properties on the root and removes them again', () => {
    const root = document.documentElement;
    const read = (): string[] =>
      ['--ovc-font-size', '--ovc-code-font-size', '--ovc-inline-code-font-size'].map((name) =>
        root.style.getPropertyValue(name),
      );

    const preferences = createUiPreferences({ fontSize: 20, codeFontSize: 18 }, root);
    expect(read()).toEqual(['20px', '18px', '1em']);

    preferences.apply({ codeFontSize: 16 });
    expect(read()).toEqual(['', '16px', '']);
    expect(preferences.current()).toEqual({ codeFontSize: 16 });

    preferences.apply({});
    expect(read()).toEqual(['', '', '']);
    expect(document.body.getAttribute('style')).toBeNull();
  });
});
