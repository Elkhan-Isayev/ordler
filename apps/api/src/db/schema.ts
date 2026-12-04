import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  customType,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

// Tables are unqualified: the connection search_path selects the Ordler schema (DB_SCHEMA).
// Primary keys use PostgreSQL 18 uuidv7(), which is time-ordered and index-friendly.
const id = () =>
  uuid('id')
    .primaryKey()
    .default(sql`uuidv7()`);
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const instanceSettings = pgTable('instance_settings', {
  id: id(),
  companyName: text('company_name').notNull(),
  baseUrl: text('base_url').notNull(),
  defaultLocale: text('default_locale').notNull().default('en'),
  branding: jsonb('branding').notNull().default({}),
  setupCompletedAt: timestamp('setup_completed_at', { withTimezone: true }),
  /** Admin → Access tokens and MCP (SPEC §10.1). */
  mcpEnabled: boolean('mcp_enabled').notNull().default(true),
  tokenMaxExpiryDays: integer('token_max_expiry_days').notNull().default(365),
  tokenAllowNoExpiry: boolean('token_allow_no_expiry').notNull().default(false),
});

export const departments = pgTable(
  'departments',
  {
    id: id(),
    name: text('name').notNull(),
    headMemberId: uuid('head_member_id'),
    /** Who reads the department's wiki besides the department: `department` or `organization`. */
    wikiVisibility: text('wiki_visibility', { enum: ['department', 'organization'] })
      .notNull()
      .default('department'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('departments_name_active_uq')
      .on(t.name)
      .where(sql`${t.archivedAt} is null`),
  ],
);

export const members = pgTable(
  'members',
  {
    id: id(),
    email: text('email').notNull(),
    emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
    name: text('name').notNull(),
    locale: text('locale'),
    /** Web app colour theme (SPEC §5.4); null follows the operating system. */
    theme: text('theme', { enum: ['light', 'dark'] }),
    timezone: text('timezone'),
    homeDepartmentId: uuid('home_department_id').references(() => departments.id),
    managerId: uuid('manager_id'),
    status: text('status', { enum: ['invited', 'active', 'deactivated'] })
      .notNull()
      .default('invited'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('members_email_uq').on(sql`lower(${t.email})`)],
);

export const teams = pgTable(
  'teams',
  {
    id: id(),
    departmentId: uuid('department_id')
      .notNull()
      .references(() => departments.id),
    key: text('key').notNull(),
    name: text('name').notNull(),
    isPrivate: boolean('is_private').notNull().default(false),
    /** Issues may have several assignees (ClickUp-style); one by default. */
    multipleAssignees: boolean('multiple_assignees').notNull().default(false),
    /** Cycles (SPEC §5.2): off until a team lead turns them on. */
    cyclesEnabled: boolean('cycles_enabled').notNull().default(false),
    cycleWeeks: integer('cycle_weeks').notNull().default(2),
    /** ISO weekday the cycle starts on: 1 = Monday … 7 = Sunday. */
    cycleStartDay: integer('cycle_start_day').notNull().default(1),
    cycleCooldownWeeks: integer('cycle_cooldown_weeks').notNull().default(0),
    /** How many future cycles are kept planned ahead. */
    cycleUpcoming: integer('cycle_upcoming').notNull().default(2),
    /** GitHub automation (ADR 0019): status set when a linked pull request opens; null is off. */
    githubOpenedStatusId: uuid('github_opened_status_id'),
    /** Status set when a linked pull request merges; null is off. */
    githubMergedStatusId: uuid('github_merged_status_id'),
    /** Last issue number handed out; incremented under a row lock so numbers never repeat. */
    issueCounter: integer('issue_counter').notNull().default(0),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('teams_key_uq').on(t.key),
    index('teams_department_idx').on(t.departmentId),
    check('teams_key_format', sql`${t.key} ~ '^[A-Z][A-Z0-9]{1,9}$'`),
  ],
);

export const teamMemberships = pgTable(
  'team_memberships',
  {
    teamId: uuid('team_id')
      .notNull()
      .references(() => teams.id),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.teamId, t.memberId] })],
);

export const roles = pgTable(
  'roles',
  {
    id: id(),
    /** Set for seeded system roles (e.g. `team_lead`); null for custom roles. */
    systemKey: text('system_key'),
    name: text('name').notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('roles_system_key_uq').on(t.systemKey)],
);

export const rolePermissions = pgTable(
  'role_permissions',
  {
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    permission: text('permission').notNull(),
  },
  (t) => [primaryKey({ columns: [t.roleId, t.permission] })],
);

export const roleAssignments = pgTable(
  'role_assignments',
  {
    id: id(),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id),
    scopeType: text('scope_type', { enum: ['organization', 'department', 'team'] }).notNull(),
    scopeId: uuid('scope_id'),
    createdAt: createdAt(),
  },
  (t) => [
    index('role_assignments_member_idx').on(t.memberId),
    check(
      'role_assignments_scope_id',
      sql`(${t.scopeType} = 'organization') = (${t.scopeId} is null)`,
    ),
  ],
);

/** Append-only (SPEC §9); the application never updates or deletes rows here. */
export const auditLog = pgTable(
  'audit_log',
  {
    id: id(),
    actorType: text('actor_type', { enum: ['member', 'token', 'system'] }).notNull(),
    actorId: uuid('actor_id'),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: uuid('target_id'),
    before: jsonb('before'),
    after: jsonb('after'),
    ip: text('ip'),
    userAgent: text('user_agent'),
    createdAt: createdAt(),
  },
  (t) => [
    index('audit_log_created_idx').on(t.createdAt),
    index('audit_log_target_idx').on(t.targetType, t.targetId),
  ],
);

export const memberPasswords = pgTable('member_passwords', {
  memberId: uuid('member_id')
    .primaryKey()
    .references(() => members.id, { onDelete: 'cascade' }),
  hash: text('hash').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** One row per strategy kind; secrets are sealed with ENCRYPTION_KEY (SPEC §8.1). */
export const authStrategies = pgTable(
  'auth_strategies',
  {
    id: id(),
    kind: text('kind', { enum: ['local', 'email_otp', 'google', 'microsoft', 'oidc'] }).notNull(),
    enabled: boolean('enabled').notNull().default(false),
    position: integer('position').notNull().default(0),
    displayName: text('display_name'),
    config: jsonb('config').$type<Record<string, unknown>>().notNull().default({}),
    secretsEncrypted: text('secrets_encrypted'),
    allowSelfRegistration: boolean('allow_self_registration').notNull().default(false),
    allowedDomains: text('allowed_domains')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    defaultRoleId: uuid('default_role_id').references(() => roles.id),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('auth_strategies_kind_uq').on(t.kind)],
);

/** External identities (Google subject, later OIDC/SAML) linked to a member. */
export const memberIdentities = pgTable(
  'member_identities',
  {
    id: id(),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id, { onDelete: 'cascade' }),
    strategyKind: text('strategy_kind').notNull(),
    providerSubject: text('provider_subject').notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('member_identities_subject_uq').on(t.strategyKind, t.providerSubject)],
);

export const otpChallenges = pgTable(
  'otp_challenges',
  {
    id: id(),
    email: text('email').notNull(),
    codeHash: text('code_hash').notNull(),
    attempts: integer('attempts').notNull().default(0),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('otp_challenges_email_idx').on(t.email, t.createdAt)],
);

/** Opaque session tokens; only the SHA-256 of the cookie value is stored. */
export const sessions = pgTable(
  'sessions',
  {
    id: id(),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    strategyKind: text('strategy_kind').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    ip: text('ip'),
    userAgent: text('user_agent'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('sessions_token_hash_uq').on(t.tokenHash),
    index('sessions_member_idx').on(t.memberId),
  ],
);

/** Single row: the last result of the GitHub release check (SPEC §16.5). */
export const updateStatus = pgTable('update_status', {
  id: integer('id').primaryKey().default(1),
  latestVersion: text('latest_version'),
  releaseName: text('release_name'),
  releaseUrl: text('release_url'),
  releaseNotes: text('release_notes'),
  publishedAt: timestamp('published_at', { withTimezone: true }),
  etag: text('etag'),
  checkedAt: timestamp('checked_at', { withTimezone: true }),
  lastError: text('last_error'),
});

/** One-time invitation links; only the SHA-256 of the token is stored (SPEC §8). */
export const memberInvites = pgTable(
  'member_invites',
  {
    id: id(),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    createdBy: uuid('created_by').references(() => members.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('member_invites_token_hash_uq').on(t.tokenHash)],
);

/**
 * SMTP settings entered in Admin → Mail server (SPEC §8.2); a single row. The password is
 * sealed with ENCRYPTION_KEY. SMTP_* environment variables take precedence over this row.
 */
export const mailSettings = pgTable('mail_settings', {
  id: integer('id').primaryKey().default(1),
  host: text('host').notNull(),
  port: integer('port').notNull(),
  security: text('security', { enum: ['none', 'starttls', 'tls'] }).notNull(),
  verifyTls: boolean('verify_tls').notNull().default(true),
  username: text('username'),
  passwordEncrypted: text('password_encrypted'),
  fromName: text('from_name'),
  fromEmail: text('from_email').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  updatedBy: uuid('updated_by').references(() => members.id),
});

/**
 * Read replica entered in Admin → Database (ADR 0021); a single row, read by every app
 * instance. The password is sealed with ENCRYPTION_KEY. DB_REPLICA_* variables take precedence.
 */
export const databaseReplica = pgTable('database_replica', {
  id: integer('id').primaryKey().default(1),
  host: text('host').notNull(),
  port: integer('port').notNull(),
  database: text('database').notNull(),
  username: text('username').notNull(),
  passwordEncrypted: text('password_encrypted'),
  ssl: text('ssl', { enum: ['disable', 'require', 'verify-full'] }).notNull(),
  sslCa: text('ssl_ca'),
  enabled: boolean('enabled').notNull().default(false),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  updatedBy: uuid('updated_by').references(() => members.id),
});

/**
 * Primary WAL position after a member's last write (ADR 0021). Their reads use the replica only
 * once it has replayed past it, so members always see their own changes. Written only while a
 * replica is enabled.
 */
export const memberWritePositions = pgTable('member_write_positions', {
  memberId: uuid('member_id')
    .primaryKey()
    .references(() => members.id, { onDelete: 'cascade' }),
  lsn: text('lsn').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** The IMAP mailbox email-in reads (SPEC §7); one row, like `mail_settings`. */
export const inboxSettings = pgTable('inbox_settings', {
  id: integer('id').primaryKey().default(1),
  enabled: boolean('enabled').notNull().default(false),
  host: text('host').notNull(),
  port: integer('port').notNull(),
  security: text('security', { enum: ['none', 'starttls', 'tls'] }).notNull(),
  verifyTls: boolean('verify_tls').notNull().default(true),
  username: text('username').notNull(),
  passwordEncrypted: text('password_encrypted'),
  folder: text('folder').notNull().default('INBOX'),
  lastPollAt: timestamp('last_poll_at', { withTimezone: true }),
  lastError: text('last_error'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  updatedBy: uuid('updated_by').references(() => members.id),
});

/** Every message email-in has seen, once per Message-ID, with what became of it. */
export const inboundEmails = pgTable(
  'inbound_emails',
  {
    id: id(),
    messageId: text('message_id').notNull(),
    fromAddress: text('from_address').notNull(),
    toAddresses: text('to_addresses')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    subject: text('subject').notNull().default(''),
    status: text('status', {
      enum: ['created', 'unknown_sender', 'no_route', 'rejected', 'ignored', 'failed'],
    }).notNull(),
    reason: text('reason'),
    requestId: uuid('request_id').references(() => requests.id),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('inbound_emails_message_id_uq').on(t.messageId),
    index('inbound_emails_received_idx').on(t.receivedAt),
  ],
);

/** Admin rewording of a built-in email for one locale (SPEC §8.2); no row = built-in text. */
export const emailTemplates = pgTable(
  'email_templates',
  {
    key: text('key').notNull(),
    locale: text('locale').notNull(),
    subject: text('subject').notNull(),
    body: text('body').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid('updated_by').references(() => members.id),
  },
  (t) => [primaryKey({ columns: [t.key, t.locale] })],
);

/** Status sets owned by a team (later also by request types), SPEC §5.2. */
export const workflows = pgTable(
  'workflows',
  {
    id: id(),
    ownerType: text('owner_type', { enum: ['team'] }).notNull(),
    ownerId: uuid('owner_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('workflows_owner_uq').on(t.ownerType, t.ownerId)],
);

export const workflowStatuses = pgTable(
  'workflow_statuses',
  {
    id: id(),
    workflowId: uuid('workflow_id')
      .notNull()
      .references(() => workflows.id),
    /** Stable key of a default status, used for translation; null for custom statuses. */
    key: text('key'),
    name: text('name').notNull(),
    category: text('category', {
      enum: ['backlog', 'unstarted', 'started', 'completed', 'canceled'],
    }).notNull(),
    position: integer('position').notNull(),
    isDefault: boolean('is_default').notNull().default(false),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
  },
  (t) => [index('workflow_statuses_workflow_idx').on(t.workflowId)],
);

export const issues = pgTable(
  'issues',
  {
    id: id(),
    teamId: uuid('team_id')
      .notNull()
      .references(() => teams.id),
    number: integer('number').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    statusId: uuid('status_id')
      .notNull()
      .references(() => workflowStatuses.id),
    priority: text('priority', { enum: ['none', 'urgent', 'high', 'medium', 'low'] })
      .notNull()
      .default('none'),
    assigneeId: uuid('assignee_id').references(() => members.id),
    dueDate: date('due_date'),
    /** Position inside a board column; smaller comes first. */
    sortOrder: doublePrecision('sort_order').notNull().default(0),
    /** Created by someone outside the team: waits in Triage until accepted (SPEC §5.2). */
    inTriage: boolean('in_triage').notNull().default(false),
    /** The request this issue was spawned from or linked to (SPEC §6.2). */
    sourceRequestId: uuid('source_request_id'),
    /** Parent issue in the same team (SPEC §5.1 sub-issues); any depth. */
    parentId: uuid('parent_id'),
    cycleId: uuid('cycle_id'),
    projectId: uuid('project_id'),
    milestoneId: uuid('milestone_id'),
    /** Key in the tool it was imported from (ENG-123), kept as an alias (SPEC §10.2). */
    externalKey: text('external_key'),
    /** Position among the parent's sub-issues; ties fall back to creation order. */
    subOrder: doublePrecision('sub_order').notNull().default(0),
    /** Closed in triage as a duplicate of this issue (SPEC §5.1 relations). */
    duplicateOfId: uuid('duplicate_of_id'),
    createdBy: uuid('created_by').references(() => members.id),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('issues_team_number_uq').on(t.teamId, t.number),
    index('issues_team_status_idx').on(t.teamId, t.statusId),
    index('issues_assignee_idx').on(t.assigneeId),
    index('issues_parent_idx').on(t.parentId),
    index('issues_cycle_idx').on(t.cycleId),
    index('issues_project_idx').on(t.projectId),
    index('issues_external_key_idx').on(t.externalKey),
  ],
);

/** Append-only issue history (SPEC §5.1 Activity); never updated or deleted. */
export const issueEvents = pgTable(
  'issue_events',
  {
    id: id(),
    issueId: uuid('issue_id')
      .notNull()
      .references(() => issues.id),
    actorId: uuid('actor_id').references(() => members.id),
    kind: text('kind', { enum: ['created', 'updated'] }).notNull(),
    changes: jsonb('changes').notNull().default({}),
    /** Name of the personal token when an agent made the change (SPEC §10.1). */
    viaToken: text('via_token'),
    createdAt: createdAt(),
  },
  (t) => [index('issue_events_issue_idx').on(t.issueId, t.createdAt)],
);

/** Raw bytes; node-postgres and PGlite both hand them over as Buffer/Uint8Array. */
const bytea = customType<{ data: Buffer; driverData: Buffer | Uint8Array }>({
  dataType: () => 'bytea',
  fromDriver: (value) => (Buffer.isBuffer(value) ? value : Buffer.from(value)),
});

/**
 * Files and images attached to issues (later comments and requests). Stored in PostgreSQL so
 * a restarted container loses nothing and one database backup covers everything (ADR 0008).
 */
export const attachments = pgTable(
  'attachments',
  {
    id: id(),
    /** Owner of an issue file; null for a wiki file, which belongs to a department. */
    teamId: uuid('team_id').references(() => teams.id),
    departmentId: uuid('department_id').references(() => departments.id),
    uploadedBy: uuid('uploaded_by').references(() => members.id),
    filename: text('filename').notNull(),
    contentType: text('content_type').notNull(),
    size: integer('size').notNull(),
    sha256: text('sha256').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('attachments_team_idx').on(t.teamId)],
);

/** Content kept apart from metadata, so listing attachments never reads the bytes. */
export const attachmentContents = pgTable('attachment_contents', {
  attachmentId: uuid('attachment_id')
    .primaryKey()
    .references(() => attachments.id),
  data: bytea('data').notNull(),
});

/**
 * Comments on issues (later requests). `internal` matters for requests: requesters never see
 * internal comments (SPEC §6.2). Deleting keeps the row for history and clears nothing else.
 */
export const comments = pgTable(
  'comments',
  {
    id: id(),
    subjectType: text('subject_type', { enum: ['issue', 'request'] }).notNull(),
    subjectId: uuid('subject_id').notNull(),
    authorId: uuid('author_id').references(() => members.id),
    body: text('body').notNull(),
    visibility: text('visibility', { enum: ['public', 'internal'] })
      .notNull()
      .default('public'),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [index('comments_subject_idx').on(t.subjectType, t.subjectId, t.createdAt)],
);

/** Named counters for instance-wide numbers (REQ-57, REQ-G-12); bumped under a row lock. */
export const counters = pgTable('counters', {
  name: text('name').primaryKey(),
  value: integer('value').notNull().default(0),
});

/** What a department offers in its service portal (SPEC §6.1). */
export const requestTypes = pgTable(
  'request_types',
  {
    id: id(),
    departmentId: uuid('department_id')
      .notNull()
      .references(() => departments.id),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    category: text('category'),
    fields: jsonb('fields').notNull().default([]),
    targetTeamId: uuid('target_team_id')
      .notNull()
      .references(() => teams.id),
    /** [{ condition, targetTeamId }]; the first match overrides targetTeamId (SPEC §6.1). */
    routingRules: jsonb('routing_rules').notNull().default([]),
    /** Mandatory approval steps, in order: [{ selector, rule, timeout, condition }]. */
    approvalSteps: jsonb('approval_steps').notNull().default([]),
    allowRequesterApprovals: boolean('allow_requester_approvals').notNull().default(false),
    /** SLA targets for requests of this type (SPEC §6.5); none when null. */
    slaPolicyId: uuid('sla_policy_id'),
    /** Lowercase email-in address (SPEC §7); messages sent to it become requests of this type. */
    emailAddress: text('email_address'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('request_types_department_idx').on(t.departmentId),
    uniqueIndex('request_types_email_address_uq').on(t.emailAddress),
  ],
);

/** One request to several departments; each department gets a child request (SPEC §6.4). */
export const requestGroups = pgTable('request_groups', {
  id: id(),
  number: integer('number').notNull().unique(),
  requesterId: uuid('requester_id').references(() => members.id),
  title: text('title').notNull(),
  createdAt: createdAt(),
});

export const requests = pgTable(
  'requests',
  {
    id: id(),
    number: integer('number').notNull().unique(),
    groupId: uuid('group_id').references(() => requestGroups.id),
    requestTypeId: uuid('request_type_id')
      .notNull()
      .references(() => requestTypes.id),
    requesterId: uuid('requester_id').references(() => members.id),
    requesterDepartmentId: uuid('requester_department_id').references(() => departments.id),
    targetDepartmentId: uuid('target_department_id')
      .notNull()
      .references(() => departments.id),
    targetTeamId: uuid('target_team_id')
      .notNull()
      .references(() => teams.id),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    formData: jsonb('form_data').notNull().default({}),
    status: text('status', {
      enum: [
        'pending_approval',
        'changes_requested',
        'rejected',
        'open',
        'in_progress',
        'waiting_for_requester',
        'resolved',
        'closed',
        'declined',
      ],
    }).notNull(),
    priority: text('priority', { enum: ['none', 'urgent', 'high', 'medium', 'low'] })
      .notNull()
      .default('none'),
    assigneeId: uuid('assignee_id').references(() => members.id),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    /** The type's SLA policy when submitted; later policy edits still apply to it. */
    slaPolicyId: uuid('sla_policy_id'),
    /** At-risk and breach alerts already sent, e.g. { "resolution:breached": "…" }. */
    slaAlerts: jsonb('sla_alerts').notNull().default({}),
  },
  (t) => [
    index('requests_requester_idx').on(t.requesterId),
    index('requests_target_team_idx').on(t.targetTeamId, t.status),
    index('requests_group_idx').on(t.groupId),
  ],
);

/**
 * Approval steps of a request, or of a request group (run before any child is released).
 * The resolved approver list is frozen at activation (SPEC §6.3).
 */
export const approvalSteps = pgTable(
  'approval_steps',
  {
    id: id(),
    requestId: uuid('request_id').references(() => requests.id),
    groupId: uuid('group_id').references(() => requestGroups.id),
    position: integer('position').notNull(),
    origin: text('origin', { enum: ['mandatory', 'requester_added'] }).notNull(),
    selector: jsonb('selector').notNull(),
    rule: text('rule', { enum: ['any', 'all'] })
      .notNull()
      .default('any'),
    status: text('status', {
      enum: ['waiting', 'active', 'approved', 'rejected', 'changes_requested', 'skipped'],
    })
      .notNull()
      .default('waiting'),
    resolvedApproverIds: uuid('resolved_approver_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    activatedAt: timestamp('activated_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    /** { hours, action } copied from the request type (SPEC §6.3); null: no timeout. */
    timeout: jsonb('timeout'),
    fallbackSelector: jsonb('fallback_selector'),
    /** Copied from the request type; re-checked on resubmit while the step has not run. */
    condition: jsonb('condition'),
    remindedAt: timestamp('reminded_at', { withTimezone: true }),
    escalatedAt: timestamp('escalated_at', { withTimezone: true }),
  },
  (t) => [
    index('approval_steps_request_idx').on(t.requestId),
    index('approval_steps_group_idx').on(t.groupId),
    check('approval_steps_owner', sql`(${t.requestId} is null) <> (${t.groupId} is null)`),
  ],
);

/** Every approval decision, append-only: never updated or deleted (SPEC §6.3). */
export const approvalDecisions = pgTable(
  'approval_decisions',
  {
    id: id(),
    stepId: uuid('step_id')
      .notNull()
      .references(() => approvalSteps.id),
    approverId: uuid('approver_id')
      .notNull()
      .references(() => members.id),
    decision: text('decision', { enum: ['approve', 'reject', 'request_changes'] }).notNull(),
    comment: text('comment'),
    /** The approver a delegate decided for; `approver_id` is always the human who clicked. */
    onBehalfOfId: uuid('on_behalf_of_id').references(() => members.id),
    /** SHA-256 of the request content the approver saw. */
    snapshotHash: text('snapshot_hash').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('approval_decisions_step_idx').on(t.stepId)],
);

/** Append-only request history: submissions, approvals, status changes. */
export const requestEvents = pgTable(
  'request_events',
  {
    id: id(),
    requestId: uuid('request_id')
      .notNull()
      .references(() => requests.id),
    actorId: uuid('actor_id').references(() => members.id),
    kind: text('kind').notNull(),
    data: jsonb('data').notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index('request_events_request_idx').on(t.requestId, t.createdAt)],
);

/** A member's Inbox (SPEC §7): one row per recipient and event. */
export const notifications = pgTable(
  'notifications',
  {
    id: id(),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    kind: text('kind').notNull(),
    subjectType: text('subject_type', { enum: ['issue', 'request', 'request_group'] }).notNull(),
    subjectId: uuid('subject_id').notNull(),
    actorId: uuid('actor_id').references(() => members.id),
    data: jsonb('data').notNull().default({}),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('notifications_member_idx').on(t.memberId, t.createdAt)],
);

/**
 * Slack channel subscriptions through incoming webhooks (SPEC §7.1, level 1). The webhook URL
 * is a secret: sealed with ENCRYPTION_KEY and never returned by the API.
 */
export const chatSubscriptions = pgTable(
  'chat_subscriptions',
  {
    id: id(),
    provider: text('provider', { enum: ['slack'] })
      .notNull()
      .default('slack'),
    teamId: uuid('team_id')
      .notNull()
      .references(() => teams.id),
    name: text('name').notNull(),
    /** Sealed webhook URL (level 1); null for a channel of the Slack app (level 2). */
    targetEncrypted: text('target_encrypted'),
    channelId: text('channel_id'),
    channelName: text('channel_name'),
    events: text('events').array().notNull(),
    createdBy: uuid('created_by').references(() => members.id),
    createdAt: createdAt(),
  },
  (t) => [index('chat_subscriptions_team_idx').on(t.teamId)],
);

/** MCP clients registered through dynamic client registration (RFC 7591); public clients. */
export const oauthClients = pgTable('oauth_clients', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  redirectUris: text('redirect_uris').array().notNull(),
  createdAt: createdAt(),
});

/** Authorization codes: single use, five minutes, bound to the PKCE challenge. */
export const oauthCodes = pgTable('oauth_codes', {
  codeHash: text('code_hash').primaryKey(),
  clientId: text('client_id')
    .notNull()
    .references(() => oauthClients.id),
  memberId: uuid('member_id')
    .notNull()
    .references(() => members.id),
  redirectUri: text('redirect_uri').notNull(),
  codeChallenge: text('code_challenge').notNull(),
  scopes: text('scopes').array().notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  /** The grant the code was exchanged for; revoked if the code is replayed. */
  tokenId: uuid('token_id'),
});

/** The Ordler Slack app of this installation (SPEC §7.1, level 2); one row. */
export const slackApp = pgTable('slack_app', {
  id: integer('id').primaryKey().default(1),
  enabled: boolean('enabled').notNull().default(false),
  mode: text('mode', { enum: ['socket', 'http'] })
    .notNull()
    .default('socket'),
  /** Sealed JSON: bot token, app-level token, signing secret, client secret. */
  secretsEncrypted: text('secrets_encrypted'),
  clientId: text('client_id'),
  workspaceId: text('workspace_id'),
  workspaceName: text('workspace_name'),
  botUserId: text('bot_user_id'),
  lastError: text('last_error'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  updatedBy: uuid('updated_by').references(() => members.id),
});

/** A member's Slack account, linked through Sign in with Slack (SPEC §7.1). */
export const slackLinks = pgTable(
  'slack_links',
  {
    memberId: uuid('member_id')
      .primaryKey()
      .references(() => members.id),
    workspaceId: text('workspace_id').notNull(),
    slackUserId: text('slack_user_id').notNull(),
    directMessages: boolean('direct_messages').notNull().default(true),
    linkedAt: createdAt(),
  },
  (t) => [uniqueIndex('slack_links_user_uq').on(t.workspaceId, t.slackUserId)],
);

/** The company's GitHub App (ADR 0019); one row. */
export const githubApp = pgTable('github_app', {
  id: integer('id').primaryKey().default(1),
  enabled: boolean('enabled').notNull().default(false),
  /** https://github.com or a GitHub Enterprise Server URL. */
  githubUrl: text('github_url').notNull().default('https://github.com'),
  organization: text('organization'),
  appId: text('app_id'),
  appSlug: text('app_slug'),
  /** Sealed JSON: private key, webhook secret, client secret. */
  secretsEncrypted: text('secrets_encrypted'),
  lastDeliveryAt: timestamp('last_delivery_at', { withTimezone: true }),
  lastError: text('last_error'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  updatedBy: uuid('updated_by').references(() => members.id),
});

/** A branch, pull request or commit that mentions an issue (ADR 0019). */
export const githubLinks = pgTable(
  'github_links',
  {
    id: id(),
    issueId: uuid('issue_id')
      .notNull()
      .references(() => issues.id),
    kind: text('kind', { enum: ['branch', 'pull_request', 'commit'] }).notNull(),
    repository: text('repository').notNull(),
    /** Branch name, pull request number or commit SHA. */
    ref: text('ref').notNull(),
    title: text('title'),
    state: text('state', { enum: ['open', 'draft', 'merged', 'closed'] }),
    url: text('url').notNull(),
    author: text('author'),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('github_links_item_uq').on(t.issueId, t.kind, t.repository, t.ref),
    index('github_links_ref_idx').on(t.repository, t.kind, t.ref),
  ],
);

/** The one bot comment per pull request; the insert claims it so replicas never both post. */
export const githubPullRequestComments = pgTable(
  'github_pull_request_comments',
  {
    repository: text('repository').notNull(),
    number: integer('number').notNull(),
    /** GitHub comment id; null while the first post is in flight or failed. */
    commentId: bigint('comment_id', { mode: 'number' }),
    /** Identifiers the comment lists, sorted; a change means the comment is edited. */
    identifiers: text('identifiers').array().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.repository, t.number] })],
);

/** X-GitHub-Delivery ids seen in the last day, so redeliveries are handled once. */
export const githubDeliveries = pgTable(
  'github_deliveries',
  {
    id: text('id').primaryKey(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('github_deliveries_received_idx').on(t.receivedAt)],
);

/** Personal access tokens (SPEC §10.1): only a SHA-256 of the secret is stored. */
export const personalTokens = pgTable(
  'personal_tokens',
  {
    id: id(),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    name: text('name').notNull(),
    prefix: text('prefix').notNull(),
    tokenHash: text('token_hash').notNull(),
    scopes: text('scopes').array().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    lastUsedIp: text('last_used_ip'),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedBy: uuid('revoked_by').references(() => members.id),
    /** Set for OAuth grants to MCP clients: the token is a short-lived access token. */
    oauthClientId: text('oauth_client_id'),
    refreshHash: text('refresh_hash'),
    refreshExpiresAt: timestamp('refresh_expires_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('personal_tokens_hash_uq').on(t.tokenHash),
    uniqueIndex('personal_tokens_refresh_uq').on(t.refreshHash),
    index('personal_tokens_member_idx').on(t.memberId, t.createdAt),
  ],
);

/** Labels (SPEC §5.1): team labels, or organization labels when `team_id` is null. */
export const labels = pgTable(
  'labels',
  {
    id: id(),
    teamId: uuid('team_id').references(() => teams.id),
    name: text('name').notNull(),
    color: text('color').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('labels_team_name_uq')
      .on(t.teamId, sql`lower(${t.name})`)
      .where(sql`${t.teamId} is not null`),
    uniqueIndex('labels_org_name_uq')
      .on(sql`lower(${t.name})`)
      .where(sql`${t.teamId} is null`),
  ],
);

export const issueLabels = pgTable(
  'issue_labels',
  {
    issueId: uuid('issue_id')
      .notNull()
      .references(() => issues.id),
    labelId: uuid('label_id')
      .notNull()
      .references(() => labels.id),
  },
  (t) => [
    primaryKey({ columns: [t.issueId, t.labelId] }),
    index('issue_labels_label_idx').on(t.labelId),
  ],
);

/**
 * "Blocked by" / "Blocking" between issues (SPEC §5.1 relations), stored once per pair and
 * shown on both sides; the teams may differ.
 */
export const issueBlocks = pgTable(
  'issue_blocks',
  {
    blockerId: uuid('blocker_id')
      .notNull()
      .references(() => issues.id),
    blockedId: uuid('blocked_id')
      .notNull()
      .references(() => issues.id),
    createdBy: uuid('created_by').references(() => members.id),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.blockerId, t.blockedId] }),
    index('issue_blocks_blocked_idx').on(t.blockedId),
  ],
);

/**
 * Every assignee of an issue. `issues.assignee_id` stays the first one, so single-assignee
 * teams and older readers keep working (expand/contract).
 */
export const issueAssignees = pgTable(
  'issue_assignees',
  {
    issueId: uuid('issue_id')
      .notNull()
      .references(() => issues.id),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    position: integer('position').notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.issueId, t.memberId] }),
    index('issue_assignees_member_idx').on(t.memberId),
  ],
);

/** A team's time-boxed iteration (SPEC §5.2). Dates are calendar days, both inclusive. */
export const cycles = pgTable(
  'cycles',
  {
    id: id(),
    teamId: uuid('team_id')
      .notNull()
      .references(() => teams.id),
    number: integer('number').notNull(),
    name: text('name'),
    startsOn: date('starts_on').notNull(),
    endsOn: date('ends_on').notNull(),
    /** Set once unfinished issues were rolled over to the next cycle. */
    closedAt: timestamp('closed_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('cycles_team_number_uq').on(t.teamId, t.number),
    index('cycles_team_dates_idx').on(t.teamId, t.startsOn),
  ],
);

/** Projects (SPEC §5.2): work across one or more teams toward a target date. */
export const projects = pgTable('projects', {
  id: id(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  status: text('status', {
    enum: ['planned', 'in_progress', 'paused', 'completed', 'canceled'],
  })
    .notNull()
    .default('planned'),
  leadId: uuid('lead_id').references(() => members.id),
  startDate: date('start_date'),
  targetDate: date('target_date'),
  createdBy: uuid('created_by').references(() => members.id),
  createdAt: createdAt(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  archivedAt: timestamp('archived_at', { withTimezone: true }),
});

export const projectTeams = pgTable(
  'project_teams',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    teamId: uuid('team_id')
      .notNull()
      .references(() => teams.id),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.teamId] }),
    index('project_teams_team_idx').on(t.teamId),
  ],
);

export const projectMembers = pgTable(
  'project_members',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.memberId] })],
);

export const projectMilestones = pgTable(
  'project_milestones',
  {
    id: id(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    name: text('name').notNull(),
    targetDate: date('target_date'),
    position: doublePrecision('position').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index('project_milestones_project_idx').on(t.projectId)],
);

/** Status updates with health, newest first on the project page; never edited. */
export const projectUpdates = pgTable(
  'project_updates',
  {
    id: id(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    authorId: uuid('author_id').references(() => members.id),
    health: text('health', { enum: ['on_track', 'at_risk', 'off_track'] }).notNull(),
    body: text('body').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('project_updates_project_idx').on(t.projectId, t.createdAt)],
);

/** Initiatives (SPEC §5.2): projects grouped under an organizational objective. */
export const initiatives = pgTable('initiatives', {
  id: id(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  status: text('status', { enum: ['planned', 'active', 'completed'] })
    .notNull()
    .default('planned'),
  ownerId: uuid('owner_id').references(() => members.id),
  targetDate: date('target_date'),
  createdBy: uuid('created_by').references(() => members.id),
  createdAt: createdAt(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  archivedAt: timestamp('archived_at', { withTimezone: true }),
});

export const initiativeProjects = pgTable(
  'initiative_projects',
  {
    initiativeId: uuid('initiative_id')
      .notNull()
      .references(() => initiatives.id),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
  },
  (t) => [
    primaryKey({ columns: [t.initiativeId, t.projectId] }),
    index('initiative_projects_project_idx').on(t.projectId),
  ],
);

/** One import from Linear, Jira or Trello (ADR 0010); the cursor makes it resumable. */
export const importRuns = pgTable('import_runs', {
  id: id(),
  source: text('source', { enum: ['linear', 'jira', 'trello'] }).notNull(),
  /** `linear`, `trello` or `jira:<base url>`: what external ids are unique within. */
  sourceKey: text('source_key').notNull(),
  baseUrl: text('base_url'),
  email: text('email'),
  /** Sealed with the instance key; erased once the run ends. */
  tokenEncrypted: text('token_encrypted'),
  account: jsonb('account').notNull().default({}),
  status: text('status', {
    enum: ['draft', 'running', 'paused', 'completed', 'failed', 'canceled'],
  })
    .notNull()
    .default('draft'),
  config: jsonb('config').notNull().default({}),
  cursor: jsonb('cursor').notNull().default({}),
  counts: jsonb('counts').notNull().default({}),
  report: jsonb('report').notNull().default([]),
  error: text('error'),
  /** A worker owns the run until then; a crashed worker's lease simply runs out. */
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  createdBy: uuid('created_by').references(() => members.id),
  createdAt: createdAt(),
  startedAt: timestamp('started_at', { withTimezone: true }),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
});

export const externalRefs = pgTable(
  'external_refs',
  {
    sourceKey: text('source_key').notNull(),
    kind: text('kind', {
      enum: ['issue', 'comment', 'attachment', 'wiki_page', 'project'],
    }).notNull(),
    externalId: text('external_id').notNull(),
    ordlerId: uuid('ordler_id').notNull(),
    /** The source's own updated time when last imported, to skip unchanged items. */
    sourceUpdatedAt: timestamp('source_updated_at', { withTimezone: true }),
    importRunId: uuid('import_run_id').references(() => importRuns.id),
  },
  (t) => [primaryKey({ columns: [t.sourceKey, t.kind, t.externalId] })],
);

/** Outgoing webhooks (SPEC §10, ADR 0011): admin-configured endpoints with a signing secret. */
export const webhookEndpoints = pgTable('webhook_endpoints', {
  id: id(),
  name: text('name').notNull(),
  url: text('url').notNull(),
  /** Sealed with the instance key; needed in plain text to sign, so not a hash. */
  secretEncrypted: text('secret_encrypted').notNull(),
  events: jsonb('events').notNull().default([]),
  scopeType: text('scope_type', { enum: ['organization', 'department', 'team'] }).notNull(),
  scopeId: uuid('scope_id'),
  enabled: boolean('enabled').notNull().default(true),
  createdBy: uuid('created_by').references(() => members.id),
  createdAt: createdAt(),
});

/** One event for one endpoint, retried with backoff; also the delivery log. */
export const webhookDeliveries = pgTable(
  'webhook_deliveries',
  {
    id: id(),
    endpointId: uuid('endpoint_id')
      .notNull()
      .references(() => webhookEndpoints.id, { onDelete: 'cascade' }),
    event: text('event').notNull(),
    payload: jsonb('payload').notNull(),
    status: text('status', { enum: ['pending', 'succeeded', 'failed'] })
      .notNull()
      .default('pending'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    responseStatus: integer('response_status'),
    error: text('error'),
    createdAt: createdAt(),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
  },
  (t) => [
    index('webhook_deliveries_due_idx').on(t.status, t.nextAttemptAt),
    index('webhook_deliveries_endpoint_idx').on(t.endpointId, t.createdAt),
  ],
);

/** Idempotency-Key replays for the public REST API (SPEC §10), kept for a day. */
export const apiIdempotencyKeys = pgTable(
  'api_idempotency_keys',
  {
    tokenId: uuid('token_id').notNull(),
    key: text('key').notNull(),
    /** Method, path and body hash: the same key with another request is refused. */
    requestHash: text('request_hash').notNull(),
    statusCode: integer('status_code'),
    response: jsonb('response'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.tokenId, t.key] }),
    index('api_idempotency_keys_created_idx').on(t.createdAt),
  ],
);

/** Working hours of a department (SPEC §6.5); SLA clocks only run inside them. */
export const businessCalendars = pgTable('business_calendars', {
  id: id(),
  departmentId: uuid('department_id')
    .notNull()
    .references(() => departments.id),
  name: text('name').notNull(),
  timezone: text('timezone').notNull(),
  /** [{ day: 1–7, start: "09:00", end: "18:00" }] */
  hours: jsonb('hours').notNull().default([]),
  holidays: jsonb('holidays').notNull().default([]),
  archivedAt: timestamp('archived_at', { withTimezone: true }),
  createdAt: createdAt(),
});

/** First-response and resolution targets per priority (SPEC §6.5). */
export const slaPolicies = pgTable('sla_policies', {
  id: id(),
  departmentId: uuid('department_id')
    .notNull()
    .references(() => departments.id),
  name: text('name').notNull(),
  calendarId: uuid('calendar_id').references(() => businessCalendars.id),
  pauseDuringApproval: boolean('pause_during_approval').notNull().default(true),
  targets: jsonb('targets').notNull().default({}),
  archivedAt: timestamp('archived_at', { withTimezone: true }),
  createdAt: createdAt(),
});

/** Out-of-office delegation of approvals between two dates, inclusive (SPEC §6.3). */
export const approvalDelegations = pgTable(
  'approval_delegations',
  {
    id: id(),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    delegateId: uuid('delegate_id')
      .notNull()
      .references(() => members.id),
    startsOn: date('starts_on').notNull(),
    endsOn: date('ends_on').notNull(),
    createdAt: createdAt(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [
    index('approval_delegations_member_idx').on(t.memberId),
    index('approval_delegations_delegate_idx').on(t.delegateId),
  ],
);

/** Saved views (SPEC glossary "View"): issue filters and a layout over one team. */
export const savedViews = pgTable(
  'saved_views',
  {
    id: id(),
    teamId: uuid('team_id')
      .notNull()
      .references(() => teams.id),
    ownerId: uuid('owner_id').references(() => members.id),
    name: text('name').notNull(),
    layout: text('layout', { enum: ['list', 'board', 'timeline'] })
      .notNull()
      .default('list'),
    filters: jsonb('filters').notNull().default({}),
    shared: boolean('shared').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('saved_views_team_idx').on(t.teamId), index('saved_views_owner_idx').on(t.ownerId)],
);

/**
 * Whiteboards (SPEC §5.5, ADR 0015): a team's collaborative canvas. `seq` counts changes; the
 * row lock taken to bump it orders concurrent saves, so readers never skip a change number.
 */
export const whiteboards = pgTable(
  'whiteboards',
  {
    id: id(),
    teamId: uuid('team_id')
      .notNull()
      .references(() => teams.id),
    title: text('title').notNull(),
    createdBy: uuid('created_by').references(() => members.id),
    seq: bigint('seq', { mode: 'number' }).notNull().default(0),
    elementCount: integer('element_count').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
  },
  (t) => [index('whiteboards_team_idx').on(t.teamId)],
);

/**
 * One row per canvas element, deleted ones included: editors converge by keeping the higher
 * `version` (ties: the lower `version_nonce`), the same rule the editor applies locally.
 */
export const whiteboardElements = pgTable(
  'whiteboard_elements',
  {
    whiteboardId: uuid('whiteboard_id')
      .notNull()
      .references(() => whiteboards.id),
    elementId: text('element_id').notNull(),
    version: integer('version').notNull(),
    versionNonce: integer('version_nonce').notNull(),
    isDeleted: boolean('is_deleted').notNull().default(false),
    seq: bigint('seq', { mode: 'number' }).notNull(),
    data: jsonb('data').notNull(),
    updatedBy: uuid('updated_by').references(() => members.id),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.whiteboardId, t.elementId] }),
    index('whiteboard_elements_seq_idx').on(t.whiteboardId, t.seq),
  ],
);

/** Images placed on a board, in PostgreSQL like attachments (ADR 0008). */
export const whiteboardFiles = pgTable(
  'whiteboard_files',
  {
    whiteboardId: uuid('whiteboard_id')
      .notNull()
      .references(() => whiteboards.id),
    fileId: text('file_id').notNull(),
    mimeType: text('mime_type').notNull(),
    size: integer('size').notNull(),
    data: bytea('data').notNull(),
    createdBy: uuid('created_by').references(() => members.id),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.whiteboardId, t.fileId] })],
);

/** Whiteboards attached to issues; a board may serve several issues and the other way round. */
export const issueWhiteboards = pgTable(
  'issue_whiteboards',
  {
    issueId: uuid('issue_id')
      .notNull()
      .references(() => issues.id),
    whiteboardId: uuid('whiteboard_id')
      .notNull()
      .references(() => whiteboards.id),
    createdBy: uuid('created_by').references(() => members.id),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.issueId, t.whiteboardId] }),
    index('issue_whiteboards_board_idx').on(t.whiteboardId),
  ],
);

/** Folders of a department's wiki space (SPEC §5.6, ADR 0017); null parent = space root. */
export const wikiFolders = pgTable(
  'wiki_folders',
  {
    id: id(),
    departmentId: uuid('department_id')
      .notNull()
      .references(() => departments.id),
    parentId: uuid('parent_id'),
    name: text('name').notNull(),
    createdBy: uuid('created_by').references(() => members.id),
    createdAt: createdAt(),
  },
  (t) => [index('wiki_folders_department_idx').on(t.departmentId, t.parentId)],
);

/**
 * The text agents search pages by (ADR 0018): title words weigh more than body words. The same
 * expression backs the GIN index and the queries, so PostgreSQL uses the index. `simple` keeps
 * every language (en, ru, de, az) without stemming; the body is capped below tsvector's 1 MB limit.
 */
export const WIKI_SEARCH_DOCUMENT = sql`(setweight(to_tsvector('simple'::regconfig, title), 'A') || setweight(to_tsvector('simple'::regconfig, left(content, 100000)), 'B'))`;

/** Markdown pages; `version` grows with every saved edit and guards against lost updates. */
export const wikiPages = pgTable(
  'wiki_pages',
  {
    id: id(),
    departmentId: uuid('department_id')
      .notNull()
      .references(() => departments.id),
    folderId: uuid('folder_id').references(() => wikiFolders.id),
    title: text('title').notNull(),
    content: text('content').notNull().default(''),
    version: integer('version').notNull().default(1),
    createdBy: uuid('created_by').references(() => members.id),
    updatedBy: uuid('updated_by').references(() => members.id),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
  },
  (t) => [
    index('wiki_pages_department_idx').on(t.departmentId, t.folderId),
    index('wiki_pages_search_idx').using('gin', WIKI_SEARCH_DOCUMENT),
  ],
);

/** Every saved version of a page, append-only: the page history. */
export const wikiPageRevisions = pgTable(
  'wiki_page_revisions',
  {
    pageId: uuid('page_id')
      .notNull()
      .references(() => wikiPages.id),
    version: integer('version').notNull(),
    title: text('title').notNull(),
    content: text('content').notNull(),
    authorId: uuid('author_id').references(() => members.id),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.pageId, t.version] })],
);

/**
 * Typed relations from a wiki page to a page, issue, request or whiteboard (ADR 0018). Links in
 * the text are not stored here: they are read from the page itself.
 */
export const wikiRelations = pgTable(
  'wiki_relations',
  {
    id: id(),
    pageId: uuid('page_id')
      .notNull()
      .references(() => wikiPages.id),
    targetKind: text('target_kind', {
      enum: ['wiki_page', 'issue', 'request', 'whiteboard'],
    }).notNull(),
    /** Page or whiteboard id; issue or request number as people write it (`HELP-12`). */
    targetRef: text('target_ref').notNull(),
    type: text('type', {
      enum: ['related', 'part_of', 'depends_on', 'supersedes', 'references'],
    }).notNull(),
    note: text('note'),
    createdBy: uuid('created_by').references(() => members.id),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('wiki_relations_unique_idx').on(t.pageId, t.targetKind, t.targetRef, t.type),
    index('wiki_relations_target_idx').on(t.targetKind, t.targetRef),
  ],
);

/** One import from Wiki.js (ADR 0017); the cursor makes it resumable, like `import_runs`. */
export const wikiImports = pgTable('wiki_imports', {
  id: id(),
  departmentId: uuid('department_id')
    .notNull()
    .references(() => departments.id),
  folderId: uuid('folder_id').references(() => wikiFolders.id),
  baseUrl: text('base_url').notNull(),
  /** Sealed with the instance key; erased once the import ends. */
  tokenEncrypted: text('token_encrypted'),
  status: text('status', { enum: ['draft', 'running', 'completed', 'failed', 'canceled'] })
    .notNull()
    .default('draft'),
  /** Wiki.js page ids to import, fixed when the import starts. */
  pageIds: jsonb('page_ids').notNull().default([]),
  cursor: integer('cursor').notNull().default(0),
  counts: jsonb('counts').notNull().default({}),
  report: jsonb('report').notNull().default([]),
  error: text('error'),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  createdBy: uuid('created_by').references(() => members.id),
  createdAt: createdAt(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
});
