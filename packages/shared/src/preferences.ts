import { z } from 'zod';
import { SUPPORTED_LOCALES } from './locales.js';

/** Colour theme of the web app (SPEC §5.4); `system` follows the operating system. */
export const THEMES = ['system', 'light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];

export function isTheme(value: unknown): value is Theme {
  return typeof value === 'string' && (THEMES as readonly string[]).includes(value);
}

/**
 * PATCH /api/me/preferences: personal settings that follow the member across devices.
 * `locale: null` goes back to the organization's default language (SPEC §11).
 */
export const mePreferencesSchema = z
  .object({
    theme: z.enum(THEMES).optional(),
    locale: z.enum(SUPPORTED_LOCALES).nullable().optional(),
  })
  .strict()
  .refine((input) => input.theme !== undefined || input.locale !== undefined, {
    message: 'nothing_to_update',
  });
export type MePreferencesInput = z.infer<typeof mePreferencesSchema>;
