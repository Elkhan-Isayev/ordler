import type { DatabaseReplicaView } from '@ordler/shared';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi } from '../test/api-mock.js';
import { renderWithI18n } from '../test/render.js';
import { ReplicaSection } from './ReplicaSection.js';

afterEach(() => vi.unstubAllGlobals());

const NONE: DatabaseReplicaView = {
  source: 'settings',
  configured: false,
  enabled: false,
  host: null,
  port: null,
  database: null,
  user: null,
  ssl: 'disable',
  passwordSet: false,
  maxLagSeconds: 5,
  state: 'disabled',
  lagSeconds: null,
  checkedAt: null,
};

const SAVED: DatabaseReplicaView = {
  ...NONE,
  configured: true,
  host: 'reader.acme.test',
  port: 5432,
  database: 'ordler',
  user: 'reader',
  ssl: 'require',
  passwordSet: true,
};

const GET = 'GET /api/admin/database/replica';

describe('ReplicaSection', () => {
  it('shows admins the status and lag without the settings form', async () => {
    mockApi({
      [GET]: () => ({ json: { ...SAVED, enabled: true, state: 'connected', lagSeconds: 0.4 } }),
    });
    await renderWithI18n(<ReplicaSection canEdit={false} />);
    expect(await screen.findByText('Connected, serving reads')).toBeInTheDocument();
    expect(screen.getByText('0.4 s (limit 5 s)')).toBeInTheDocument();
    expect(screen.getByText('reader.acme.test')).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Read replica settings' })).not.toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });

  it('shows settings from environment variables read-only', async () => {
    mockApi({ [GET]: () => ({ json: { ...SAVED, source: 'env', state: 'lagging' } }) });
    await renderWithI18n(<ReplicaSection canEdit />);
    expect(await screen.findByText(/DB_REPLICA_\*/)).toBeInTheDocument();
    expect(screen.getByText(/Behind the primary/)).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Read replica settings' })).not.toBeInTheDocument();
  });

  it('tests a connection and explains why a server cannot be the replica', async () => {
    const calls = mockApi({
      [GET]: () => ({ json: NONE }),
      'POST /api/admin/database/replica/test': () => ({
        json: { ok: false, error: 'not_standby' },
      }),
    });
    await renderWithI18n(<ReplicaSection canEdit />);
    const form = await screen.findByRole('form', { name: 'Read replica settings' });
    // A replica has no schema of its own.
    expect(within(form).queryByLabelText('Schema')).not.toBeInTheDocument();
    await userEvent.type(within(form).getByLabelText('Host'), 'reader.acme.test');
    await userEvent.click(within(form).getByRole('button', { name: 'Test connection' }));

    expect(await within(form).findByRole('alert')).toHaveTextContent('not at a primary');
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({
      host: 'reader.acme.test',
      port: 5432,
      database: 'ordler',
      user: 'ordler',
      ssl: 'disable',
    });
  });

  it('saves settings, keeping the stored password when the field is empty', async () => {
    const calls = mockApi({
      [GET]: () => ({ json: SAVED }),
      'PUT /api/admin/database/replica': () => ({ json: { saved: true, replica: SAVED } }),
    });
    await renderWithI18n(<ReplicaSection canEdit />);
    const form = await screen.findByRole('form', { name: 'Read replica settings' });
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect(await within(form).findByRole('status')).toHaveTextContent('Saved.');
    const body = calls.find((c) => c.method === 'PUT')!.body;
    expect(body).toMatchObject({ host: 'reader.acme.test', ssl: 'require' });
    expect(body).not.toHaveProperty('password');
    expect(body).not.toHaveProperty('schema');
  });

  it('enables the replica only once settings are saved', async () => {
    mockApi({ [GET]: () => ({ json: NONE }) });
    await renderWithI18n(<ReplicaSection canEdit />);
    expect(await screen.findByRole('switch', { name: /Enable read replica/ })).toBeDisabled();
  });

  it('switches the replica on, and shows why the server was refused', async () => {
    let enable = {
      saved: true,
      replica: { ...SAVED, enabled: true, state: 'connecting' },
    } as object;
    const calls = mockApi({
      [GET]: () => ({ json: SAVED }),
      'PUT /api/admin/database/replica/enabled': () => ({ json: enable }),
    });
    await renderWithI18n(<ReplicaSection canEdit />);
    const toggle = await screen.findByRole('switch', { name: /Enable read replica/ });
    await userEvent.click(toggle);
    expect(await screen.findByText('Connecting…')).toBeInTheDocument();
    expect(toggle).toBeChecked();
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ enabled: true });

    enable = { saved: false, error: 'schema_mismatch', detail: 'primary 38, replica 37' };
    await userEvent.click(toggle);
    expect(await screen.findByRole('alert')).toHaveTextContent('different schema version');
    expect(screen.getByText('primary 38, replica 37')).toBeInTheDocument();
  });
});
