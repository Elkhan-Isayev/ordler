import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DomainError } from '../../auth/errors.js';
import { createTestDatabase, type TestDatabase } from '../../test/pglite.js';
import type { Db } from '../client.js';
import { members } from '../schema.js';
import { ReadRouter, rowsOf, type ReplicaSample, type ReplicaTarget } from './read-router.js';

const TARGET: ReplicaTarget = {
  key: 'reader:5432',
  connection: { host: 'reader', port: 5432, ssl: 'disable', poolMax: 2 },
};
const MAX_LAG = 5;
const INTERVAL = 1000;
/** Routing starts this long after the replica is switched on. */
const GRACE = MAX_LAG * 1000 + 2 * INTERVAL;

let primary: TestDatabase;
let replicaDb: TestDatabase;
let clock: number;
let target: ReplicaTarget | undefined;
let sample: () => Promise<ReplicaSample>;
let closed: number;
let router: ReadRouter;
let alice: string;
let bob: string;

async function primaryLsn(): Promise<string> {
  const result = await primary.db.execute(sql`select pg_current_wal_insert_lsn()::text as lsn`);
  return rowsOf<{ lsn: string }>(result)[0]!.lsn;
}

/** A write on the primary that moves its WAL position forward. */
async function writeOnPrimary(): Promise<void> {
  await primary.db
    .update(members)
    .set({ name: `Renamed ${clock}` })
    .where(sql`true`);
}

/** The replica replays exactly up to the primary's current position. */
async function caughtUp(): Promise<void> {
  const lsn = await primaryLsn();
  sample = async () => ({ standby: true, replayLsn: lsn });
}

const usedDb = (db: Db) => Promise.resolve(db === primary.db ? 'primary' : 'replica');

async function advance(ms: number): Promise<void> {
  clock += ms;
  await router.refresh();
}

beforeEach(async () => {
  primary = await createTestDatabase();
  replicaDb = await createTestDatabase();
  clock = 1_000_000;
  target = TARGET;
  closed = 0;
  const [a, b] = await primary.db
    .insert(members)
    .values([
      { email: 'alice@acme.test', name: 'Alice' },
      { email: 'bob@acme.test', name: 'Bob' },
    ])
    .returning({ id: members.id });
  alice = a!.id;
  bob = b!.id;
  await caughtUp();
  router = new ReadRouter({
    primary: primary.db,
    settings: async () => target,
    connect: () => ({
      db: replicaDb.db,
      sample: () => sample(),
      close: async () => void closed++,
    }),
    maxLagSeconds: MAX_LAG,
    intervalMs: INTERVAL,
    now: () => clock,
  });
});

afterEach(async () => {
  await router.stop();
  await primary.close();
  await replicaDb.close();
});

describe('ReadRouter', () => {
  it('reads the primary and records nothing while no replica is enabled', async () => {
    target = undefined;
    await router.refresh();
    expect(router.status()).toMatchObject({ state: 'disabled' });
    expect(await router.run(alice, 'replica', usedDb)).toBe('primary');
    await router.recordWrite(alice);
    const rows = rowsOf(await primary.db.execute(sql`select * from member_write_positions`));
    expect(rows).toHaveLength(0);
  });

  it('serves opted-in reads from a caught-up standby once writes from before it are replayed', async () => {
    await router.refresh();
    // Writes made just before switching on were not recorded; wait out the lag limit.
    expect(await router.run(alice, 'replica', usedDb)).toBe('primary');
    await advance(GRACE);
    expect(router.status()).toMatchObject({ state: 'connected', lagSeconds: 0 });
    expect(await router.run(alice, 'replica', usedDb)).toBe('replica');
  });

  it('keeps reads that did not opt in on the primary', async () => {
    await router.refresh();
    await advance(GRACE);
    expect(await router.run(alice, 'primary', usedDb)).toBe('primary');
  });

  it("sends a member's reads to the primary until the replica replayed their last write", async () => {
    await router.refresh();
    await advance(GRACE);
    await writeOnPrimary();
    await router.recordWrite(alice);
    await advance(INTERVAL);
    // The replica is within the lag limit, but has not replayed Alice's write yet.
    expect(router.status().state).toBe('connected');
    expect(await router.run(alice, 'replica', usedDb)).toBe('primary');
    // Bob did not write, so a slightly stale answer is acceptable for him.
    expect(await router.run(bob, 'replica', usedDb)).toBe('replica');

    await caughtUp();
    await advance(INTERVAL);
    expect(await router.run(alice, 'replica', usedDb)).toBe('replica');
  });

  it('falls back to the primary when the replica lags past the limit, and back again', async () => {
    await router.refresh();
    await advance(GRACE);
    // The replica stops replaying while the primary keeps writing.
    for (let i = 0; i < MAX_LAG + 2; i++) {
      await writeOnPrimary();
      await advance(INTERVAL);
    }
    expect(router.status().state).toBe('lagging');
    expect(router.status().lagSeconds).toBeGreaterThan(MAX_LAG);
    expect(await router.run(bob, 'replica', usedDb)).toBe('primary');

    await caughtUp();
    await advance(INTERVAL);
    expect(router.status()).toMatchObject({ state: 'connected', lagSeconds: 0 });
    expect(await router.run(bob, 'replica', usedDb)).toBe('replica');
  });

  it('never reads from a server that is not a standby', async () => {
    sample = async () => ({ standby: false, replayLsn: null });
    await router.refresh();
    await advance(GRACE);
    expect(router.status()).toMatchObject({ state: 'not_standby', lagSeconds: null });
    expect(await router.run(bob, 'replica', usedDb)).toBe('primary');
  });

  it('falls back to the primary when the replica is unreachable', async () => {
    const log = vi.fn();
    router = new ReadRouter({
      primary: primary.db,
      settings: async () => TARGET,
      connect: () => ({
        db: replicaDb.db,
        sample: () => Promise.reject(new Error('connect ECONNREFUSED')),
        close: async () => undefined,
      }),
      maxLagSeconds: MAX_LAG,
      now: () => clock,
      log,
    });
    await advance(GRACE);
    expect(router.status().state).toBe('unreachable');
    expect(log).toHaveBeenCalledWith(expect.stringContaining('ECONNREFUSED'));
    expect(await router.run(bob, 'replica', usedDb)).toBe('primary');
  });

  it('retries a failed replica read on the primary without an error for the user', async () => {
    await router.refresh();
    await advance(GRACE);
    const read = vi.fn(async (db: Db) => {
      if (db === replicaDb.db)
        throw new Error('terminating connection due to conflict with recovery');
      return 'primary';
    });
    expect(await router.run(bob, 'replica', read)).toBe('primary');
    expect(read).toHaveBeenCalledTimes(2);
    expect(router.status().state).toBe('unreachable');
    // Until the next check says otherwise, reads stay on the primary.
    expect(await router.run(bob, 'replica', usedDb)).toBe('primary');
  });

  it('passes business errors through instead of retrying them', async () => {
    await router.refresh();
    await advance(GRACE);
    const read = vi.fn(async () => {
      throw new DomainError('not_found');
    });
    await expect(router.run(bob, 'replica', read)).rejects.toThrow(DomainError);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('stops using the replica when its check stalls', async () => {
    await router.refresh();
    await advance(GRACE);
    clock += MAX_LAG * 1000 + 3 * INTERVAL;
    expect(await router.run(bob, 'replica', usedDb)).toBe('primary');
  });

  it('disconnects when switched off and waits again when switched back on', async () => {
    await router.refresh();
    await advance(GRACE);
    target = undefined;
    await advance(INTERVAL);
    expect(closed).toBe(1);
    expect(router.enabled).toBe(false);
    expect(router.status().state).toBe('disabled');

    target = { ...TARGET, key: 'other:5432' };
    await advance(INTERVAL);
    expect(await router.run(bob, 'replica', usedDb)).toBe('primary');
    await advance(GRACE);
    expect(await router.run(bob, 'replica', usedDb)).toBe('replica');
  });
});
