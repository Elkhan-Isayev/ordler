import type { DatabaseReplicaView, InviteResponse, ReplicaProbeResult } from '@ordler/shared';
import { eq, sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppContextDeps } from '../app-context.js';
import { SESSION_COOKIE } from '../auth/sessions.js';
import type { ReplicaConnection } from '../config/env.js';
import { rowsOf } from '../db/replica/read-router.js';
import { auditLog, databaseReplica } from '../db/schema.js';
import { cookieFrom, createTestApp, type TestApp } from '../test/app.js';
import { OWNER } from '../test/fixtures.js';

let t: TestApp;
afterEach(() => t.close());

const REPLICA = {
  host: 'reader.acme.test',
  port: 5432,
  database: 'ordler',
  user: 'reader',
  password: 'replica-secret',
  ssl: 'require',
};

let probed: ReplicaConnection[];
let probeResult: ReplicaProbeResult;

async function start(replica: AppContextDeps['replica'] = {}) {
  probed = [];
  probeResult = { ok: true, serverVersion: '18.1' };
  t = await createTestApp({
    replica: {
      probe: async (connection) => {
        probed.push(connection);
        return probeResult;
      },
      // The standby is the test database itself; its position is never behind.
      connect: () => ({
        db: t.database.db,
        sample: async () => ({ standby: true, replayLsn: 'FFFFFFFF/FFFFFFFF' }),
        close: async () => undefined,
      }),
      ...replica,
    },
  });
  const setup = await t.app.inject({
    method: 'POST',
    url: '/api/setup',
    payload: { companyName: 'Acme', defaultLocale: 'en', owner: OWNER },
  });
  return cookieFrom(setup.headers['set-cookie'], SESSION_COOKIE);
}

const call = (
  method: 'GET' | 'PUT' | 'POST',
  path: '' | '/test' | '/enabled',
  cookie: string,
  payload?: object,
) =>
  t.app.inject({
    method,
    url: `/api/admin/database/replica${path}`,
    headers: { cookie },
    ...(payload ? { payload } : {}),
  });

/** Signs in a second member holding the Organization Admin role. */
async function orgAdmin(owner: string): Promise<string> {
  const roles = (await t.app.inject({ url: '/api/admin/roles', headers: { cookie: owner } })).json<
    Array<{ id: string; key: string }>
  >();
  const invite = (
    await t.app.inject({
      method: 'POST',
      url: '/api/admin/members',
      headers: { cookie: owner },
      payload: {
        email: 'admin@acme.test',
        name: 'Admin',
        role: {
          roleId: roles.find((r) => r.key === 'org_admin')!.id,
          scope: { type: 'organization' },
        },
      },
    })
  ).json<InviteResponse>();
  const accepted = await t.app.inject({
    method: 'POST',
    url: '/api/invites/accept',
    payload: {
      token: invite.inviteUrl.split('/invite/')[1]!,
      name: 'Admin',
      password: 'admin-password-1',
    },
  });
  return cookieFrom(accepted.headers['set-cookie'], SESSION_COOKIE);
}

async function writePositions(): Promise<unknown[]> {
  return rowsOf(await t.database.db.execute(sql`select member_id from member_write_positions`));
}

describe('Admin → Database → Read replica', () => {
  it('is off and unconfigured by default', async () => {
    const owner = await start();
    expect((await call('GET', '', owner)).json<DatabaseReplicaView>()).toMatchObject({
      source: 'settings',
      configured: false,
      enabled: false,
      state: 'disabled',
      maxLagSeconds: 5,
    });
    expect(t.ctx.reads.enabled).toBe(false);
  });

  it('saves tested settings with the password sealed and never returned', async () => {
    const owner = await start();
    const saved = await call('PUT', '', owner, REPLICA);
    expect(saved.json()).toMatchObject({
      saved: true,
      replica: { configured: true, enabled: false, host: 'reader.acme.test', passwordSet: true },
    });
    expect(saved.body).not.toContain('replica-secret');
    expect(probed[0]).toMatchObject({ host: 'reader.acme.test', password: 'replica-secret' });

    const [row] = await t.database.db.select().from(databaseReplica);
    expect(row!.passwordEncrypted).toBeTruthy();
    expect(row!.passwordEncrypted).not.toContain('replica-secret');

    // An omitted password keeps the stored one.
    const withoutPassword = { ...REPLICA, password: undefined };
    await call('PUT', '', owner, { ...withoutPassword, host: 'reader-2.acme.test' });
    expect(probed[1]).toMatchObject({ host: 'reader-2.acme.test', password: 'replica-secret' });

    const audit = await t.database.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'database_replica.updated'));
    expect(audit).toHaveLength(2);
    expect(JSON.stringify(audit)).not.toContain('replica-secret');
  });

  it('does not save a server that fails the test', async () => {
    const owner = await start();
    probeResult = { ok: false, error: 'not_standby' };
    expect((await call('PUT', '', owner, REPLICA)).json()).toEqual({
      saved: false,
      error: 'not_standby',
    });
    expect(await t.database.db.select().from(databaseReplica)).toHaveLength(0);
  });

  it('tests a connection without saving it', async () => {
    const owner = await start();
    probeResult = { ok: false, error: 'schema_mismatch', detail: 'primary 38, replica 37' };
    const tested = await call('POST', '/test', owner, REPLICA);
    expect(tested.statusCode).toBe(200);
    expect(tested.json()).toEqual(probeResult);
    expect(await t.database.db.select().from(databaseReplica)).toHaveLength(0);
  });

  it('enables only saved settings that still pass the test', async () => {
    const owner = await start();
    expect((await call('PUT', '/enabled', owner, { enabled: true })).json()).toEqual({
      error: 'replica_not_configured',
    });
    await call('PUT', '', owner, REPLICA);
    probeResult = { ok: false, error: 'connection_failed' };
    expect((await call('PUT', '/enabled', owner, { enabled: true })).json()).toMatchObject({
      saved: false,
      error: 'connection_failed',
    });
    expect(t.ctx.reads.enabled).toBe(false);

    probeResult = { ok: true, serverVersion: '18.1' };
    const enabled = await call('PUT', '/enabled', owner, { enabled: true });
    expect(enabled.json()).toMatchObject({ saved: true, replica: { enabled: true } });
    // This instance switches at once, without waiting for its next check.
    expect(t.ctx.reads.enabled).toBe(true);

    await call('PUT', '/enabled', owner, { enabled: false });
    expect(t.ctx.reads.enabled).toBe(false);
    const actions = await t.database.db
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(sql`${auditLog.action} like 'database_replica.%abled'`);
    expect(actions.map((a) => a.action)).toEqual([
      'database_replica.enabled',
      'database_replica.disabled',
    ]);
  });

  it("records a member's write position only while the replica is enabled", async () => {
    const owner = await start();
    await call('PUT', '', owner, REPLICA);
    expect(await writePositions()).toHaveLength(0);
    await call('PUT', '/enabled', owner, { enabled: true });
    // Enabling is itself a write by the Owner, recorded before the response.
    expect(await writePositions()).toHaveLength(1);
  });

  it('shows settings from environment variables read-only', async () => {
    const owner = await start({
      env: {
        connection: {
          host: 'env-reader',
          port: 6432,
          user: 'r',
          password: 'env-secret',
          ssl: 'disable',
          poolMax: 5,
        },
        enabled: true,
        maxLagSeconds: 3,
        poolMax: 5,
      },
    });
    const view = await call('GET', '', owner);
    expect(view.json()).toMatchObject({
      source: 'env',
      configured: true,
      enabled: true,
      host: 'env-reader',
      port: 6432,
      passwordSet: true,
      maxLagSeconds: 3,
    });
    expect(view.body).not.toContain('env-secret');
    expect((await call('PUT', '', owner, REPLICA)).json()).toEqual({
      error: 'database_managed_by_env',
    });
    expect((await call('PUT', '/enabled', owner, { enabled: false })).json()).toEqual({
      error: 'database_managed_by_env',
    });
  });

  it('lets org admins view the replica but not test, change or switch it', async () => {
    const owner = await start();
    const admin = await orgAdmin(owner);
    expect((await call('GET', '', admin)).statusCode).toBe(200);
    expect((await call('POST', '/test', admin, REPLICA)).statusCode).toBe(403);
    expect((await call('PUT', '', admin, REPLICA)).statusCode).toBe(403);
    expect((await call('PUT', '/enabled', admin, { enabled: true })).statusCode).toBe(403);
    expect(probed).toHaveLength(0);
  });

  it('validates the settings', async () => {
    const owner = await start();
    const invalid = await call('PUT', '', owner, { ...REPLICA, ssl: 'verify-full' });
    expect(invalid.statusCode).toBe(400);
  });
});
