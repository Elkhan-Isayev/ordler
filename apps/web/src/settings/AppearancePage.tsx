import { THEMES, type Locale, type Theme } from '@ordler/shared';
import { Monitor, Moon, Sun } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Panel, SectionHeader } from '../admin/common.js';
import { api } from '../api/client.js';
import { errorKey } from '../auth/errors.js';
import { FormError } from '../auth/form.js';
import { LOCALE_NAMES } from '../i18n/index.js';
import { LanguageSelect } from '../i18n/LanguageSelect.js';
import { organizationLocale, rememberLocale, showLocale, storedLocale } from '../i18n/language.js';
import { applyTheme, currentTheme } from '../theme/theme.js';

const ICONS = { system: Monitor, light: Sun, dark: Moon } as const;

/**
 * Settings → Appearance: the interface language (SPEC §11) and the colour theme (SPEC §5.4).
 * `defaultLocale` is the organization's language, used when the member picks "default".
 */
export function AppearancePage({ defaultLocale }: { defaultLocale?: string | null }) {
  const { t, i18n } = useTranslation();
  const [theme, setTheme] = useState<Theme>(currentTheme);
  // AuthGate mirrors the member's saved language into this device's storage on sign-in.
  const [locale, setLocale] = useState<Locale | null>(() => storedLocale() ?? null);
  const [error, setError] = useState<string>();

  async function chooseLocale(next: Locale | null) {
    const previous = locale;
    // Applied at once; the server copy makes it follow the member to other devices and emails.
    const apply = (value: Locale | null) => {
      setLocale(value);
      rememberLocale(value);
      showLocale(i18n, value ?? organizationLocale(defaultLocale));
    };
    apply(next);
    setError(undefined);
    try {
      await api.updatePreferences({ locale: next });
    } catch (failure) {
      apply(previous);
      setError(errorKey(failure));
    }
  }

  async function choose(next: Theme) {
    const previous = theme;
    // Applied at once; the server copy makes it follow the member to other devices.
    setTheme(next);
    applyTheme(next);
    setError(undefined);
    try {
      await api.updatePreferences({ theme: next });
    } catch (failure) {
      setTheme(previous);
      applyTheme(previous);
      setError(errorKey(failure));
    }
  }

  return (
    <section className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-6">
      <SectionHeader title={t('appearance.title')} subtitle={t('appearance.subtitle')} />
      {error && <FormError message={t(error)} />}
      <Panel>
        <div className="flex flex-col gap-2">
          <label htmlFor="settings-locale" className="text-sm font-medium text-ink">
            {t('settings.language')}
          </label>
          <LanguageSelect
            id="settings-locale"
            value={locale}
            onChange={(next) => void chooseLocale(next)}
            defaultLabel={t('appearance.languageDefault', {
              language: LOCALE_NAMES[organizationLocale(defaultLocale)],
            })}
            className="sm:max-w-xs"
          />
          <p className="text-xs text-ink-faint">{t('appearance.languageHint')}</p>
        </div>
      </Panel>
      <Panel>
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-2 text-sm font-medium text-ink">{t('appearance.theme')}</legend>
          <div className="grid gap-2 sm:grid-cols-3">
            {THEMES.map((option) => {
              const Icon = ICONS[option];
              return (
                <label
                  key={option}
                  className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2.5 text-sm ${
                    theme === option
                      ? 'border-accent bg-accent/10 text-ink'
                      : 'border-line text-ink-muted hover:bg-hover'
                  }`}
                >
                  <input
                    type="radio"
                    name="theme"
                    value={option}
                    checked={theme === option}
                    onChange={() => void choose(option)}
                    className="sr-only"
                  />
                  <Icon aria-hidden size={16} />
                  {t(`appearance.themes.${option}`)}
                </label>
              );
            })}
          </div>
          <p className="text-xs text-ink-faint">{t('appearance.diagramsHint')}</p>
        </fieldset>
      </Panel>
    </section>
  );
}
