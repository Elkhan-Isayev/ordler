import type { ReplicaState } from '@ordler/shared';
import { sql } from 'drizzle-orm';
import { DomainError } from '../../auth/errors.js';
import type { ReplicaConnection } from '../../config/env.js';
import type { Db } from '../client.js';
import { hasReplayed } from './lsn.js';

/** An enabled replica; `key` changes whenever its connection settings change. */
export interface ReplicaTarget {
  key: string;
  connection: ReplicaConnection;
}

export interface ReplicaSample {
  /** pg_is_in_recovery(): a promoted or writable server must not serve reads. */
  standby: boolean;
  /** pg_last_wal_replay_lsn(); null before the standby replayed anything. */
  replayLsn: string | null;
}

export interface ReplicaHandle {
  db: Db;
  sample(): Promise<ReplicaSample>;
  close(): Promise<void>;
}

export interface ReadRouterDeps {
  primary: Db;
  /** The enabled replica, or undefined when none is configured or it is switched off. */
  settings(): Promise<ReplicaTarget | undefined>;
  connect(target: ReplicaTarget): ReplicaHandle;
  /** Reads fall back to the primary when the replica is further behind (DB_REPLICA_MAX_LAG_SECONDS). */
  maxLagSeconds: number;
  /** How often the replica's position is checked. */
  intervalMs?: number;
  now?: () => number;
  log?: (message: string) => void;
}

/** Callers opt in per read path; everything else reads the primary. */
export type ReadPreference = 'primary' | 'replica';

export interface ReplicaStatus {
  state: ReplicaState;
  lagSeconds: number | null;
  checkedAt: Date | null;
}

interface PrimarySample {
  lsn: string;
  at: number;
}

const DEFAULT_INTERVAL_MS = 1000;

/**
 * Sends opted-in reads to the read replica and everything else to the primary (ADR 0021).
 *
 * A read uses the replica only when it is a standby, no further behind than the lag limit,
 * and has replayed the member's last write, so members always see their own changes. Any
 * replica failure falls back to the primary: the replica never makes Ordler unavailable.
 */
export class ReadRouter {
  private handle: { key: string; replica: ReplicaHandle } | undefined;
  private state: ReplicaState = 'disabled';
  private lagSeconds: number | null = null;
  private checkedAt: number | null = null;
  private replayLsn: string | null = null;
  /** Primary WAL positions over time; the replica's lag is how old the newest one it replayed is. */
  private history: PrimarySample[] = [];
  /** Reads wait until writes made before the replica was switched on are surely replayed. */
  private routingFrom = Number.POSITIVE_INFINITY;
  private timer: ReturnType<typeof setInterval> | undefined;
  private ticking: Promise<void> | undefined;

  constructor(private readonly deps: ReadRouterDeps) {}

  get primary(): Db {
    return this.deps.primary;
  }

  private get now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private get intervalMs(): number {
    return this.deps.intervalMs ?? DEFAULT_INTERVAL_MS;
  }

  /** Whether writes must be recorded: true while a replica is switched on, healthy or not. */
  get enabled(): boolean {
    return this.handle !== undefined;
  }

  status(): ReplicaStatus {
    return {
      state: this.state,
      lagSeconds: this.lagSeconds,
      checkedAt: this.checkedAt === null ? null : new Date(this.checkedAt),
    };
  }

  start(): void {
    if (this.timer) return;
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), this.intervalMs);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.ticking;
    await this.disconnect();
  }

  /** Re-reads the settings and samples both servers; runs every interval. */
  refresh(): Promise<void> {
    // A slow replica must not pile up checks.
    this.ticking ??= this.tick().finally(() => (this.ticking = undefined));
    return this.ticking;
  }

  /**
   * Runs `read` on the replica when `preference` allows it and the replica is safe for this
   * member, otherwise on the primary. `read` must only query: permission checks stay outside
   * it, on the primary, so a revoked permission never survives replica lag.
   */
  async run<T>(
    memberId: string,
    preference: ReadPreference,
    read: (db: Db) => Promise<T>,
  ): Promise<T> {
    const replica = preference === 'replica' ? await this.replicaFor(memberId) : undefined;
    if (!replica) return read(this.primary);
    try {
      return await read(replica);
    } catch (error) {
      if (error instanceof DomainError) throw error;
      this.setState(
        'unreachable',
        `Read on the replica failed, using the primary: ${message(error)}`,
      );
      return read(this.primary);
    }
  }

  /** Remembers the primary's WAL position after a member's write (read-your-writes). */
  async recordWrite(memberId: string): Promise<void> {
    if (!this.enabled) return;
    await this.primary
      .execute(
        sql`
          insert into member_write_positions (member_id, lsn, updated_at)
          values (${memberId}, pg_current_wal_insert_lsn()::text, now())
          on conflict (member_id) do update set lsn = excluded.lsn, updated_at = excluded.updated_at`,
      )
      .catch((error: unknown) => {
        // A member removed meanwhile (foreign key) has no further reads to protect.
        if ((error as { code?: string }).code !== '23503') throw error;
      });
  }

  private async replicaFor(memberId: string): Promise<Db | undefined> {
    const { handle, replayLsn, checkedAt } = this;
    if (!handle || this.state !== 'connected' || !replayLsn || checkedAt === null) return undefined;
    const now = this.now;
    if (now < this.routingFrom) return undefined;
    // A stalled check proves nothing about the current lag.
    if (now - checkedAt > this.deps.maxLagSeconds * 1000 + 2 * this.intervalMs) return undefined;
    const fence = await this.lastWrite(memberId);
    if (fence && !hasReplayed(replayLsn, fence)) return undefined;
    return handle.replica.db;
  }

  private async lastWrite(memberId: string): Promise<string | undefined> {
    const result = await this.primary.execute(
      sql`select lsn from member_write_positions where member_id = ${memberId}`,
    );
    return rowsOf<{ lsn: string }>(result)[0]?.lsn;
  }

  private async tick(): Promise<void> {
    let target: ReplicaTarget | undefined;
    try {
      target = await this.deps.settings();
    } catch (error) {
      // The primary is unreachable too; keep the last known settings until it answers.
      this.deps.log?.(`Could not read the read replica settings: ${message(error)}`);
      return;
    }
    if (!target) {
      await this.disconnect();
      this.setState('disabled');
      return;
    }
    if (this.handle?.key !== target.key) {
      await this.disconnect();
      this.handle = { key: target.key, replica: this.deps.connect(target) };
      this.history = [];
      this.setState('connecting');
      // Writes made before any instance recorded positions are older than this, so a replica
      // within the lag limit has them; other instances notice the change within an interval.
      this.routingFrom = this.now + this.deps.maxLagSeconds * 1000 + 2 * this.intervalMs;
    }

    const handle = this.handle!;
    try {
      const primaryLsn = rowsOf<{ lsn: string }>(
        await this.primary.execute(sql`select pg_current_wal_lsn()::text as lsn`),
      )[0]!.lsn;
      this.history.push({ lsn: primaryLsn, at: this.now });
      const sample = await handle.replica.sample();
      if (this.handle !== handle) return;
      this.checkedAt = this.now;
      this.replayLsn = sample.replayLsn;
      if (!sample.standby) {
        this.lagSeconds = null;
        this.setState('not_standby', 'The read replica is not a standby; reads use the primary');
        return;
      }
      this.lagSeconds = this.lag(sample.replayLsn);
      this.trimHistory();
      if (this.lagSeconds !== null && this.lagSeconds <= this.deps.maxLagSeconds) {
        this.setState('connected', 'The read replica is serving reads');
      } else {
        this.setState(
          'lagging',
          `The read replica is more than ${this.deps.maxLagSeconds}s behind; reads use the primary`,
        );
      }
    } catch (error) {
      if (this.handle !== handle) return;
      this.checkedAt = this.now;
      this.lagSeconds = null;
      this.setState(
        'unreachable',
        `The read replica is unreachable; reads use the primary: ${message(error)}`,
      );
    }
  }

  /** Seconds since the primary was at the newest position the replica has replayed. */
  private lag(replayLsn: string | null): number | null {
    if (!replayLsn) return null;
    let caughtUpAt: number | undefined;
    for (const sample of this.history) {
      if (hasReplayed(replayLsn, sample.lsn)) caughtUpAt = sample.at;
    }
    return caughtUpAt === undefined ? null : Math.max(0, (this.now - caughtUpAt) / 1000);
  }

  private trimHistory(): void {
    // Older samples only matter for lag far beyond the limit, which reads the same as "lagging".
    const horizon = this.now - (this.deps.maxLagSeconds * 1000 + 10 * this.intervalMs);
    const keepFrom = this.history.findIndex((sample) => sample.at >= horizon);
    // Keep one older sample so a replica just past the horizon still has a measurable lag.
    if (keepFrom > 1) this.history = this.history.slice(keepFrom - 1);
  }

  private async disconnect(): Promise<void> {
    const old = this.handle;
    this.handle = undefined;
    this.replayLsn = null;
    this.lagSeconds = null;
    this.routingFrom = Number.POSITIVE_INFINITY;
    if (old) await old.replica.close().catch(() => undefined);
  }

  private setState(state: ReplicaState, logMessage?: string): void {
    if (state === this.state) return;
    this.state = state;
    if (logMessage) this.deps.log?.(logMessage);
  }
}

/** node-postgres returns `{ rows }`, PGlite through Drizzle may return the rows themselves. */
export function rowsOf<T>(result: unknown): T[] {
  return (Array.isArray(result) ? result : (result as { rows: unknown[] }).rows) as T[];
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
