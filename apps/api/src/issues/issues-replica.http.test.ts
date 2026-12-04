import type { InviteResponse, IssueSummary } from '@ordler/shared';
import { and, eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../auth/sessions.js';
import { rowsOf } from '../db/replica/read-router.js';
import { databaseReplica, issues, teamMemberships } from '../db/schema.js';
import { cookieFrom, createTestApp, type TestApp } from '../test/app.js';
import { OWNER } from '../test/fixtures.js';
import type { TestDatabase } from '../test/pglite.js';

/**
 * Opted-in issue reads with a read replica (ADR 0021). The replica is a copy of the primary
 * frozen at one moment, like a standby that stopped replaying.
 */
let t: TestApp;
let replica: TestDatabase | undefined;
let replayLsn: string;
let clock: number;
let owner: string;
let dev: { cookie: string; id: string };
let secretTeamId: string;

type Method = 'GET' | 'POST' | 'PATCH';

function call(method: Method, url: string, cookie?: string, payload?: object) {
  return t.app.inject({
    method,
    url,
    ...(cookie ? { headers: { cookie } } : {}),
    ...(payload ? { payload } : {}),
  });
}

async function primaryLsn(): Promise<string> {
  const result = await t.database.db.execute(sql`select pg_current_wal_insert_lsn()::text as lsn`);
  return rowsOf<{ lsn: string }>(result)[0]!.lsn;
}

const titles = (response: { json<T>(): T }) =>
  response.json<IssueSummary[]>().map((issue) => issue.title);

beforeEach(async () => {
  clock = Date.now();
  t = await createTestApp({
    now: () => new Date(clock),
    replica: {
      probe: async () => ({ ok: true, serverVersion: '18.1' }),
      connect: () => ({
        db: replica!.db,
        sample: async () => ({ standby: true, replayLsn }),
        close: async () => undefined,
      }),
    },
  });
  const setup = await call('POST', '/api/setup', undefined, {
    companyName: 'Acme',
    defaultLocale: 'en',
    owner: OWNER,
  });
  owner = cookieFrom(setup.headers['set-cookie'], SESSION_COOKIE);
  const departmentId = (await call('POST', '/api/admin/departments', owner, { name: 'IT' })).json<{
    id: string;
  }>().id;
  secretTeamId = (
    await call('POST', `/api/admin/departments/${departmentId}/teams`, owner, {
      name: 'Secret',
      key: 'SEC',
      isPrivate: true,
    })
  ).json<{ id: string }>().id;
  const memberRole = (await call('GET', '/api/admin/roles', owner))
    .json<Array<{ id: string; key: string }>>()
    .find((r) => r.key === 'member')!.id;
  const invite = (
    await call('POST', '/api/admin/members', owner, {
      email: 'dev@acme.test',
      name: 'Dev',
      role: { roleId: memberRole, scope: { type: 'team', id: secretTeamId } },
      teamIds: [secretTeamId],
    })
  ).json<InviteResponse>();
  const accepted = await call('POST', '/api/invites/accept', undefined, {
    token: invite.inviteUrl.split('/invite/')[1]!,
    name: 'Dev',
    password: 'dev-password-1',
  });
  dev = {
    cookie: cookieFrom(accepted.headers['set-cookie'], SESSION_COOKIE),
    id: invite.member.id,
  };
  await call('POST', '/api/teams/SEC/issues', owner, { title: 'Rotate keys' });

  // Enable the replica, then freeze it with everything written so far.
  await t.database.db.insert(databaseReplica).values({
    host: 'reader',
    port: 5432,
    database: 'ordler',
    username: 'reader',
    ssl: 'disable',
    enabled: true,
  });
  replica = await t.database.clone();
  replayLsn = await primaryLsn();
  await t.ctx.reads.refresh();
  // Past the wait for writes made before the replica was switched on.
  clock += 10_000;
  await t.ctx.reads.refresh();
  expect(t.ctx.reads.status().state).toBe('connected');
});

afterEach(async () => {
  await t.close();
  await replica?.close();
});

describe('issue reads with a read replica', () => {
  it('serves the board from the replica, where a slightly stale answer is acceptable', async () => {
    // Someone else's change the replica has not replayed yet.
    await t.database.db.update(issues).set({ title: 'Rotate all keys' });
    expect(titles(await call('GET', '/api/teams/SEC/issues', dev.cookie))).toEqual(['Rotate keys']);
    // Reads that did not opt in still see the primary.
    expect((await call('GET', '/api/issues/SEC-1', dev.cookie)).json()).toMatchObject({
      title: 'Rotate all keys',
    });
  });

  it('shows members their own change right after they save it', async () => {
    const saved = await call('PATCH', '/api/issues/SEC-1', dev.cookie, {
      title: 'Rotate keys now',
    });
    expect(saved.statusCode).toBe(200);
    expect(titles(await call('GET', '/api/teams/SEC/issues', dev.cookie))).toEqual([
      'Rotate keys now',
    ]);
    const found = await call('GET', '/api/search?q=now', dev.cookie);
    expect(found.json<{ issues: IssueSummary[] }>().issues.map((i) => i.title)).toEqual([
      'Rotate keys now',
    ]);
  });

  it('applies a revoked team membership at once, whatever the replica still holds', async () => {
    expect((await call('GET', '/api/teams/SEC/issues', dev.cookie)).statusCode).toBe(200);
    await t.database.db
      .delete(teamMemberships)
      .where(and(eq(teamMemberships.teamId, secretTeamId), eq(teamMemberships.memberId, dev.id)));

    expect((await call('GET', '/api/teams/SEC/issues', dev.cookie)).statusCode).toBe(404);
    expect((await call('GET', '/api/teams/SEC/triage', dev.cookie)).statusCode).toBe(404);
    const found = await call('GET', '/api/search?q=rotate', dev.cookie);
    expect(found.json<{ issues: IssueSummary[] }>().issues).toEqual([]);
  });

  it('answers from the primary without an error when the replica goes away', async () => {
    await replica!.close();
    replica = undefined;
    await t.database.db.update(issues).set({ title: 'Rotate all keys' });
    const list = await call('GET', '/api/teams/SEC/issues', dev.cookie);
    expect(list.statusCode).toBe(200);
    expect(titles(list)).toEqual(['Rotate all keys']);
  });
});
