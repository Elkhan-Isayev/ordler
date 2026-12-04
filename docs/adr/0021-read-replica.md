# ADR 0021 — Optional read replica for read-only queries

- Status: Accepted
- Date: 2026-12-05

## Context

Most of Ordler's traffic is reads: boards, lists, search, the wiki, REST `GET` and MCP read
tools. Many companies already run PostgreSQL with a standby (RDS read replicas, Aurora reader
endpoints, Patroni, CloudNativePG), but `DATABASE_URL` / `DB_*` name one database, so every
read lands on the primary. PostgreSQL stays the only required service (ADR 0002): the replica
must be optional, off by default, and must never make Ordler unavailable or show stale
permissions.

## Decision

**One optional standby, used per read path, never for writes.** A `ReadRouter`
(`apps/api/src/db/replica/read-router.ts`) owns a second node-postgres pool on the replica.
Services keep the primary as their database; a read path opts in by calling
`reads.run(memberId, 'replica', db => …)`. Everything else, including every write,
transaction, migration, advisory lock, `FOR UPDATE` / `SKIP LOCKED` query and the realtime
`LISTEN`/`NOTIFY` bus, stays on the primary. Writes through the replica pool would fail anyway:
a standby refuses them.

**First read paths:** a team's issues (board and list), triage and issue search, from the web
app (`GET /api/teams/:key/issues`, `/triage`, `/search`), the REST API (`GET
/api/v1/teams/:key/issues`, `/search`) and the MCP `list_team_issues` and `search` tools. Internal
callers of the same methods (cycles, projects) still read the primary. More paths opt in the
same way once each is checked against the rules below.

**Permission checks always read the primary.** An opted-in method checks access first (team
visibility, roles, membership) on the primary, then runs only the data query on the replica,
filtered by the IDs the primary allowed. A revoked permission therefore takes effect at once,
whatever the replica still holds. Data inside the allowed scope may be up to the lag limit old.

**Read-your-writes by WAL position.** After a member's state-changing request succeeds (web
`POST`/`PUT`/`PATCH`/`DELETE`, REST non-`GET`, MCP write tools), Ordler stores
`pg_current_wal_insert_lsn()` in `member_write_positions` before the response leaves. Their
reads use the replica only once its `pg_last_wal_replay_lsn()` has passed that position;
otherwise they go to the primary. The position lives in the primary database, not in memory, so
it holds across app replicas and needs no sticky sessions. We chose this over "primary for N
seconds after a write" because it is exact: reads return to the replica as soon as it has
caught up, and a slow replica never shows a member a stale copy of their own change. The cost
is one small upsert per write request and one primary-key lookup per routed read, both only
while a replica is enabled.

**Lag is measured against the primary, not the replica's own clock.** Every second each app
instance samples the primary's `pg_current_wal_lsn()` and the replica's replay position. The
lag is the age of the newest primary sample the replica has replayed. Unlike
`now() - pg_last_xact_replay_timestamp()`, this stays correct when the primary is idle and when
the replica silently stops receiving WAL.

**Fallback.** Reads go to the primary while the replica is unreachable, not a standby
(`pg_is_in_recovery()` false), further behind than `DB_REPLICA_MAX_LAG_SECONDS` (default 5 s),
or when its last check is older than the limit. A failed query on the replica is retried on the
primary in the same request. State changes are logged. `/readyz` checks only the primary: a
broken replica never takes app instances out of service.

**Switching on.** After a replica is enabled (or its settings change), routing starts only
after the lag limit plus two check intervals, so writes made before any instance started
recording positions are surely replayed.

**Configuration.** `DATABASE_REPLICA_URL` or `DB_REPLICA_HOST`, `DB_REPLICA_PORT`,
`DB_REPLICA_NAME`, `DB_REPLICA_USER`, `DB_REPLICA_PASS`, `DB_REPLICA_SSL`, `DB_REPLICA_SSL_CA`
(secrets also as `*_FILE`), `DB_REPLICA_POOL_MAX` (defaults to `DB_POOL_MAX`),
`DB_REPLICA_ENABLED` (default `false`) and `DB_REPLICA_MAX_LAG_SECONDS`. Without these
variables, Owners configure the replica in **Administration → Database → Read replica**. Those
settings live in the primary database (`database_replica`, password sealed with
`ENCRYPTION_KEY`), not in the data volume, so every app instance picks up a change within a
second, without a restart. Saving and enabling both test the server: it must answer, run
PostgreSQL 18+, be a standby, and hold the primary's schema version (same applied migrations).
Changes are audited without the password; the API never returns it. Environment variables make
the panel read-only.

## Consequences

- With no replica configured, nothing changes: no extra queries, no extra writes.
- Opted-in reads may be up to the lag limit stale for data other members changed; members always
  see their own changes and never see data they lost access to.
- A replica adds its own pool per app instance (`DB_REPLICA_POOL_MAX`).
- Only one replica endpoint; load-balancing across readers is left to the provider (RDS/Aurora
  reader endpoints, PgBouncer, a Kubernetes service).
- Each new read path must keep permission checks outside the replica query; reviews check this.
- Integration tests run a real PostgreSQL 18 primary with a streaming standby through
  Testcontainers (`pnpm --filter @ordler/api test:int`, a separate CI job).

## Not in scope

Multi-primary or sharding, writing to the replica, running migrations against it, and
load-balancing across several replicas.
