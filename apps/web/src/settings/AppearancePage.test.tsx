import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ME, mockApi } from '../test/api-mock.js';
import { renderWithI18n } from '../test/render.js';
import { applyTheme } from '../theme/theme.js';
import { AppearancePage } from './AppearancePage.js';

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
  applyTheme('system');
});

const saved = () => ({
  'PATCH /api/me/preferences': (body: unknown) => ({
    json: { ...ME, member: { ...ME.member, ...(body as object) } },
  }),
});

describe('AppearancePage', () => {
  it('switches the theme at once and saves it for the member', async () => {
    const calls = mockApi({
      'PATCH /api/me/preferences': (body) => ({
        json: { ...ME, member: { ...ME.member, ...(body as object) } },
      }),
    });
    await renderWithI18n(<AppearancePage />);
    expect(screen.getByRole('radio', { name: 'System' })).toBeChecked();

    await userEvent.click(screen.getByRole('radio', { name: 'Dark' }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(screen.getByRole('radio', { name: 'Dark' })).toBeChecked();
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'PATCH',
        path: '/api/me/preferences',
        body: { theme: 'dark' },
      }),
    );
  });

  it('goes back to the previous theme when saving fails', async () => {
    applyTheme('light');
    mockApi({
      'PATCH /api/me/preferences': () => ({ status: 400, json: { error: 'validation_failed' } }),
    });
    await renderWithI18n(<AppearancePage />);
    await userEvent.click(screen.getByRole('radio', { name: 'Dark' }));
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Light' })).toBeChecked());
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('switches the language at once and saves it for the member', async () => {
    const calls = mockApi(saved());
    await renderWithI18n(<AppearancePage defaultLocale="ru" />);
    const picker = screen.getByRole('combobox', { name: 'Language' });
    expect(picker).toHaveValue('');
    expect(
      within(picker).getByRole('option', { name: 'Organization default (Русский)' }),
    ).toBeInTheDocument();

    await userEvent.selectOptions(picker, 'Deutsch');
    expect(
      await screen.findByRole('heading', { name: 'Sprache und Darstellung' }),
    ).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('de');
    expect(window.localStorage.getItem('ordler.locale')).toBe('de');
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'PATCH',
        path: '/api/me/preferences',
        body: { locale: 'de' },
      }),
    );
  });

  it('goes back to the organization language when the member picks the default', async () => {
    window.localStorage.setItem('ordler.locale', 'de');
    const calls = mockApi(saved());
    await renderWithI18n(<AppearancePage defaultLocale="az" />, 'de');
    const picker = screen.getByRole('combobox', { name: 'Sprache (Language)' });
    expect(picker).toHaveValue('de');

    await userEvent.selectOptions(picker, 'Standard der Organisation (Azərbaycanca)');
    expect(await screen.findByRole('heading', { name: 'Dil və görünüş' })).toBeInTheDocument();
    expect(window.localStorage.getItem('ordler.locale')).toBeNull();
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'PATCH',
        path: '/api/me/preferences',
        body: { locale: null },
      }),
    );
  });

  it('goes back to the previous language when saving fails', async () => {
    mockApi({
      'PATCH /api/me/preferences': () => ({ status: 400, json: { error: 'validation_failed' } }),
    });
    await renderWithI18n(<AppearancePage defaultLocale="en" />);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Language' }), 'Русский');
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Language' })).toHaveValue(''));
    expect(document.documentElement.lang).toBe('en');
    expect(window.localStorage.getItem('ordler.locale')).toBeNull();
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });
});
