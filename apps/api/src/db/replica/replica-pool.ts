import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import type { Db } from '../client.js';
import { toPoolConfig } from '../pool-config.js';
import * as schema from '../schema.js';
import type { ReplicaHandle, ReplicaTarget } from './read-router.js';

/** A node-postgres pool on the read replica, in the primary's schema. */
export function connectReplica(
  target: ReplicaTarget,
  schemaName: string,
  log: (message: string) => void,
): ReplicaHandle {
  const pool = new pg.Pool({
    ...toPoolConfig({ ...target.connection, schema: schemaName }),
    // A dead replica must fail fast: the read then retries on the primary.
    connectionTimeoutMillis: 2000,
  });
  // Idle connections dropped by the replica must not crash the process.
  pool.on('error', (error) => log(`Read replica connection error: ${error.message}`));
  return {
    db: drizzle(pool, { schema }) as unknown as Db,
    sample: async () => {
      const { rows } = await pool.query<{ standby: boolean; replay_lsn: string | null }>(
        'select pg_is_in_recovery() as standby, pg_last_wal_replay_lsn()::text as replay_lsn',
      );
      return { standby: rows[0]!.standby, replayLsn: rows[0]!.replay_lsn };
    },
    close: () => pool.end(),
  };
}
