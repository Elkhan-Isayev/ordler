import type { AuthStrategyKind } from '@ordler/shared';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { writeAudit } from '../audit/audit.js';
import type { AuthStrategy } from '../auth/strategies.js';
import type { Db } from '../db/client.js';
import { memberInvites, members, roleAssignments } from '../db/schema.js';

export type MemberRow = typeof members.$inferSelect;

export async function findMemberByEmail(db: Db, email: string): Promise<MemberRow | undefined> {
  const [row] = await db
    .select()
    .from(members)
    .where(eq(sql`lower(${members.email})`, email.toLowerCase()));
  return row;
}

export async function findMemberById(db: Db, id: string): Promise<MemberRow | undefined> {
  const [row] = await db.select().from(members).where(eq(members.id, id));
  return row;
}

/**
 * Activates an invited member on their first sign-in through a provider that verified their
 * email (SPEC §8.1: the invitee may choose any enabled strategy). The link's expiry does not
 * apply: it limits the emailed token, while here the provider proves who signs in.
 * Returns whether this call activated them.
 */
export async function acceptInviteBySignIn(
  db: Db,
  memberId: string,
  strategy: AuthStrategyKind,
  now: Date = new Date(),
): Promise<boolean> {
  const activated = await db.transaction(async (tx) => {
    // Conditional on 'invited', so a member deactivated meanwhile stays out.
    const updated = await tx
      .update(members)
      .set({ status: 'active', emailVerifiedAt: now })
      .where(and(eq(members.id, memberId), eq(members.status, 'invited')))
      .returning({ id: members.id });
    if (updated.length === 0) return false;
    // Retires the emailed link, so it cannot be used to set a password afterwards.
    await tx
      .update(memberInvites)
      .set({ acceptedAt: now })
      .where(and(eq(memberInvites.memberId, memberId), isNull(memberInvites.acceptedAt)));
    return true;
  });
  if (activated) {
    await writeAudit(db, {
      actor: { type: 'member', id: memberId },
      action: 'member.invite_accepted',
      targetType: 'member',
      targetId: memberId,
      after: { strategy },
    });
  }
  return activated;
}

/** Display name for self-registered members until they set one: the email's local part. */
export function nameFromEmail(email: string): string {
  return email.slice(0, email.indexOf('@')) || email;
}

/**
 * Creates an active member through self-registration and grants the strategy's default role
 * at organization scope (SPEC §8.1).
 */
export async function registerMember(
  db: Db,
  input: { email: string; name: string; emailVerified: boolean; strategy: AuthStrategy },
): Promise<MemberRow> {
  return db.transaction(async (tx) => {
    const [member] = await tx
      .insert(members)
      .values({
        email: input.email.toLowerCase(),
        name: input.name,
        status: 'active',
        emailVerifiedAt: input.emailVerified ? new Date() : null,
      })
      .returning();
    if (input.strategy.defaultRoleId) {
      await tx.insert(roleAssignments).values({
        memberId: member!.id,
        roleId: input.strategy.defaultRoleId,
        scopeType: 'organization',
        scopeId: null,
      });
    }
    await writeAudit(tx as unknown as Db, {
      actor: { type: 'member', id: member!.id },
      action: 'member.self_registered',
      targetType: 'member',
      targetId: member!.id,
      after: {
        email: member!.email,
        strategy: input.strategy.kind satisfies AuthStrategyKind,
        defaultRoleId: input.strategy.defaultRoleId,
      },
    });
    return member!;
  });
}
