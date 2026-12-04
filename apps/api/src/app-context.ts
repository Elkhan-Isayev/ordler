import {
  DEFAULT_ATTACHMENT_MAX_MB,
  DEFAULT_SOURCE_URL,
  type ReplicaProbeResult,
} from '@ordler/shared';
import type { JWTVerifyGetKey } from 'jose';
import { GoogleAuthService, type FetchFn } from './auth/google.js';
import { OidcAuthService } from './auth/oidc.js';
import { EmailInService } from './email-in/email-in.service.js';
import type { MailboxConnector } from './email-in/mailbox.js';
import { DEFAULT_OTP_POLICY, OtpService, type OtpPolicy } from './auth/otp.js';
import { PasswordAuthService } from './auth/password-auth.js';
import { RateLimiter } from './auth/rate-limiter.js';
import { SessionService, type Clock } from './auth/sessions.js';
import { StrategyService } from './auth/strategies.js';
import type { Argon2Params } from './crypto/password.js';
import {
  DEFAULT_RELEASE_REPOSITORY,
  type ReplicaConnection,
  type ReplicaEnvConfig,
  type SmtpConfig,
} from './config/env.js';
import { SecretBox } from './crypto/secret-box.js';
import type { Db } from './db/client.js';
import { ReadRouter, type ReplicaHandle, type ReplicaTarget } from './db/replica/read-router.js';
import type { ReadinessCheck } from './health/health.controller.js';
import {
  DatabaseSettingsService,
  type DatabaseSettingsDeps,
} from './install/database-settings.service.js';
import { ReplicaSettingsService } from './install/replica-settings.service.js';
import { AttachmentService } from './attachments/attachment.service.js';
import { IssueService } from './issues/issue.service.js';
import { RequestService } from './requests/request.service.js';
import { RequestTypeService } from './requests/request-types.service.js';
import { NotificationService } from './notifications/notification.service.js';
import { TokenService } from './tokens/token.service.js';
import { AuditService } from './audit/audit.service.js';
import { RolesService } from './members/roles.service.js';
import { LabelService } from './issues/label.service.js';
import { WorkflowService } from './issues/workflow.service.js';
import { CycleService } from './cycles/cycle.service.js';
import { ViewService } from './views/view.service.js';
import { WhiteboardService } from './whiteboards/whiteboard.service.js';
import { WikiAccess } from './wiki/wiki-access.js';
import { WikiGraphService } from './wiki/wiki-graph.service.js';
import { WikiImportService } from './wiki/wiki-import.service.js';
import { WikiService } from './wiki/wiki.service.js';
import { ProjectService } from './projects/project.service.js';
import { InitiativeService } from './projects/initiative.service.js';
import { ImportService } from './imports/import.service.js';
import { WebhookService, type WebhookFetch } from './webhooks/webhook.service.js';
import { SlaService } from './sla/sla.service.js';
import { DelegationService } from './approvals/delegation.service.js';
import { sourceFactory, type SourceFactory } from './imports/sources/index.js';
import type { HttpFetch } from './imports/sources/types.js';
import type { Notifier } from './notifications/notifier.js';
import { SlackService, type FetchFn as SlackFetchFn } from './notifications/slack.service.js';
import { OAuthService } from './oauth/oauth.service.js';
import { SlackApi, type SlackHttp } from './slack/slack-api.js';
import { SlackAppService } from './slack/slack-app.service.js';
import { GithubApi, type GithubHttp } from './github/github-api.js';
import { GithubService } from './github/github.service.js';
import { TeamAccess } from './issues/team-access.js';
import { MailService } from './mail/mail.service.js';
import { LocalEventBus, type EventBus } from './realtime/event-bus.js';
import { RealtimeHub } from './realtime/realtime.gateway.js';
import { smtpTransport, type TransportFactory } from './mail/mailer.js';
import { AdminMembersService } from './members/admin-members.service.js';
import { OrgService } from './org/org.service.js';
import { DbAccessContext } from './rbac/db-access-context.js';
import type { AccessContextSource } from './rbac/permission.guard.js';
import { SetupService } from './setup/setup.service.js';
import type { FetchFn as UpdateFetchFn } from './updates/github.js';
import { UpdateService } from './updates/update.service.js';

const FIFTEEN_MINUTES = 15 * 60_000;

/** Everything request handlers need, built once at startup (and per test). */
export interface AppContext {
  db: Db;
  baseUrl: string;
  secureCookies: boolean;
  sessionTtlMs: number;
  readiness: ReadinessCheck;
  access: AccessContextSource;
  setup: SetupService;
  strategies: StrategyService;
  sessions: SessionService;
  passwordAuth: PasswordAuthService;
  otp: OtpService;
  google: GoogleAuthService;
  oidc: OidcAuthService;
  updates: UpdateService;
  org: OrgService;
  members: AdminMembersService;
  mail: MailService;
  database: DatabaseSettingsService;
  /** Admin → Database → Read replica (ADR 0021). */
  replica: ReplicaSettingsService;
  /** Sends opted-in reads to the read replica, everything else to the primary. */
  reads: ReadRouter;
  issues: IssueService;
  attachments: AttachmentService;
  requestTypes: RequestTypeService;
  requests: RequestService;
  emailIn: EmailInService;
  notifications: NotificationService;
  slack: SlackService;
  slackApp: SlackAppService;
  slackApi: SlackApi;
  github: GithubService;
  oauth: OAuthService;
  tokens: TokenService;
  roles: RolesService;
  labels: LabelService;
  workflow: WorkflowService;
  cycles: CycleService;
  views: ViewService;
  whiteboards: WhiteboardService;
  wiki: WikiService;
  wikiGraph: WikiGraphService;
  wikiImports: WikiImportService;
  projects: ProjectService;
  initiatives: InitiativeService;
  imports: ImportService;
  webhooks: WebhookService;
  sla: SlaService;
  delegations: DelegationService;
  audit: AuditService;
  version: string | undefined;
  sourceUrl: string;
  events: EventBus;
  realtime: RealtimeHub;
  limits: {
    signIn: RateLimiter;
    otpRequest: RateLimiter;
    otpVerify: RateLimiter;
    updateCheck: RateLimiter;
    testMail: RateLimiter;
    slackTest: RateLimiter;
    mcp: RateLimiter;
    oauthRegister: RateLimiter;
    api: RateLimiter;
  };
}

export interface AppContextDeps {
  db: Db;
  baseUrl: string;
  encryptionKey: Buffer;
  sessionTtlDays: number;
  /** SMTP_* variables; otherwise mail settings come from Admin → Mail server. */
  smtp?: SmtpConfig | undefined;
  mailTransport?: TransportFactory;
  /** The running connection and how to probe and save replacements (Admin → Database). */
  databaseSettings: Omit<DatabaseSettingsDeps, 'db'>;
  /** Optional read replica (ADR 0021); without it every read goes to the primary. */
  replica?: {
    env?: ReplicaEnvConfig;
    probe?: (connection: ReplicaConnection) => Promise<ReplicaProbeResult>;
    connect?: (target: ReplicaTarget) => ReplicaHandle;
    log?: (message: string) => void;
  };
  /** Fans domain events out to every replica; PostgreSQL LISTEN/NOTIFY in production. */
  events?: EventBus;
  /** Who hears about approvals, assignments and comments; Inbox, email and Slack in production. */
  notifier?: Notifier;
  /** Outgoing Slack webhook calls; replaced in tests. */
  slackFetch?: SlackFetchFn;
  /** Upload limit per attachment in bytes (ATTACHMENT_MAX_MB). */
  attachmentMaxBytes?: number;
  /** How often open sockets are pinged and their sessions re-checked. */
  realtimeHeartbeatMs?: number;
  readiness: ReadinessCheck;
  now?: Clock;
  argon2?: Argon2Params;
  otpPolicy?: OtpPolicy;
  googleFetch?: FetchFn;
  googleJwks?: JWTVerifyGetKey;
  /** Discovery, token and key-set calls for Microsoft and generic OIDC; replaced in tests. */
  oidcFetch?: FetchFn;
  oidcJwks?: (uri: string) => JWTVerifyGetKey;
  /** Slack Web API calls of the Slack app; replaced in tests. */
  slackHttp?: SlackHttp;
  /** Verifies Sign in with Slack ID tokens; replaced in tests. */
  slackJwks?: JWTVerifyGetKey;
  /** GitHub REST calls of the GitHub App (ADR 0019); replaced in tests. */
  githubHttp?: GithubHttp;
  /** IMAP connections for email-in; replaced in tests. */
  mailboxConnector?: MailboxConnector;
  version?: string | undefined;
  /** "Source code" link shown to every user (AGPL §13). */
  sourceUrl?: string;
  updateCheck?: { enabled: boolean; repository: string };
  updatesFetch?: UpdateFetchFn;
  /** Linear and Jira clients for imports; replaced in tests. */
  importSources?: SourceFactory;
  /** Outgoing webhook calls; replaced in tests. */
  webhookFetch?: WebhookFetch;
  /** Wiki.js calls of wiki imports; replaced in tests. */
  wikiFetch?: HttpFetch;
}

export function createAppContext(deps: AppContextDeps): AppContext {
  const box = new SecretBox(deps.encryptionKey);
  const now = deps.now ?? (() => new Date());
  const mail = new MailService({
    db: deps.db,
    box,
    transport: deps.mailTransport ?? smtpTransport,
    env: deps.smtp,
    now,
  });
  const strategies = new StrategyService(deps.db, box, mail);
  const events = deps.events ?? new LocalEventBus();
  const access = new DbAccessContext(deps.db);
  const teamAccess = new TeamAccess(deps.db, access);
  // Built after the services it calls; notifications and channels reach it lazily.
  const tokens = new TokenService(deps.db, access, now);
  const slackRef: { app?: SlackAppService } = {};
  const notifications = new NotificationService({
    db: deps.db,
    mail,
    events,
    baseUrl: deps.baseUrl,
    directMessages: () => slackRef.app,
    log: (message) => console.warn(message),
  });
  const notifier = deps.notifier ?? notifications;
  const slack = new SlackService({
    db: deps.db,
    box,
    access,
    baseUrl: deps.baseUrl,
    app: () => slackRef.app,
    log: (message) => console.warn(message),
    ...(deps.slackFetch ? { fetch: deps.slackFetch } : {}),
  });
  const webhooks = new WebhookService({
    db: deps.db,
    box,
    baseUrl: deps.baseUrl,
    now,
    log: (message) => console.warn(message),
    ...(deps.webhookFetch ? { fetch: deps.webhookFetch } : {}),
  });
  const delegations = new DelegationService(deps.db, now);
  const sla = new SlaService({
    db: deps.db,
    access,
    notifier,
    hooks: webhooks,
    channels: slack,
    now,
    log: (message) => console.warn(message),
  });
  const replicaEnv: ReplicaEnvConfig = deps.replica?.env ?? {
    enabled: false,
    maxLagSeconds: 5,
    poolMax: 20,
  };
  const routerRef: { router?: ReadRouter } = {};
  const replica = new ReplicaSettingsService({
    db: deps.db,
    box,
    env: replicaEnv,
    probe:
      deps.replica?.probe ??
      (() => Promise.resolve({ ok: false, error: 'connection_failed' } as const)),
    router: () => routerRef.router,
  });
  const reads = new ReadRouter({
    primary: deps.db,
    settings: () => replica.target(),
    connect:
      deps.replica?.connect ??
      (() => {
        throw new Error('No read replica connector');
      }),
    maxLagSeconds: replicaEnv.maxLagSeconds,
    now: () => now().getTime(),
    ...(deps.replica?.log ? { log: deps.replica.log } : {}),
  });
  routerRef.router = reads;
  const issues = new IssueService({
    db: deps.db,
    reads,
    access: teamAccess,
    events,
    notifier,
    channels: slack,
    hooks: webhooks,
    now,
  });
  const projects = new ProjectService({ db: deps.db, access, teamAccess, issues, now });
  const org = new OrgService(deps.db);
  const attachmentMaxBytes = deps.attachmentMaxBytes ?? DEFAULT_ATTACHMENT_MAX_MB * 1024 * 1024;
  const sessionTtlMs = deps.sessionTtlDays * 86_400_000;
  const sessions = new SessionService(deps.db, sessionTtlMs, now);
  const whiteboards = new WhiteboardService({
    db: deps.db,
    access: teamAccess,
    issues,
    events,
    maxFileBytes: attachmentMaxBytes,
    now,
  });
  const wiki = new WikiService({
    db: deps.db,
    access: new WikiAccess(access),
    maxFileBytes: attachmentMaxBytes,
    now,
  });
  const requestTypes = new RequestTypeService(deps.db, access, sla);
  const slackApi = new SlackApi(deps.slackHttp);
  const requests = new RequestService({
    db: deps.db,
    access,
    teamAccess,
    issues,
    notifier,
    events,
    channels: slack,
    hooks: webhooks,
    sla,
    delegations,
    now,
  });
  const slackApp = new SlackAppService({
    db: deps.db,
    box,
    baseUrl: deps.baseUrl,
    issues,
    requests,
    requestTypes,
    api: slackApi,
    now,
    log: (message) => console.warn(message),
    ...(deps.slackJwks ? { jwks: deps.slackJwks } : {}),
  });
  slackRef.app = slackApp;

  return {
    db: deps.db,
    baseUrl: deps.baseUrl,
    secureCookies: deps.baseUrl.startsWith('https://'),
    sessionTtlMs,
    readiness: deps.readiness,
    access,
    setup: new SetupService(deps.db, deps.baseUrl, deps.argon2),
    strategies,
    sessions,
    passwordAuth: new PasswordAuthService(deps.db, strategies, deps.argon2),
    otp: new OtpService(deps.db, strategies, mail, deps.otpPolicy ?? DEFAULT_OTP_POLICY, now),
    google: new GoogleAuthService({
      db: deps.db,
      strategies,
      box,
      baseUrl: deps.baseUrl,
      now,
      ...(deps.googleFetch ? { fetch: deps.googleFetch } : {}),
      ...(deps.googleJwks ? { jwks: deps.googleJwks } : {}),
    }),
    oidc: new OidcAuthService({
      db: deps.db,
      strategies,
      box,
      baseUrl: deps.baseUrl,
      now,
      ...(deps.oidcFetch ? { fetch: deps.oidcFetch } : {}),
      ...(deps.oidcJwks ? { jwks: deps.oidcJwks } : {}),
    }),
    updates: new UpdateService({
      db: deps.db,
      enabled: deps.updateCheck?.enabled ?? false,
      repository: deps.updateCheck?.repository ?? DEFAULT_RELEASE_REPOSITORY,
      currentVersion: deps.version,
      now,
      ...(deps.updatesFetch ? { fetch: deps.updatesFetch } : {}),
    }),
    org,
    members: new AdminMembersService({
      db: deps.db,
      baseUrl: deps.baseUrl,
      mail,
      now,
      ...(deps.argon2 ? { argon2: deps.argon2 } : {}),
    }),
    mail,
    database: new DatabaseSettingsService({ db: deps.db, ...deps.databaseSettings }),
    replica,
    reads,
    issues,
    requestTypes,
    slackApp,
    slackApi,
    github: new GithubService({
      db: deps.db,
      box,
      baseUrl: deps.baseUrl,
      issues,
      api: new GithubApi(deps.githubHttp, now),
      now,
      log: (message) => console.warn(message),
    }),
    requests,
    emailIn: new EmailInService({
      db: deps.db,
      box,
      mail,
      requests,
      baseUrl: deps.baseUrl,
      attachmentMaxBytes,
      now,
      log: (message) => console.warn(message),
      ...(deps.mailboxConnector ? { connector: deps.mailboxConnector } : {}),
    }),
    notifications,
    slack,
    tokens,
    oauth: new OAuthService({ db: deps.db, tokens, access, baseUrl: deps.baseUrl, now }),
    roles: new RolesService(deps.db, access),
    labels: new LabelService(deps.db, access, teamAccess),
    workflow: new WorkflowService(deps.db, teamAccess, events),
    cycles: new CycleService({ db: deps.db, access: teamAccess, issues, events, now }),
    views: new ViewService(deps.db, teamAccess, now),
    whiteboards,
    wiki,
    // Issues, requests and boards on the wiki map pass their own module's access checks.
    wikiGraph: new WikiGraphService({
      db: deps.db,
      wiki,
      targets: {
        issue: async (memberId, ref) => {
          const issue = await issues.access(memberId, ref);
          return { ref: issue.identifier, label: `${issue.identifier} ${issue.title}` };
        },
        issues: async (memberId, refs) => {
          const found = await issues.briefs(memberId, refs);
          return new Map(
            [...found].map(([ref, i]) => [ref, i && { ref, label: `${i.identifier} ${i.title}` }]),
          );
        },
        requests: async (memberId, refs) => {
          const found = await requests.briefs(memberId, refs);
          return new Map(
            [...found].map(([ref, r]) => [ref, r && { ref, label: `${r.identifier} ${r.title}` }]),
          );
        },
        request: async (memberId, ref) => {
          const request = await requests.brief(memberId, ref);
          return { ref: request.identifier, label: `${request.identifier} ${request.title}` };
        },
        whiteboard: async (memberId, ref) => {
          const board = await whiteboards.get(memberId, ref);
          return { ref: board.id, label: board.title };
        },
      },
    }),
    wikiImports: new WikiImportService({
      db: deps.db,
      box,
      wiki,
      maxFileBytes: attachmentMaxBytes,
      now,
      ...(deps.wikiFetch ? { fetch: deps.wikiFetch } : {}),
    }),
    projects,
    initiatives: new InitiativeService({ db: deps.db, access, projects, now }),
    webhooks,
    sla,
    delegations,
    imports: new ImportService({
      db: deps.db,
      box,
      org,
      events,
      sources: deps.importSources ?? sourceFactory(),
      maxAttachmentBytes: attachmentMaxBytes,
      now,
    }),
    audit: new AuditService(deps.db),
    version: deps.version,
    sourceUrl: deps.sourceUrl ?? DEFAULT_SOURCE_URL,
    attachments: new AttachmentService(deps.db, teamAccess, attachmentMaxBytes, (memberId, id) =>
      wiki.canRead(memberId, id),
    ),
    events,
    realtime: new RealtimeHub({
      baseUrl: deps.baseUrl,
      issues,
      whiteboards,
      sessions,
      events,
      ...(deps.realtimeHeartbeatMs ? { heartbeatMs: deps.realtimeHeartbeatMs } : {}),
    }),
    limits: {
      signIn: new RateLimiter(10, FIFTEEN_MINUTES),
      otpRequest: new RateLimiter(10, FIFTEEN_MINUTES),
      otpVerify: new RateLimiter(20, FIFTEEN_MINUTES),
      // Manual "check now" clicks; GitHub allows 60 anonymous requests an hour per IP.
      updateCheck: new RateLimiter(1, 60_000),
      testMail: new RateLimiter(10, FIFTEEN_MINUTES),
      slackTest: new RateLimiter(10, FIFTEEN_MINUTES),
      // SPEC §10.1: 120 MCP requests per minute per token.
      mcp: new RateLimiter(120, 60_000),
      oauthRegister: new RateLimiter(20, 60 * 60_000),
      // Public REST API: 600 requests per minute per token.
      api: new RateLimiter(600, 60_000),
    },
  };
}
