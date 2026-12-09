import {
  isOAuthStrategy,
  PASSWORD_MIN_LENGTH,
  type MeResponse,
  type OAuthStrategyKind,
  type PublicStrategy,
} from '@ordler/shared';
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, oauthStartUrl } from '../api/client.js';
import { errorKey } from './errors.js';
import { Card, FormError, PrimaryButton, TextField } from './form.js';
import { StrategyIcon } from './provider-icons.js';

/**
 * `/invite/<token>`: the invitee signs in with any enabled provider (SPEC §8.1), or chooses a
 * name and password when password sign-in is on, and lands in the workspace.
 */
export function AcceptInvitePage({
  token,
  onAccepted,
}: {
  token: string;
  onAccepted: (me: MeResponse) => void;
}) {
  const { t } = useTranslation();
  const [invite, setInvite] = useState<{ email: string; companyName: string } | null>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [strategies, setStrategies] = useState<PublicStrategy[]>();

  useEffect(() => {
    api
      .peekInvite(token)
      .then(setInvite)
      .catch(() => setInvite(null));
    // Without the list the password form still works, as before.
    api
      .strategies()
      .then(setStrategies)
      .catch(() => setStrategies([]));
  }, [token]);

  if (invite === undefined)
    return (
      <Card title="Ordler" subtitle={t('auth.loading')}>
        {null}
      </Card>
    );
  if (invite === null)
    return (
      <Card title="Ordler" subtitle={t('invite.invalid')}>
        {/* An expired link does not stop provider sign-in: the invitee can still use it there. */}
        <a href="/" className="text-sm text-accent hover:underline">
          {t('invite.toSignIn')}
        </a>
      </Card>
    );

  const providers = (strategies ?? []).filter(
    (s): s is PublicStrategy & { kind: OAuthStrategyKind } => isOAuthStrategy(s.kind),
  );
  // A password is pointless when password sign-in is off and a provider can sign them in.
  const withPassword = providers.length === 0 || strategies!.some((s) => s.kind === 'local');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const password = String(form.get('password'));
    if (password.length < PASSWORD_MIN_LENGTH) return setError(t('errors.password_too_short'));
    if (password !== String(form.get('passwordConfirm')))
      return setError(t('errors.password_mismatch'));
    setBusy(true);
    setError(undefined);
    try {
      onAccepted(
        await api.acceptInvite({ token, name: String(form.get('name')).trim(), password }),
      );
    } catch (failure) {
      setError(t(errorKey(failure)));
      setBusy(false);
    }
  }

  return (
    <Card
      title={t('invite.title', { company: invite.companyName })}
      subtitle={t(withPassword ? 'invite.subtitle' : 'invite.subtitleProvider', {
        email: invite.email,
      })}
    >
      {providers.length > 0 && (
        <div className="flex flex-col gap-2">
          {providers.map((strategy) => (
            <a
              key={strategy.kind}
              href={oauthStartUrl(strategy.kind)}
              className="flex h-10 w-full items-center justify-center gap-2.5 rounded-md border border-line bg-card px-3 text-sm font-medium text-ink hover:bg-hover"
            >
              <StrategyIcon kind={strategy.kind} className="shrink-0 text-ink-muted" />
              <span>{strategy.displayName ?? t(`auth.${strategy.kind}`)}</span>
            </a>
          ))}
          <p className="text-xs text-ink-muted">
            {t('invite.providerHint', { email: invite.email })}
          </p>
        </div>
      )}
      {providers.length > 0 && withPassword && (
        <p className="text-center text-xs text-ink-faint">{t('invite.orPassword')}</p>
      )}
      {withPassword && (
        <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
          <TextField label={t('invite.name')} name="name" required autoComplete="name" />
          <TextField
            label={t('invite.password')}
            name="password"
            type="password"
            required
            autoComplete="new-password"
            hint={t('setup.passwordHint', { min: PASSWORD_MIN_LENGTH })}
          />
          <TextField
            label={t('invite.passwordConfirm')}
            name="passwordConfirm"
            type="password"
            required
            autoComplete="new-password"
          />
          <FormError message={error} />
          <PrimaryButton type="submit" disabled={busy}>
            {t('invite.submit')}
          </PrimaryButton>
        </form>
      )}
    </Card>
  );
}
