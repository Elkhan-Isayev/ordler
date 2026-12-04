import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import {
  GenericContainer,
  Network,
  Wait,
  type StartedNetwork,
  type StartedTestContainer,
} from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ReplicaConnection } from '../../config/env.js';
import type { Db } from '../client.js';
import { createSchemaSql } from '../migrate.js';
import { toPoolConfig } from '../pool-config.js';
import * as schema from '../schema.js';
import { members } from '../schema.js';
import { ReadRouter, rowsOf, type ReplicaTarget } from './read-router.js';
import { connectReplica } from './replica-pool.js';
import { probeReplica, readSchemaVersion } from './replica-probe.js';

/**
 * A real PostgreSQL 18 primary with a streaming standby (ADR 0021): routing, read-your-writes,
 * lag and fallback against the servers Ordler meets in production.
 */
const IMAGE = 'postgres:18';
const PASSWORD = 'integration-secret';
const SCHEMA = 'ordler';
const MIGRATIONS = fileURLToPath(new URL('../../../drizzle', import.meta.url));
const MAX_LAG = 1;
const INTERVAL = 200;

let network: StartedNetwork;
let primaryContainer: StartedTestContainer;
let replicaContainer: StartedTestContainer;
let primaryPool: pg.Pool;
let primary: Db;
let replicaConnection: ReplicaConnection;
let router: ReadRouter;
let memberId: string;

function connection(container: StartedTestContainer): ReplicaConnection {
  return {
    host: container.getHost(),
    port: container.getMappedPort(5432),
    database: 'postgres',
    user: 'postgres',
    password: PASSWORD,
    ssl: 'disable',
    poolMax: 4,
  };
}

async function until(check: () => Promise<boolean> | boolean, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('Timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Which server answered: a standby is in recovery, the primary is not. */
const server = async (db: Db) =>
  rowsOf<{ standby: boolean }>(await db.execute(sql`select pg_is_in_recovery() as standby`))[0]!
    .standby
    ? 'replica'
    : 'primary';

async function onReplica(statement: string): Promise<void> {
  const client = new pg.Client(toPoolConfig({ ...replicaConnection, schema: SCHEMA }));
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}

beforeAll(async () => {
  network = await new Network().start();
  primaryContainer = await new GenericContainer(IMAGE)
    .withNetwork(network)
    .withNetworkAliases('primary')
    .withEnvironment({ POSTGRES_PASSWORD: PASSWORD })
    .withCopyContentToContainer([
      {
        // The standby streams WAL as the superuser; allow replication connections.
        content: 'echo "host replication all all scram-sha-256" >> "$PGDATA/pg_hba.conf"\n',
        target: '/docker-entrypoint-initdb.d/replication.sh',
      },
    ])
    .withCommand(['postgres', '-c', 'wal_level=replica', '-c', 'max_wal_senders=4'])
    .withExposedPorts(5432)
    .withWaitStrategy(Wait.forLogMessage(/database system is ready to accept connections/, 2))
    .start();

  primaryPool = new pg.Pool(toPoolConfig({ ...connection(primaryContainer), schema: SCHEMA }));
  primary = drizzle(primaryPool, { schema }) as unknown as Db;
  await primaryPool.query(createSchemaSql(SCHEMA));
  await migrate(drizzle(primaryPool), { migrationsFolder: MIGRATIONS, migrationsSchema: SCHEMA });
  const [member] = await primary
    .insert(members)
    .values({ email: 'dev@acme.test', name: 'Dev' })
    .returning({ id: members.id });
  memberId = member!.id;

  replicaContainer = await new GenericContainer(IMAGE)
    .withNetwork(network)
    .withEnvironment({ PGPASSWORD: PASSWORD })
    .withUser('postgres')
    .withEntrypoint(['bash', '-c'])
    .withCommand([
      'rm -rf "$PGDATA" && ' +
        'until pg_basebackup -h primary -U postgres -D "$PGDATA" -R -X stream; do sleep 1; done && ' +
        'chmod 700 "$PGDATA" && exec postgres -c hot_standby=on',
    ])
    .withExposedPorts(5432)
    .withWaitStrategy(Wait.forLogMessage(/ready to accept read-only connections/))
    .start();
  replicaConnection = connection(replicaContainer);

  const target: ReplicaTarget = { key: 'integration', connection: replicaConnection };
  router = new ReadRouter({
    primary,
    settings: async () => target,
    connect: (t) => connectReplica(t, SCHEMA, () => undefined),
    maxLagSeconds: MAX_LAG,
    intervalMs: INTERVAL,
  });
  router.start();
  await until(() => router.status().state === 'connected');
});

afterAll(async () => {
  await router?.stop();
  await primaryPool?.end();
  await replicaContainer?.stop();
  await primaryContainer?.stop();
  await network?.stop();
});

describe('read replica on a real streaming standby', () => {
  it('passes the replica test, and refuses the primary as a replica', async () => {
    const version = await readSchemaVersion(primaryPool, SCHEMA);
    expect(version.count).toBeGreaterThan(0);
    expect(await probeReplica(replicaConnection, SCHEMA, version)).toMatchObject({ ok: true });
    expect(await probeReplica(connection(primaryContainer), SCHEMA, version)).toEqual({
      ok: false,
      error: 'not_standby',
    });
    expect(
      await probeReplica(replicaConnection, SCHEMA, { ...version, count: version.count + 1 }),
    ).toMatchObject({ ok: false, error: 'schema_mismatch' });
  });

  it('sends opted-in reads to the standby and everything else to the primary', async () => {
    // Routing starts once writes from before the switch-on are surely replayed.
    await until(async () => (await router.run(memberId, 'replica', server)) === 'replica');
    expect(await router.run(memberId, 'primary', server)).toBe('primary');
  });

  it('cannot write through the replica connection: the standby refuses', async () => {
    const handle = connectReplica(
      { key: 'direct', connection: replicaConnection },
      SCHEMA,
      () => undefined,
    );
    try {
      await expect(handle.db.update(members).set({ name: 'Nope' })).rejects.toMatchObject({
        // read_only_sql_transaction
        cause: { code: '25006' },
      });
    } finally {
      await handle.close();
    }
  });

  it('shows a member their own write immediately', async () => {
    for (let i = 0; i < 20; i++) {
      await primary.update(members).set({ name: `Dev ${i}` });
      await router.recordWrite(memberId);
      const name = await router.run(memberId, 'replica', async (db) => {
        const [row] = await db.select({ name: members.name }).from(members);
        return row!.name;
      });
      expect(name).toBe(`Dev ${i}`);
    }
  });

  it('falls back to the primary while replay is paused past the lag limit', async () => {
    await until(() => router.status().state === 'connected');
    await onReplica('select pg_wal_replay_pause()');
    try {
      const deadline = Date.now() + (MAX_LAG + 2) * 1000;
      while (Date.now() < deadline) {
        await primary.update(members).set({ name: `Busy ${Date.now()}` });
        await new Promise((resolve) => setTimeout(resolve, INTERVAL));
      }
      await until(() => router.status().state === 'lagging');
      expect(router.status().lagSeconds).toBeGreaterThan(MAX_LAG);
      expect(await router.run(memberId, 'replica', server)).toBe('primary');
    } finally {
      await onReplica('select pg_wal_replay_resume()');
    }
    await until(() => router.status().state === 'connected');
  });

  it('keeps answering from the primary when the replica stops', async () => {
    await replicaContainer.stop();
    expect(await router.run(memberId, 'replica', server)).toBe('primary');
    await until(() => router.status().state === 'unreachable');
    expect(await router.run(memberId, 'replica', server)).toBe('primary');
  });
});
