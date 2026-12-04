import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from './sessions.js';
import { OWNER } from '../test/fixtures.js';
import { cookieFrom, createTestApp, TEST_BASE_URL, type TestApp } from '../test/app.js';
import { members, roleAssignments } from '../db/schema.js';
import { systemRoleId } from '../setup/system-roles.js';

let t: TestApp;

const SETUP_BODY = {
  companyName: 'Acme',
  defaultLocale: 'ru',
  owner: { name: OWNER.name, email: OWNER.email, password: OWNER.password },
};

async function inject(options: {
  method: 'GET' | 'POST' | 'PATCH';
  url: string;
  payload?: unknown;
  cookie?: string;
  origin?: string;
}) {
  return t.app.inject({
    method: options.method,
    url: options.url,
    ...(options.payload !== undefined ? { payload: options.payload as object } : {}),
    headers: {
      ...(options.cookie ? { cookie: options.cookie } : {}),
      ...(options.origin ? { origin: options.origin } : {}),
    },
  });
}

async function setupOwner(): Promise<string> {
  const response = await inject({ method: 'POST', url: '/api/setup', payload: SETUP_BODY });
  expect(response.statusCode).toBe(201);
  return cookieFrom(response.headers['set-cookie'], SESSION_COOKIE);
}

beforeEach(async () => {
  t = await createTestApp();
});
afterEach(() => t.close());

describe('setup wizard', () => {
  it('reports that setup is required, completes it and signs the Owner in', async () => {
    expect((await inject({ method: 'GET', url: '/api/setup/status' })).json()).toEqual({
      setupRequired: true,
    });
    const response = await inject({ method: 'POST', url: '/api/setup', payload: SETUP_BODY });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({
      member: { name: OWNER.name, email: OWNER.email },
      workspace: { companyName: 'Acme', defaultLocale: 'ru' },
      departments: [],
    });
    const cookie = response.headers['set-cookie'] as string;
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect((await inject({ method: 'GET', url: '/api/setup/status' })).json()).toEqual({
      setupRequired: false,
    });
  });

  it('cannot run twice', async () => {
    await setupOwner();
    const again = await inject({ method: 'POST', url: '/api/setup', payload: SETUP_BODY });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ error: 'setup_completed' });
  });

  it('validates the payload', async () => {
    const response = await inject({
      method: 'POST',
      url: '/api/setup',
      payload: { ...SETUP_BODY, owner: { ...SETUP_BODY.owner, password: 'short' } },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      error: 'validation_failed',
      issues: [{ path: 'owner.password', message: 'password_too_short' }],
    });
  });
});

describe('sessions and /api/me', () => {
  it('stores the theme preference for the signed-in member only', async () => {
    const cookie = await setupOwner();
    const me = async () => (await inject({ method: 'GET', url: '/api/me', cookie })).json();
    expect((await me()).member.theme).toBe('system');

    const dark = await inject({
      method: 'PATCH',
      url: '/api/me/preferences',
      cookie,
      payload: { theme: 'dark' },
    });
    expect(dark.statusCode).toBe(200);
    expect(dark.json().member.theme).toBe('dark');
    expect((await me()).member.theme).toBe('dark');

    await inject({
      method: 'PATCH',
      url: '/api/me/preferences',
      cookie,
      payload: { theme: 'system' },
    });
    expect((await me()).member.theme).toBe('system');
  });

  it('stores the language preference without touching the theme', async () => {
    const cookie = await setupOwner();
    const me = async () => (await inject({ method: 'GET', url: '/api/me', cookie })).json();
    const patch = (payload: object) =>
      inject({ method: 'PATCH', url: '/api/me/preferences', cookie, payload });
    await patch({ theme: 'dark' });

    const az = await patch({ locale: 'az' });
    expect(az.statusCode).toBe(200);
    expect(az.json().member).toMatchObject({ locale: 'az', theme: 'dark' });
    expect((await me()).member.locale).toBe('az');

    await patch({ theme: 'light' });
    expect((await me()).member).toMatchObject({ locale: 'az', theme: 'light' });

    // null hands the choice back to the organization's default language.
    await patch({ locale: null });
    expect((await me()).member.locale).toBeNull();
  });

  it('rejects unsupported languages and empty preference changes', async () => {
    const cookie = await setupOwner();
    const patch = (payload: object) =>
      inject({ method: 'PATCH', url: '/api/me/preferences', cookie, payload });
    expect((await patch({ locale: 'fr' })).statusCode).toBe(400);
    expect((await patch({})).statusCode).toBe(400);
    const anonymous = await inject({
      method: 'PATCH',
      url: '/api/me/preferences',
      payload: { locale: 'ru' },
    });
    expect(anonymous.statusCode).toBe(401);
  });

  it('rejects unknown themes and anonymous preference changes', async () => {
    const cookie = await setupOwner();
    const invalid = await inject({
      method: 'PATCH',
      url: '/api/me/preferences',
      cookie,
      payload: { theme: 'sepia' },
    });
    expect(invalid.statusCode).toBe(400);
    const anonymous = await inject({
      method: 'PATCH',
      url: '/api/me/preferences',
      payload: { theme: 'dark' },
    });
    expect(anonymous.statusCode).toBe(401);
  });

  it('requires a session', async () => {
    expect((await inject({ method: 'GET', url: '/api/me' })).statusCode).toBe(401);
    const bogus = await inject({ method: 'GET', url: '/api/me', cookie: `${SESSION_COOKIE}=nope` });
    expect(bogus.statusCode).toBe(401);
  });

  it('returns the signed-in member and ends on sign-out', async () => {
    const cookie = await setupOwner();
    expect((await inject({ method: 'GET', url: '/api/me', cookie })).statusCode).toBe(200);
    const out = await inject({ method: 'POST', url: '/api/auth/sign-out', cookie });
    expect(out.statusCode).toBe(204);
    expect(out.headers['set-cookie']).toContain('Max-Age=0');
    expect((await inject({ method: 'GET', url: '/api/me', cookie })).statusCode).toBe(401);
  });
});

describe('password sign-in', () => {
  beforeEach(setupOwner);

  it('lists only usable strategies', async () => {
    expect((await inject({ method: 'GET', url: '/api/auth/strategies' })).json()).toEqual([
      { kind: 'local', displayName: null },
    ]);
  });

  it('signs in and sets a session cookie', async () => {
    const response = await inject({
      method: 'POST',
      url: '/api/auth/password',
      payload: { email: OWNER.email, password: OWNER.password },
    });
    expect(response.statusCode).toBe(200);
    const cookie = cookieFrom(response.headers['set-cookie'], SESSION_COOKIE);
    expect((await inject({ method: 'GET', url: '/api/me', cookie })).statusCode).toBe(200);
  });

  it('rejects wrong passwords with a generic error', async () => {
    const response = await inject({
      method: 'POST',
      url: '/api/auth/password',
      payload: { email: OWNER.email, password: 'wrong-password' },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: 'invalid_credentials' });
  });

  it('rate-limits repeated attempts', async () => {
    const attempt = () =>
      inject({
        method: 'POST',
        url: '/api/auth/password',
        payload: { email: OWNER.email, password: 'wrong-password' },
      });
    for (let i = 0; i < 10; i += 1) expect((await attempt()).statusCode).toBe(401);
    const blocked = await attempt();
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json()).toEqual({ error: 'rate_limited' });
  });

  it('rejects cross-site form posts', async () => {
    const response = await inject({
      method: 'POST',
      url: '/api/auth/password',
      payload: { email: OWNER.email, password: OWNER.password },
      origin: 'https://evil.example',
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: 'forbidden_origin' });
    const sameOrigin = await inject({
      method: 'POST',
      url: '/api/auth/password',
      payload: { email: OWNER.email, password: OWNER.password },
      origin: TEST_BASE_URL,
    });
    expect(sameOrigin.statusCode).toBe(200);
  });
});

describe('email OTP over HTTP', () => {
  it('requests and verifies a code', async () => {
    const ownerCookie = await setupOwner();
    const enable = await inject({
      method: 'PATCH',
      url: '/api/admin/auth/strategies/email_otp',
      payload: { enabled: true },
      cookie: ownerCookie,
    });
    expect(enable.statusCode).toBe(200);

    const requested = await inject({
      method: 'POST',
      url: '/api/auth/otp/request',
      payload: { email: OWNER.email },
    });
    expect(requested.statusCode).toBe(202);
    const code = /(\d{6})/.exec(t.mailer.sent[0]!.subject)![1]!;
    expect(t.mailer.sent[0]!.subject).toContain('код входа');

    const unknown = await inject({
      method: 'POST',
      url: '/api/auth/otp/request',
      payload: { email: 'nobody@acme.test' },
    });
    expect(unknown.statusCode).toBe(202);
    expect(t.mailer.sent).toHaveLength(1);

    const verified = await inject({
      method: 'POST',
      url: '/api/auth/otp/verify',
      payload: { email: OWNER.email, code },
    });
    expect(verified.statusCode).toBe(200);
    expect(verified.headers['set-cookie']).toContain(`${SESSION_COOKIE}=`);
  });

  it('is refused while the strategy is disabled', async () => {
    await setupOwner();
    const response = await inject({
      method: 'POST',
      url: '/api/auth/otp/request',
      payload: { email: OWNER.email },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: 'strategy_disabled' });
  });
});

describe('admin authentication settings', () => {
  it('lists strategies without secret values', async () => {
    const cookie = await setupOwner();
    await inject({
      method: 'PATCH',
      url: '/api/admin/auth/strategies/google',
      payload: { config: { clientId: 'cid' }, secrets: { clientSecret: 'very-secret' } },
      cookie,
    });
    const response = await inject({ method: 'GET', url: '/api/admin/auth/strategies', cookie });
    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain('very-secret');
    expect(response.json()).toContainEqual(
      expect.objectContaining({
        kind: 'google',
        hasClientSecret: true,
        callbackUrl: `${TEST_BASE_URL}/api/auth/google/callback`,
      }),
    );
  });

  it('forbids members without auth.manage', async () => {
    await setupOwner();
    const [member] = await t.database.db
      .insert(members)
      .values({ email: 'member@acme.test', name: 'Member', status: 'active' })
      .returning({ id: members.id });
    await t.database.db.insert(roleAssignments).values({
      memberId: member!.id,
      roleId: (await systemRoleId(t.database.db, 'member'))!,
      scopeType: 'organization',
      scopeId: null,
    });
    const { token } = await t.ctx.sessions.create(member!.id, 'local');
    const cookie = `${SESSION_COOKIE}=${token}`;
    expect(
      (await inject({ method: 'GET', url: '/api/admin/auth/strategies', cookie })).statusCode,
    ).toBe(403);
    expect(
      (
        await inject({
          method: 'PATCH',
          url: '/api/admin/auth/strategies/local',
          payload: { enabled: false },
          cookie,
        })
      ).statusCode,
    ).toBe(403);
  });

  it('refuses to lock the admin out', async () => {
    const cookie = await setupOwner();
    const response = await inject({
      method: 'PATCH',
      url: '/api/admin/auth/strategies/local',
      payload: { enabled: false },
      cookie,
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: 'lockout_prevented' });
  });

  it('returns 404 for unknown strategies', async () => {
    const cookie = await setupOwner();
    expect(
      (
        await inject({
          method: 'PATCH',
          url: '/api/admin/auth/strategies/ldap',
          payload: {},
          cookie,
        })
      ).statusCode,
    ).toBe(404);
  });
});

describe('Google sign-in redirects', () => {
  it('redirects to Google with a state cookie', async () => {
    const cookie = await setupOwner();
    await inject({
      method: 'PATCH',
      url: '/api/admin/auth/strategies/google',
      payload: { enabled: true, config: { clientId: 'cid' }, secrets: { clientSecret: 's' } },
      cookie,
    });
    const response = await inject({ method: 'GET', url: '/api/auth/google/start' });
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toMatch(/^https:\/\/accounts\.google\.com\//);
    expect(response.headers['set-cookie']).toContain('Path=/api/auth/google');
  });

  it('sends errors back to the sign-in page', async () => {
    await setupOwner();
    const start = await inject({ method: 'GET', url: '/api/auth/google/start' });
    expect(start.statusCode).toBe(302);
    expect(start.headers.location).toBe(`${TEST_BASE_URL}/?auth_error=strategy_disabled`);
  });
});

describe('Microsoft and OIDC sign-in redirects', () => {
  const tenant = 'company.onmicrosoft.com';
  const issuer = `https://login.microsoftonline.com/${tenant}/v2.0`;

  beforeEach(async () => {
    await t.close();
    t = await createTestApp({
      oidcFetch: async (url) =>
        url === `${issuer}/.well-known/openid-configuration`
          ? Response.json({
              issuer: 'https://login.microsoftonline.com/0000-tenant-guid/v2.0',
              authorization_endpoint: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`,
              token_endpoint: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
              jwks_uri: 'https://login.microsoftonline.com/common/discovery/v2.0/keys',
            })
          : new Response('not found', { status: 404 }),
    });
  });

  it('redirects to the tenant with a state cookie scoped to Microsoft', async () => {
    const cookie = await setupOwner();
    const patch = await inject({
      method: 'PATCH',
      url: '/api/admin/auth/strategies/microsoft',
      payload: {
        enabled: true,
        config: { clientId: 'cid', tenantId: tenant },
        secrets: { clientSecret: 's' },
      },
      cookie,
    });
    expect(patch.statusCode).toBe(200);
    const response = await inject({ method: 'GET', url: '/api/auth/microsoft/start' });
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toMatch(
      /^https:\/\/login\.microsoftonline\.com\/company\.onmicrosoft\.com\/oauth2\/v2\.0\/authorize\?/,
    );
    expect(response.headers['set-cookie']).toContain('Path=/api/auth/microsoft');

    const strategies = await inject({ method: 'GET', url: '/api/auth/strategies' });
    expect(strategies.json()).toContainEqual({ kind: 'microsoft', displayName: null });
  });

  it('rejects a multi-tenant endpoint as the tenant', async () => {
    const cookie = await setupOwner();
    const response = await inject({
      method: 'PATCH',
      url: '/api/admin/auth/strategies/microsoft',
      payload: { config: { tenantId: 'common' } },
      cookie,
    });
    expect(response.statusCode).toBe(400);
  });

  it('shows the callback URL and sends a disabled provider back with an error', async () => {
    const cookie = await setupOwner();
    const list = await inject({ method: 'GET', url: '/api/admin/auth/strategies', cookie });
    expect(list.json()).toContainEqual(
      expect.objectContaining({
        kind: 'oidc',
        callbackUrl: `${TEST_BASE_URL}/api/auth/oidc/callback`,
      }),
    );
    const start = await inject({ method: 'GET', url: '/api/auth/oidc/start' });
    expect(start.headers.location).toBe(`${TEST_BASE_URL}/?auth_error=strategy_disabled`);
  });
});
