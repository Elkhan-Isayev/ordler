import { SUPPORTED_LOCALES, type Locale } from '@ordler/shared';
import { useTranslation } from 'react-i18next';
import { LOCALE_NAMES } from './index.js';

/**
 * Language picker. Names are endonyms, so a member who cannot read the current language
 * still finds their own; `defaultLabel` adds an "organization default" choice (value null).
 */
export function LanguageSelect({
  id,
  value,
  onChange,
  defaultLabel,
  className = '',
}: {
  id: string;
  value: Locale | null;
  onChange: (locale: Locale | null) => void;
  defaultLabel?: string;
  className?: string;
}) {
  const { t } = useTranslation();
  const label = t('settings.language');
  return (
    <select
      id={id}
      // English is kept beside the translation, so "Language" can be found from any UI language.
      aria-label={label === 'Language' ? label : `${label} (Language)`}
      value={value ?? ''}
      onChange={(event) => onChange((event.target.value || null) as Locale | null)}
      className={`rounded-md border border-line bg-card px-3 py-2 text-sm text-ink ${className}`}
    >
      {defaultLabel !== undefined && <option value="">{defaultLabel}</option>}
      {SUPPORTED_LOCALES.map((code) => (
        <option key={code} value={code}>
          {LOCALE_NAMES[code]}
        </option>
      ))}
    </select>
  );
}
