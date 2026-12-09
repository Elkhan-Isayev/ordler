import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi } from '../test/api-mock.js';
import { renderWithI18n } from '../test/render.js';
import { DepartmentsSection } from './DepartmentsSection.js';
import { ANN, DEPARTMENTS, DEPT_ID, ROLES, TEAM_ID } from './fixtures.js';

afterEach(() => vi.unstubAllGlobals());

describe('DepartmentsSection', () => {
  it('gives the head Department Admin rights with one checkbox, and takes them back', async () => {
    let ann = ANN;
    const calls = mockApi({
      'GET /api/admin/departments': () => ({
        json: [{ ...DEPARTMENTS[0]!, headMemberId: 'm-ann' }],
      }),
      'GET /api/admin/members': () => ({ json: [ann] }),
      'GET /api/admin/roles': () => ({ json: ROLES }),
      'POST /api/admin/members/m-ann/roles': () => {
        ann = {
          ...ANN,
          roles: [
            ...ANN.roles,
            {
              assignmentId: 'a-admin',
              roleId: 'r-dept-admin',
              roleKey: 'department_admin',
              roleName: 'Department Admin',
              scope: { type: 'department', id: DEPT_ID },
            },
          ],
        };
        return { status: 201, json: ann };
      },
      'DELETE /api/admin/members/m-ann/roles/a-admin': () => {
        ann = ANN;
        return { json: ann };
      },
    });
    await renderWithI18n(<DepartmentsSection />);
    const box = await screen.findByRole('checkbox', { name: 'Head of IT is department admin' });
    expect(box).not.toBeChecked();

    await userEvent.click(box);
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({
      roleId: 'r-dept-admin',
      scope: { type: 'department', id: DEPT_ID },
    });
    await waitFor(() => expect(box).toBeChecked());

    await userEvent.click(box);
    await waitFor(() => expect(box).not.toBeChecked());
    expect(calls.some((c) => c.method === 'DELETE')).toBe(true);
  });

  it('offers no admin checkbox while the department has no head', async () => {
    mockApi({
      'GET /api/admin/departments': () => ({ json: DEPARTMENTS }),
      'GET /api/admin/members': () => ({ json: [ANN] }),
      'GET /api/admin/roles': () => ({ json: ROLES }),
    });
    await renderWithI18n(<DepartmentsSection />);
    expect(await screen.findByRole('heading', { name: 'IT' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /is department admin/ })).not.toBeInTheDocument();
  });

  it('lists departments with their teams', async () => {
    mockApi({ 'GET /api/admin/departments': () => ({ json: DEPARTMENTS }) });
    await renderWithI18n(<DepartmentsSection />);
    expect(await screen.findByRole('heading', { name: 'IT' })).toBeInTheDocument();
    expect(screen.getByText('HELP')).toBeInTheDocument();
    expect(screen.getByText('2 members')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Helpdesk' })).toHaveAttribute(
      'href',
      '/teams/HELP/board',
    );
  });

  it('creates a department and a team with an upper-cased key', async () => {
    const calls = mockApi({
      'GET /api/admin/departments': () => ({ json: DEPARTMENTS }),
      'POST /api/admin/departments': () => ({ status: 201, json: { id: 'd2' } }),
      [`POST /api/admin/departments/${DEPT_ID}/teams`]: () => ({ status: 201, json: { id: 't2' } }),
    });
    await renderWithI18n(<DepartmentsSection />);
    const newDept = await screen.findByRole('form', { name: 'New department' });
    await userEvent.type(within(newDept).getByLabelText('Name'), 'Finance');
    await userEvent.click(within(newDept).getByRole('button', { name: 'Create' }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.path === '/api/admin/departments')).toBe(
        true,
      ),
    );
    expect(
      calls.find((c) => c.path === '/api/admin/departments' && c.method === 'POST')!.body,
    ).toEqual({ name: 'Finance' });

    const addTeam = screen.getByRole('form', { name: 'Add team: IT' });
    await userEvent.type(within(addTeam).getByLabelText('Team name'), 'Infrastructure');
    await userEvent.type(within(addTeam).getByLabelText('Issue key'), 'infra');
    await userEvent.click(within(addTeam).getByRole('button', { name: 'Add team' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path.endsWith('/teams'))?.body).toEqual({
        name: 'Infrastructure',
        key: 'INFRA',
        isPrivate: false,
      }),
    );
  });

  it('shows translated server errors', async () => {
    mockApi({
      'GET /api/admin/departments': () => ({ json: DEPARTMENTS }),
      [`POST /api/admin/departments/${DEPT_ID}/teams`]: () => ({
        status: 409,
        json: { error: 'team_key_taken' },
      }),
    });
    await renderWithI18n(<DepartmentsSection />, 'ru');
    const addTeam = await screen.findByRole('form', { name: 'Добавить команду: IT' });
    await userEvent.type(within(addTeam).getByLabelText('Название команды'), 'Copy');
    await userEvent.type(within(addTeam).getByLabelText('Ключ задач'), 'help');
    expect(within(addTeam).getByText(/HELP-1, HELP-2/)).toBeInTheDocument();
    await userEvent.click(within(addTeam).getByRole('button', { name: 'Добавить команду' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Этот ключ уже занят другой командой.',
    );
  });

  it('lets a team allow several assignees', async () => {
    const calls = mockApi({
      'GET /api/admin/departments': () => ({ json: DEPARTMENTS }),
      [`PATCH /api/admin/teams/${TEAM_ID}`]: () => ({ status: 204 }),
    });
    await renderWithI18n(<DepartmentsSection />);
    await userEvent.click(await screen.findByRole('checkbox', { name: /Allow several assignees/ }));
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ multipleAssignees: true });
  });

  it('archives only after confirmation', async () => {
    const calls = mockApi({
      'GET /api/admin/departments': () => ({ json: DEPARTMENTS }),
      [`POST /api/admin/teams/${TEAM_ID}/archive`]: () => ({ status: 204 }),
    });
    const confirm = vi
      .spyOn(window, 'confirm')
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    await renderWithI18n(<DepartmentsSection />);
    await screen.findByText('Helpdesk');
    const archiveButtons = screen.getAllByRole('button', { name: 'Archive' });
    await userEvent.click(archiveButtons[1]!);
    expect(calls.some((c) => c.path.endsWith('/archive'))).toBe(false);
    await userEvent.click(archiveButtons[1]!);
    await waitFor(() =>
      expect(calls.some((c) => c.path === `/api/admin/teams/${TEAM_ID}/archive`)).toBe(true),
    );
    expect(confirm).toHaveBeenCalledWith(
      'Archive Helpdesk? It stays in history but can no longer be used.',
    );
  });

  it('renames a department inline', async () => {
    const calls = mockApi({
      'GET /api/admin/departments': () => ({ json: DEPARTMENTS }),
      [`PATCH /api/admin/departments/${DEPT_ID}`]: () => ({ status: 204 }),
    });
    await renderWithI18n(<DepartmentsSection />);
    await userEvent.click(await screen.findByRole('button', { name: 'Rename IT' }));
    const form = screen.getByRole('form', { name: 'Rename IT' });
    const input = within(form).getByLabelText('Name');
    await userEvent.clear(input);
    await userEvent.type(input, 'IT Ops');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ name: 'IT Ops' }),
    );
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Rename IT' })).toBeNull());
  });

  it('keeps the rename form open when the name is taken', async () => {
    mockApi({
      'GET /api/admin/departments': () => ({ json: DEPARTMENTS }),
      [`PATCH /api/admin/departments/${DEPT_ID}`]: () => ({
        status: 409,
        json: { error: 'department_name_taken' },
      }),
    });
    await renderWithI18n(<DepartmentsSection />);
    await userEvent.click(await screen.findByRole('button', { name: 'Rename IT' }));
    const form = screen.getByRole('form', { name: 'Rename IT' });
    await userEvent.type(within(form).getByLabelText('Name'), ' 2');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'A department with this name already exists.',
    );
    expect(screen.getByRole('form', { name: 'Rename IT' })).toBeInTheDocument();
  });

  it('restores an archived department and hides archive and rename for it', async () => {
    const archived = [{ ...DEPARTMENTS[0]!, archivedAt: '2026-11-01T00:00:00.000Z' }];
    const calls = mockApi({
      'GET /api/admin/departments': () => ({ json: archived }),
      [`POST /api/admin/departments/${DEPT_ID}/restore`]: () => ({ status: 204 }),
    });
    await renderWithI18n(<DepartmentsSection />);
    await userEvent.click(await screen.findByRole('button', { name: 'Restore' }));
    await waitFor(() =>
      expect(calls.some((c) => c.path === `/api/admin/departments/${DEPT_ID}/restore`)).toBe(true),
    );
    expect(screen.queryByRole('button', { name: 'Rename IT' })).toBeNull();
  });

  it('deletes all issues only after the department name is typed', async () => {
    const calls = mockApi({
      'GET /api/admin/departments': () => ({ json: DEPARTMENTS }),
      [`POST /api/admin/departments/${DEPT_ID}/clear-issues`]: () => ({ json: { issues: 12 } }),
    });
    const prompt = vi.spyOn(window, 'prompt').mockReturnValueOnce('it').mockReturnValueOnce('IT');
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
    await renderWithI18n(<DepartmentsSection />);
    const clear = await screen.findByRole('button', { name: 'Delete all issues' });
    await userEvent.click(clear);
    expect(alert).toHaveBeenCalledWith('The name does not match. Nothing was deleted.');
    expect(calls.some((c) => c.path.endsWith('/clear-issues'))).toBe(false);

    await userEvent.click(clear);
    expect(await screen.findByRole('status')).toHaveTextContent('12 issues deleted');
    expect(prompt).toHaveBeenCalledTimes(2);
    expect(calls.filter((c) => c.path.endsWith('/clear-issues'))).toHaveLength(1);
  });

  it('explains why issues cannot be deleted during an import', async () => {
    mockApi({
      'GET /api/admin/departments': () => ({ json: DEPARTMENTS }),
      [`POST /api/admin/departments/${DEPT_ID}/clear-issues`]: () => ({
        status: 409,
        json: { error: 'import_running' },
      }),
    });
    vi.spyOn(window, 'prompt').mockReturnValueOnce('IT');
    await renderWithI18n(<DepartmentsSection />);
    await userEvent.click(await screen.findByRole('button', { name: 'Delete all issues' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Another import is running.');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('explains an empty organization', async () => {
    mockApi({ 'GET /api/admin/departments': () => ({ json: [] }) });
    await renderWithI18n(<DepartmentsSection />);
    expect(
      await screen.findByText('No departments yet. Create the first one.'),
    ).toBeInTheDocument();
  });
});
