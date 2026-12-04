import { isLocale, resolveLocale, type Locale } from '@ordler/shared';
import type { i18n as I18n } from 'i18next';

const STORAGE_KEY = 'ordler.locale';

/** The language picked on this device (sign-in page or settings), if any. */
export function storedLocale(): Locale | undefined {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return value && isLocale(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Remembers a pick on this device; null forgets it, so the organization default applies. */
export function rememberLocale(locale: Locale | null) {
  try {
    if (locale) window.localStorage.setItem(STORAGE_KEY, locale);
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Private mode or blocked storage: the server copy still restores it after sign-in.
  }
}

/** The browser's own languages, the last fallback before English (SPEC §11). */
export function browserLanguages(): string {
  return navigator.languages?.join(',') ?? navigator.language ?? '';
}

/** Switches the UI language at once and keeps `<html lang>` in step for screen readers. */
export function showLocale(i18n: I18n, locale: Locale) {
  void i18n.changeLanguage(locale);
  document.documentElement.lang = locale;
}

/** The language shown when the member leaves the choice to the organization. */
export function organizationLocale(defaultLocale: string | null | undefined): Locale {
  return resolveLocale({ instanceDefault: defaultLocale, acceptLanguage: browserLanguages() });
}
