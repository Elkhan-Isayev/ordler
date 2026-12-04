import { resolveLocale } from '@ordler/shared';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { AuthGate } from './auth/AuthGate.js';
import { createI18n } from './i18n/index.js';
import { browserLanguages, storedLocale } from './i18n/language.js';
import { applyTheme, storedTheme } from './theme/theme.js';
// Bundled, so on-prem installs never fetch fonts from the internet.
import '@fontsource-variable/inter';
import './styles.css';

// Before the first render, so a dark-theme member never sees a light flash.
applyTheme(storedTheme());

// A language picked earlier on this device shows from the first paint, sign-in page included.
const browserLocale = resolveLocale({
  userPreference: storedLocale(),
  acceptLanguage: browserLanguages(),
});
const i18n = await createI18n(browserLocale);
document.documentElement.lang = browserLocale;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <I18nextProvider i18n={i18n}>
      <AuthGate browserLocale={browserLocale} />
    </I18nextProvider>
  </StrictMode>,
);
