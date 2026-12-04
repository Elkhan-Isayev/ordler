import { createHash } from 'node:crypto';
import type {
  DatabaseReplicaSettingsInput,
  DatabaseReplicaUpdateResult,
  DatabaseReplicaView,
  ReplicaProbeResult,
} from '@ordler/shared';
import { eq } from 'drizzle-orm';
import { writeAudit, type AuditActor } from '../audit/audit.js';
import { DomainError } from '../auth/errors.js';
import type { ReplicaConnection, ReplicaEnvConfig } from '../config/env.js';
import type { SecretBox } from '../crypto/secret-box.js';
import type { Db } from '../db/client.js';
import type { ReadRouter, ReplicaTarget } from '../db/replica/read-router.js';
import { databaseReplica } from '../db/schema.js';

const PASSWORD_AAD = 'database_replica:password';

export interface ReplicaSettingsDeps {
  db: Db;
  box: SecretBox;
  /** DB_REPLICA_* variables; a connection there makes this panel read-only. */
  env: ReplicaEnvConfig;
  /** Connects, checks for a PostgreSQL 18 standby with the primary's schema version. */
  probe: (connection: ReplicaConnection) => Promise<ReplicaProbeResult>;
  /** Resolved after construction: the router reads its settings from this service. */
  router: () => ReadRouter | undefined;
}

type Row = typeof databaseReplica.$inferSelect;

/**
 * Admin → Database → Read replica (ADR 0021). Settings live in the primary database, so every
 * app instance picks up a change within a second; the password is sealed with ENCRYPTION_KEY.
 * Saving and enabling both test the server first, so only a verified standby is ever used.
 */
export class ReplicaSettingsService {
  constructor(private readonly deps: ReplicaSettingsDeps) {}

  private get fromEnv(): boolean {
    return this.deps.env.connection !== undefined;
  }

  /** The replica reads may use, or undefined while none is configured and enabled. */
  async target(): Promise<ReplicaTarget | undefined> {
    const { env } = this.deps;
    if (env.connection) return env.enabled ? toTarget(env.connection) : undefined;
    const row = await this.row();
    return row?.enabled ? toTarget(this.connectionOf(row)) : undefined;
  }

  async view(): Promise<DatabaseReplicaView> {
    const { env } = this.deps;
    const status = this.deps.router()?.status() ?? {
      state: 'disabled' as const,
      lagSeconds: null,
      checkedAt: null,
    };
    const live = {
      maxLagSeconds: env.maxLagSeconds,
      state: status.state,
      lagSeconds: status.lagSeconds === null ? null : Math.round(status.lagSeconds * 10) / 10,
      checkedAt: status.checkedAt?.toISOString() ?? null,
    };
    if (env.connection) {
      return {
        source: 'env',
        configured: true,
        enabled: env.enabled,
        ...describe(env.connection),
        ...live,
      };
    }
    const row = await this.row();
    if (!row) {
      return {
        source: 'settings',
        configured: false,
        enabled: false,
        host: null,
        port: null,
        database: null,
        user: null,
        ssl: 'disable',
        passwordSet: false,
        ...live,
      };
    }
    return {
      source: 'settings',
      configured: true,
      enabled: row.enabled,
      host: row.host,
      port: row.port,
      database: row.database,
      user: row.username,
      ssl: row.ssl,
      passwordSet: row.passwordEncrypted !== null,
      ...live,
    };
  }

  /** "Test connection": checks the entered settings without saving them. */
  async test(input: DatabaseReplicaSettingsInput): Promise<ReplicaProbeResult> {
    return this.deps.probe(await this.withStoredPassword(input));
  }

  /** Saves verified settings; an enabled replica switches to them on every instance. */
  async save(
    input: DatabaseReplicaSettingsInput,
    actor: AuditActor & { id: string },
  ): Promise<DatabaseReplicaUpdateResult> {
    if (this.fromEnv) throw new DomainError('database_managed_by_env');
    const connection = await this.withStoredPassword(input);
    const result = await this.deps.probe(connection);
    if (!result.ok) return failure(result);

    const before = await this.view();
    const values = {
      host: input.host,
      port: input.port,
      database: input.database,
      username: input.user,
      passwordEncrypted: connection.password
        ? this.deps.box.encrypt(connection.password, PASSWORD_AAD)
        : null,
      ssl: input.ssl,
      sslCa: input.ssl === 'verify-full' ? (input.sslCa ?? null) : null,
      updatedAt: new Date(),
      updatedBy: actor.id,
    };
    await this.deps.db
      .insert(databaseReplica)
      .values({ id: 1, ...values })
      .onConflictDoUpdate({ target: databaseReplica.id, set: values });
    await this.afterChange();
    const after = await this.view();
    await writeAudit(this.deps.db, {
      actor,
      action: 'database_replica.updated',
      targetType: 'database_replica',
      before: summary(before),
      after: { ...summary(after), passwordChanged: input.password !== undefined },
    });
    return { saved: true, replica: after };
  }

  /** The toggle; enabling tests the saved server again, since it may have changed since. */
  async setEnabled(
    enabled: boolean,
    actor: AuditActor & { id: string },
  ): Promise<DatabaseReplicaUpdateResult> {
    if (this.fromEnv) throw new DomainError('database_managed_by_env');
    const row = await this.row();
    if (!row) throw new DomainError('replica_not_configured');
    if (enabled) {
      const result = await this.deps.probe(this.connectionOf(row));
      if (!result.ok) return failure(result);
    }
    await this.deps.db
      .update(databaseReplica)
      .set({ enabled, updatedAt: new Date(), updatedBy: actor.id })
      .where(eq(databaseReplica.id, 1));
    await this.afterChange();
    await writeAudit(this.deps.db, {
      actor,
      action: enabled ? 'database_replica.enabled' : 'database_replica.disabled',
      targetType: 'database_replica',
      before: { enabled: row.enabled },
      after: { enabled },
    });
    return { saved: true, replica: await this.view() };
  }

  private async afterChange(): Promise<void> {
    // This instance applies the change at once; the others on their next check.
    await this.deps.router()?.refresh();
  }

  private async row(): Promise<Row | undefined> {
    const [row] = await this.deps.db
      .select()
      .from(databaseReplica)
      .where(eq(databaseReplica.id, 1));
    return row;
  }

  private connectionOf(row: Row): ReplicaConnection {
    const password = row.passwordEncrypted
      ? this.deps.box.decrypt(row.passwordEncrypted, PASSWORD_AAD)
      : undefined;
    return {
      host: row.host,
      port: row.port,
      database: row.database,
      user: row.username,
      ...(password ? { password } : {}),
      ssl: row.ssl,
      ...(row.sslCa ? { sslCa: row.sslCa } : {}),
      poolMax: this.deps.env.poolMax,
    };
  }

  /** An omitted password keeps the saved one, like other write-only secrets. */
  private async withStoredPassword(
    input: DatabaseReplicaSettingsInput,
  ): Promise<ReplicaConnection> {
    let password = input.password;
    if (password === undefined) {
      const row = await this.row();
      password = row ? this.connectionOf(row).password : undefined;
    }
    return {
      host: input.host,
      port: input.port,
      database: input.database,
      user: input.user,
      ...(password ? { password } : {}),
      ssl: input.ssl,
      ...(input.sslCa ? { sslCa: input.sslCa } : {}),
      poolMax: this.deps.env.poolMax,
    };
  }
}

/** Identifies a connection without keeping its password in memory twice. */
function toTarget(connection: ReplicaConnection): ReplicaTarget {
  const key = createHash('sha256').update(JSON.stringify(connection)).digest('hex');
  return { key, connection };
}

function describe(connection: ReplicaConnection) {
  if (connection.connectionString) {
    try {
      const url = new URL(connection.connectionString);
      return {
        host: url.hostname || null,
        port: url.port ? Number(url.port) : 5432,
        database: decodeURIComponent(url.pathname.replace(/^\//, '')) || null,
        user: decodeURIComponent(url.username) || null,
        ssl: connection.ssl,
        passwordSet: url.password !== '',
      };
    } catch {
      return {
        host: null,
        port: null,
        database: null,
        user: null,
        ssl: connection.ssl,
        passwordSet: false,
      };
    }
  }
  return {
    host: connection.host ?? null,
    port: connection.port,
    database: connection.database ?? null,
    user: connection.user ?? null,
    ssl: connection.ssl,
    passwordSet: Boolean(connection.password),
  };
}

/** What the audit log keeps: settings and the switch, never live status or secrets. */
function summary(view: DatabaseReplicaView) {
  const { host, port, database, user, ssl, enabled, configured } = view;
  return { configured, enabled, host, port, database, user, ssl };
}

function failure(result: Extract<ReplicaProbeResult, { ok: false }>): DatabaseReplicaUpdateResult {
  return { saved: false, error: result.error, ...(result.detail ? { detail: result.detail } : {}) };
}
