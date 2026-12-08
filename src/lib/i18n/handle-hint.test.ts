import { describe, expect, it } from 'vitest';
import { createTranslator } from 'next-intl';
import en from '@/messages/en.json';
import zhHant from '@/messages/zh-Hant.json';
import { BRAND, HANDLE_DOMAIN } from '@/lib/brand';

/**
 * OOP-9376 — the handle hint ("Your URL will be <domain>/u/<handle>") is the
 * only place a user is told where their profile will live, so two things
 * have to hold:
 *
 *   1. It names the host that actually serves `/u/<handle>` — the same host
 *      `sitemap.ts` emits. The hint used to hardcode `lovebyte.app`, a
 *      domain-for-sale lander, while the site itself lives on
 *      `lovorithm.vercel.app`; the hint now interpolates the domain.
 *   2. It renders. A `<handle>` placeholder inside an ICU message is read as
 *      an unclosed rich-text tag, and next-intl then renders the raw key
 *      path instead of the hint — silently, with no error in the browser.
 *      The placeholder is written as an ICU quoted literal to avoid that.
 *
 * The second one is why this is a test and not a comment: the failure is
 * invisible from the outside.
 */

const CASES = [
  { locale: 'en', messages: en },
  { locale: 'zh-Hant', messages: zhHant },
] as const;

const HINTS = ['Auth.signup.handleHint', 'Onboarding.handle.hint'] as const;

describe('handle hint', () => {
  it.each(CASES)(
    'renders $locale with the canonical host and a literal <handle>',
    ({ locale, messages }) => {
      const t = createTranslator({ locale, messages });
      for (const key of HINTS) {
        const out = t(key, { domain: HANDLE_DOMAIN });

        // A broken ICU message renders the key path back, not the hint.
        expect(out).not.toBe(key);
        expect(out).toContain(`${HANDLE_DOMAIN}/u/<handle>`);
        // The placeholder is text, not an HTML entity.
        expect(out).not.toContain('&lt;');
        expect(out).not.toContain('&amp;');
      }
    }
  );

  it('names the host that serves the handle page', () => {
    expect(HANDLE_DOMAIN).toBe(new URL(BRAND.PRODUCTION_URL).host);
  });

  it('promises no domain the product does not own', () => {
    for (const { locale, messages } of CASES) {
      expect(JSON.stringify(messages)).not.toContain('lovebyte.app');
    }
  });
});
