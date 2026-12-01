import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The app translates itself. A browser that translated it as well read German as English - "Hell" became "Hölle",
 * "Nach beidem" "Nach beidenm" on a grower's phone (2026-12-01) - so the page forbids it, and this test keeps it so.
 */
const page = readFileSync(resolve(__dirname, '../index.html'), 'utf8');

describe('the browser does not translate the app', () => {
  it('marks the whole page translate="no"', () => {
    expect(page).toMatch(/<html\b[^>]*\btranslate="no"/);
  });

  it('turns off the translation Chrome offers', () => {
    expect(page).toContain('<meta name="google" content="notranslate" />');
  });
});
