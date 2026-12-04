import type {
  DatabaseReplicaSettingsInput,
  DatabaseReplicaUpdateResult,
  DatabaseReplicaView,
  ReplicaProbeResult,
} from '@ordler/shared';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api/client.js';
import { errorKey } from '../auth/errors.js';
import { FormError } from '../auth/form.js';
import { DatabaseFields, readDatabaseForm } from '../database/DatabaseFields.js';
import { buttonClass, clearSecretField, ghostButtonClass, Panel } from './common.js';

/** How often the status and lag refresh while the section is open. */
const STATUS_REFRESH_MS = 5000;

/**
 * Admin → Database → Read replica (ADR 0021): an optional standby for read-only queries.
 * Admins see its status and lag; Owners test, save and switch it, unless DB_REPLICA_* set it.
 */
export function ReplicaSection({ canEdit }: { canEdit: boolean }) {
  const { t } = useTranslation();
  const [replica, setReplica] = useState<DatabaseReplicaView>();
  const [error, setError] = useState<string>();
  const [outcome, setOutcome] = useState<ReplicaProbeResult | { saved: true }>();
  const [busy, setBusy] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  const reload = useCallback(async () => {
    try {
      setReplica(await api.databaseReplica());
    } catch (failure) {
      setError(t(errorKey(failure)));
    }
  }, [t]);

  useEffect(() => {
    void reload();
    const timer = setInterval(() => void reload(), STATUS_REFRESH_MS);
    return () => clearInterval(timer);
  }, [reload]);

  async function run(action: () => Promise<void>) {
    setError(undefined);
    setOutcome(undefined);
    setBusy(true);
    try {
      await action();
    } catch (failure) {
      setError(t(errorKey(failure)));
    } finally {
      setBusy(false);
    }
  }

  function applyResult(result: DatabaseReplicaUpdateResult) {
    if (result.saved) {
      setReplica(result.replica);
      setOutcome({ saved: true });
    } else {
      setOutcome({
        ok: false,
        error: result.error,
        ...(result.detail ? { detail: result.detail } : {}),
      });
    }
  }

  function readForm(): DatabaseReplicaSettingsInput {
    // A replica holds the primary's schema; the form has no schema field.
    const { host, port, database, user, password, ssl, sslCa } = readDatabaseForm(
      new FormData(formRef.current!),
    );
    return {
      host,
      port,
      database,
      user,
      ssl,
      ...(password ? { password } : {}),
      ...(sslCa ? { sslCa } : {}),
    };
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    void run(async () => {
      const result = await api.updateDatabaseReplica(readForm());
      if (result.saved) clearSecretField(form, 'password');
      applyResult(result);
    });
  }

  function test() {
    if (!formRef.current?.reportValidity()) return;
    void run(async () => setOutcome(await api.testDatabaseReplica(readForm())));
  }

  function toggle(enabled: boolean) {
    void run(async () => applyResult(await api.enableDatabaseReplica(enabled)));
  }

  const editable = canEdit && replica?.source === 'settings';
  const rows: Array<[string, string]> = replica?.configured
    ? [
        [t('database.host'), replica.host ?? '—'],
        [t('database.port'), replica.port ? String(replica.port) : '—'],
        [t('database.name'), replica.database ?? '—'],
        [t('database.user'), replica.user ?? '—'],
        [t('database.ssl'), t(`database.ssl_${replica.ssl.replace('-', '_')}`)],
      ]
    : [];

  return (
    <Panel>
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-semibold text-ink">{t('admin.database.replica.title')}</h3>
        <p className="text-xs text-ink-muted">{t('admin.database.replica.subtitle')}</p>
      </div>
      <FormError message={error} />
      {replica && (
        <>
          <dl className="grid grid-cols-[10rem_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-ink-muted">{t('admin.database.replica.status')}</dt>
            <dd className="text-ink" data-testid="replica-state">
              {t(`admin.database.replica.state_${replica.state}`)}
            </dd>
            {replica.lagSeconds !== null && (
              <>
                <dt className="text-ink-muted">{t('admin.database.replica.lag')}</dt>
                <dd className="text-ink">
                  {t('admin.database.replica.lagValue', {
                    seconds: replica.lagSeconds,
                    limit: replica.maxLagSeconds,
                  })}
                </dd>
              </>
            )}
            {rows.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-ink-muted">{label}</dt>
                <dd className="font-mono text-ink break-all">{value}</dd>
              </div>
            ))}
          </dl>
          {replica.source === 'env' ? (
            <p className="text-xs text-ink-faint">{t('admin.database.replica.fromEnv')}</p>
          ) : (
            !replica.configured && (
              <p className="text-xs text-ink-faint">{t('admin.database.replica.notConfigured')}</p>
            )
          )}

          {editable && (
            <>
              <label className="flex items-start gap-2 text-sm text-ink">
                <input
                  type="checkbox"
                  role="switch"
                  checked={replica.enabled}
                  disabled={busy || !replica.configured}
                  onChange={(event) => toggle(event.target.checked)}
                  aria-describedby="replica-enable-hint"
                  className="mt-0.5"
                />
                <span className="flex flex-col">
                  {t('admin.database.replica.enable')}
                  <span id="replica-enable-hint" className="text-xs text-ink-faint">
                    {t('admin.database.replica.enableHint')}
                  </span>
                </span>
              </label>
              <form
                ref={formRef}
                onSubmit={save}
                aria-label={t('admin.database.replica.settings')}
                className="flex flex-col gap-3"
              >
                <DatabaseFields
                  // Remount with the saved values after a save from another tab or instance.
                  key={`${replica.host}:${replica.port}`}
                  defaults={{
                    host: replica.host,
                    port: replica.port,
                    database: replica.database,
                    user: replica.user,
                    ssl: replica.ssl,
                  }}
                  passwordSet={replica.passwordSet}
                  withSchema={false}
                />
                <ReplicaOutcome outcome={outcome} />
                <div className="flex gap-2">
                  <button type="button" onClick={test} disabled={busy} className={ghostButtonClass}>
                    {t('database.test')}
                  </button>
                  <button type="submit" disabled={busy} className={buttonClass}>
                    {t('admin.auth.save')}
                  </button>
                </div>
              </form>
            </>
          )}
        </>
      )}
    </Panel>
  );
}

function ReplicaOutcome({
  outcome,
}: {
  outcome: ReplicaProbeResult | { saved: true } | undefined;
}) {
  const { t } = useTranslation();
  if (!outcome) return null;
  if ('saved' in outcome || outcome.ok) {
    return (
      <p role="status" className="text-xs text-ink-muted">
        {'saved' in outcome
          ? t('admin.database.replica.saved')
          : t('admin.database.replica.testOk', { version: outcome.serverVersion })}
      </p>
    );
  }
  return (
    <div role="alert" className="flex flex-col gap-1 text-xs">
      <span className="text-red-600">{t(`database.errors.${outcome.error}`)}</span>
      {outcome.detail && (
        <code className="rounded bg-hover p-2 font-mono break-all text-ink">{outcome.detail}</code>
      )}
    </div>
  );
}
