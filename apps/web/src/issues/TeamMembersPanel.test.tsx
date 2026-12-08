import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi } from '../test/api-mock.js';
import { renderWithI18n } from '../test/render.js';
import { TeamMembersPanel } from './TeamMembersPanel.js';

afterEach(() => vi.unstubAllGlobals());

const team = {
  id: 't1',
  name: 'Helpdesk',
  members: [
    { id: 'm-ann', name: 'Ann Lee' },
    { id: 'm-bob', name: 'Bob Stone' },
  ],
};

const directory = {
  members: [
    { id: 'm-ann', name: 'Ann Lee' },
    { id: 'm-bob', name: 'Bob Stone' },
    { id: 'm-cid', name: 'Cid Novak' },
    { id: 'm-dee', name: 'Dee Annan' },
  ],
  departments: [],
  roles: [],
};

describe('TeamMembersPanel', () => {
  it('finds people outside the team and adds them', async () => {
    const calls = mockApi({
      'GET /api/directory': () => ({ json: directory }),
      'PUT /api/admin/teams/t1/members/m-dee': () => ({ json: {} }),
    });
    const run = vi.fn(async (action: () => Promise<unknown>) => {
      await action();
    });
    await renderWithI18n(<TeamMembersPanel team={team} run={run} />);

    // Nothing is listed until the lead searches, so a large directory never floods the page.
    expect(screen.queryByRole('list', { name: 'Search results' })).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Find a person to add'), 'ann');
    const results = await screen.findByRole('list', { name: 'Search results' });
    // Ann Lee is already in the team; only Dee Annan is offered.
    expect(
      within(results)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['Dee AnnanAdd']);
    await userEvent.click(within(results).getByRole('button', { name: 'Add Dee Annan' }));
    expect(calls.at(-1)).toMatchObject({
      method: 'PUT',
      path: '/api/admin/teams/t1/members/m-dee',
    });
  });

  it('says when nobody matches', async () => {
    mockApi({ 'GET /api/directory': () => ({ json: directory }) });
    await renderWithI18n(<TeamMembersPanel team={team} run={vi.fn()} />);
    await userEvent.type(screen.getByLabelText('Find a person to add'), 'zzz');
    expect(await screen.findByText('Nobody found.')).toBeInTheDocument();
  });

  it('removes a member only after confirmation', async () => {
    const calls = mockApi({
      'GET /api/directory': () => ({ json: directory }),
      'DELETE /api/admin/teams/t1/members/m-bob': () => ({ json: {} }),
    });
    const run = vi.fn(async (action: () => Promise<unknown>) => {
      await action();
    });
    const confirm = vi
      .spyOn(window, 'confirm')
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    await renderWithI18n(<TeamMembersPanel team={team} run={run} />, 'ru');

    const remove = screen.getByRole('button', { name: 'Убрать Bob Stone из команды' });
    await userEvent.click(remove);
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    await userEvent.click(remove);
    expect(calls.at(-1)).toMatchObject({ method: 'DELETE' });
    confirm.mockRestore();
  });
});
