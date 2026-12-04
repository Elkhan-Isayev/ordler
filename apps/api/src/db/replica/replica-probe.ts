import type { ReplicaProbeResult } from '@ordler/shared';
import pg from 'pg';
import type { ReplicaConnection } from '../../config/env.js';
import { toPoolConfig } from '../pool-config.js';
import { classify, MIN_SERVER_VERSION_NUM, type ProbeClient } from '../probe.js';

export type ReplicaClientFactory = (connection: ReplicaConnection, schema: string) => ProbeClient;

/** Applied migrations: equal on a standby that replays the primary it claims to follow. */
export interface SchemaVersion {
  count: number;
  latest: number;
}

const pgClient: ReplicaClientFactory = (connection, schema) =>
  new pg.Client({ ...toPoolConfig({ ...connection, schema }), connectionTimeoutMillis: 10_000 });

/** Reads the schema version from any server holding Ordler's migrations table. */
export async function readSchemaVersion(
  db: Pick<ProbeClient, 'query'>,
  schema: string,
): Promise<SchemaVersion> {
  const table = `"${schema.replaceAll('"', '""')}"."__drizzle_migrations"`;
  const exists = await db.query('select to_regclass($1) as name', [table]);
  if (!exists.rows[0]?.name) return { count: 0, latest: 0 };
  const { rows } = await db.query(
    `select count(*)::int as count, coalesce(max(created_at), 0)::text as latest from ${table}`,
  );
  return { count: Number(rows[0]?.count ?? 0), latest: Number(rows[0]?.latest ?? 0) };
}

/**
 * What "Test connection" promises before the replica can be enabled (ADR 0021): it answers,
 * runs PostgreSQL 18+, really is a standby, and has the primary's schema version.
 */
export async function probeReplica(
  connection: ReplicaConnection,
  schema: string,
  primary: SchemaVersion,
  createClient: ReplicaClientFactory = pgClient,
): Promise<ReplicaProbeResult> {
  const client = createClient(connection, schema);
  try {
    await client.connect();
  } catch (error) {
    const code = classify(error);
    // classify() never reports privileges for a failed connect; keep the replica's error list.
    return {
      ok: false,
      error: code === 'insufficient_privileges' ? 'connection_failed' : code,
      detail: message(error),
    };
  }
  try {
    const { rows } = await client.query(
      `select current_setting('server_version_num')::int as num,
              current_setting('server_version') as version,
              pg_is_in_recovery() as standby`,
    );
    const row = rows[0] ?? {};
    const version = String(row.version ?? '');
    if (Number(row.num) < MIN_SERVER_VERSION_NUM) {
      return { ok: false, error: 'postgres_too_old', detail: `PostgreSQL ${version}` };
    }
    // A writable server would let reads and writes diverge; only a real standby qualifies.
    if (row.standby !== true) return { ok: false, error: 'not_standby' };
    const replica = await readSchemaVersion(client, schema);
    if (replica.count !== primary.count || replica.latest !== primary.latest) {
      return {
        ok: false,
        error: 'schema_mismatch',
        detail: `primary ${primary.count} migrations, replica ${replica.count}`,
      };
    }
    return { ok: true, serverVersion: version };
  } catch (error) {
    return { ok: false, error: 'connection_failed', detail: message(error) };
  } finally {
    await client.end().catch(() => undefined);
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
