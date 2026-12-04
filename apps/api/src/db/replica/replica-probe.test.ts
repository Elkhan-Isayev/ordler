import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ReplicaConnection } from '../../config/env.js';
import type { ProbeClient } from '../probe.js';
import { probeReplica, readSchemaVersion } from './replica-probe.js';

const CONNECTION: ReplicaConnection = {
  host: 'reader.acme.test',
  port: 5432,
  database: 'ordler',
  user: 'reader',
  ssl: 'disable',
  poolMax: 5,
};

let pglite: PGlite;

/**
 * Runs the probe's real SQL on PostgreSQL 18 (PGlite). PGlite is never a standby, so
 * `standby: true` stands in for pg_is_in_recovery() on a streaming replica.
 */
function client({
  standby = false,
  ...overrides
}: Partial<ProbeClient> & { standby?: boolean } = {}) {
  const probe: ProbeClient = {
    connect: async () => undefined,
    query: async (sql, params) => {
      const text = standby ? sql.replace('pg_is_in_recovery()', 'true') : sql;
      const result = await pglite.query<Record<string, unknown>>(text, params as unknown[]);
      return { rows: result.rows };
    },
    end: async () => undefined,
    ...overrides,
  };
  return () => probe;
}

beforeEach(async () => {
  pglite = new PGlite();
  await pglite.exec(`create schema ordler;
    create table ordler.__drizzle_migrations (id serial primary key, hash text, created_at bigint);
    insert into ordler.__drizzle_migrations (hash, created_at) values ('a', 100), ('b', 200);`);
});
afterEach(() => pglite.close());

const PRIMARY = { count: 2, latest: 200 };

describe('probeReplica', () => {
  it('accepts a PostgreSQL 18 standby with the primary schema version', async () => {
    const result = await probeReplica(CONNECTION, 'ordler', PRIMARY, client({ standby: true }));
    expect(result).toMatchObject({ ok: true });
    expect(result.ok && result.serverVersion).toMatch(/^18/);
  });

  it('refuses a writable server, which is not a standby', async () => {
    expect(await probeReplica(CONNECTION, 'ordler', PRIMARY, client())).toEqual({
      ok: false,
      error: 'not_standby',
    });
  });

  it('refuses a standby with another schema version', async () => {
    const behind = { count: 3, latest: 300 };
    expect(
      await probeReplica(CONNECTION, 'ordler', behind, client({ standby: true })),
    ).toMatchObject({ ok: false, error: 'schema_mismatch' });
  });

  it('refuses servers older than PostgreSQL 18', async () => {
    const old = client({
      query: async () => ({ rows: [{ num: 170002, version: '17.2', standby: true }] }),
    });
    expect(await probeReplica(CONNECTION, 'ordler', PRIMARY, old)).toEqual({
      ok: false,
      error: 'postgres_too_old',
      detail: 'PostgreSQL 17.2',
    });
  });

  it('classifies connection failures', async () => {
    const refused = client({
      connect: async () => {
        throw Object.assign(new Error('password authentication failed'), { code: '28P01' });
      },
    });
    expect(await probeReplica(CONNECTION, 'ordler', PRIMARY, refused)).toMatchObject({
      ok: false,
      error: 'authentication_failed',
    });
  });
});

describe('readSchemaVersion', () => {
  it('counts applied migrations and is empty before the first one', async () => {
    const db = { query: (sql: string, params?: unknown[]) => pglite.query(sql, params) };
    expect(await readSchemaVersion(db as never, 'ordler')).toEqual(PRIMARY);
    expect(await readSchemaVersion(db as never, 'missing')).toEqual({ count: 0, latest: 0 });
  });
});
