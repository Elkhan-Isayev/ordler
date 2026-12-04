import { describe, expect, it } from 'vitest';
import { isTheme, mePreferencesSchema } from './preferences.js';

describe('theme preferences', () => {
  it('accepts the three themes', () => {
    for (const theme of ['system', 'light', 'dark']) {
      expect(mePreferencesSchema.parse({ theme })).toEqual({ theme });
      expect(isTheme(theme)).toBe(true);
    }
  });

  it('rejects unknown themes and extra fields', () => {
    expect(mePreferencesSchema.safeParse({ theme: 'sepia' }).success).toBe(false);
    expect(mePreferencesSchema.safeParse({ theme: 'dark', font: 'serif' }).success).toBe(false);
    expect(isTheme('sepia')).toBe(false);
    expect(isTheme(null)).toBe(false);
  });
});

describe('language preference', () => {
  it('accepts every supported language and null for the organization default', () => {
    for (const locale of ['en', 'ru', 'de', 'az', null]) {
      expect(mePreferencesSchema.parse({ locale })).toEqual({ locale });
    }
    expect(mePreferencesSchema.parse({ theme: 'dark', locale: 'az' })).toEqual({
      theme: 'dark',
      locale: 'az',
    });
  });

  it('rejects unsupported languages and an empty change', () => {
    expect(mePreferencesSchema.safeParse({ locale: 'fr' }).success).toBe(false);
    expect(mePreferencesSchema.safeParse({ locale: 'de-AT' }).success).toBe(false);
    expect(mePreferencesSchema.safeParse({}).success).toBe(false);
  });
});
