import { can, effectivePermissions, ORGANIZATION_SCOPE, type MeResponse } from '@ordler/shared';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { departments, teamMemberships, teams } from '../db/schema.js';
import { DbAccessContext } from '../rbac/db-access-context.js';
import { getInstance } from '../setup/setup.service.js';
import { findMemberById } from './members.js';

export type MeView = MeResponse;

/** Everything the app shell needs after sign-in: who I am and which teams I work in. */
export async function loadMe(db: Db, memberId: string): Promise<MeView | undefined> {
  const member = await findMemberById(db, memberId);
  const instance = await getInstance(db);
  if (!member || !instance) return undefined;

  const rows = await db
    .select({
      departmentId: departments.id,
      departmentName: departments.name,
      teamId: teams.id,
      teamKey: teams.key,
      teamName: teams.name,
    })
    .from(teamMemberships)
    .innerJoin(teams, eq(teams.id, teamMemberships.teamId))
    .innerJoin(departments, eq(departments.id, teams.departmentId))
    .where(
      and(
        eq(teamMemberships.memberId, memberId),
        isNull(teams.archivedAt),
        isNull(departments.archivedAt),
      ),
    )
    .orderBy(asc(departments.name), asc(teams.name));

  const access = await new DbAccessContext(db).load(memberId);
  const byDepartment = new Map<string, MeView['departments'][number]>();
  for (const row of rows) {
    const department = byDepartment.get(row.departmentId) ?? {
      id: row.departmentId,
      name: row.departmentName,
      // Mirrors the check on GET /departments/:id/requests, so the sidebar never links a 403.
      ...(can(
        access.assignments,
        access.rolePermissions,
        'request.read_department',
        { type: 'department', id: row.departmentId },
        access.directory,
      )
        ? { readRequests: true }
        : {}),
      teams: [],
    };
    const manage = can(
      access.assignments,
      access.rolePermissions,
      'team.update',
      { type: 'team', id: row.teamId },
      access.directory,
    );
    department.teams.push({
      id: row.teamId,
      key: row.teamKey,
      name: row.teamName,
      ...(manage ? { manage } : {}),
    });
    byDepartment.set(row.departmentId, department);
  }

  // Department admins manage teams they need not belong to, e.g. to staff them (SPEC §4.2);
  // private teams stay hidden from non-members, as their issues are.
  const managedDepartmentIds = [
    ...new Set(
      access.assignments.flatMap((a) => (a.scope.type === 'department' ? [a.scope.id] : [])),
    ),
  ].filter((id) =>
    can(
      access.assignments,
      access.rolePermissions,
      'team.update',
      { type: 'department', id },
      access.directory,
    ),
  );
  if (managedDepartmentIds.length > 0) {
    const managed = await db
      .select({
        departmentId: departments.id,
        departmentName: departments.name,
        teamId: teams.id,
        teamKey: teams.key,
        teamName: teams.name,
      })
      .from(teams)
      .innerJoin(departments, eq(departments.id, teams.departmentId))
      .where(
        and(
          inArray(departments.id, managedDepartmentIds),
          eq(teams.isPrivate, false),
          isNull(teams.archivedAt),
          isNull(departments.archivedAt),
        ),
      )
      .orderBy(asc(departments.name), asc(teams.name));
    for (const row of managed) {
      const department = byDepartment.get(row.departmentId) ?? {
        id: row.departmentId,
        name: row.departmentName,
        ...(can(
          access.assignments,
          access.rolePermissions,
          'request.read_department',
          { type: 'department', id: row.departmentId },
          access.directory,
        )
          ? { readRequests: true }
          : {}),
        teams: [],
      };
      if (!department.teams.some((team) => team.id === row.teamId)) {
        department.teams.push({
          id: row.teamId,
          key: row.teamKey,
          name: row.teamName,
          manage: true,
        });
        department.teams.sort((a, b) => a.name.localeCompare(b.name));
      }
      byDepartment.set(row.departmentId, department);
    }
  }

  // Managed departments were appended after the member's own; keep the sidebar alphabetical.
  const departmentList = [...byDepartment.values()];
  if (managedDepartmentIds.length > 0) {
    departmentList.sort((a, b) => a.name.localeCompare(b.name));
  }

  const organizationPermissions = [
    ...effectivePermissions(
      access.assignments,
      access.rolePermissions,
      ORGANIZATION_SCOPE,
      access.directory,
    ),
  ].sort();

  return {
    member: {
      id: member.id,
      name: member.name,
      email: member.email,
      locale: member.locale,
      theme: member.theme ?? 'system',
    },
    workspace: { companyName: instance.companyName, defaultLocale: instance.defaultLocale },
    organizationPermissions,
    departments: departmentList,
  };
}
