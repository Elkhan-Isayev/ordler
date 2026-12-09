import type { MemberRef } from '@ordler/shared';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ghostButtonClass, inputClass, Panel } from '../admin/common.js';
import { api } from '../api/client.js';

/** Long directories stay readable: the search narrows the list instead of paging it. */
const MAX_RESULTS = 8;

/**
 * Team members in team settings: team leads and department admins staff their own teams
 * without the organization-wide Members page (SPEC §4.2). The server checks `team.update`.
 */
export function TeamMembersPanel({
  team,
  run,
}: {
  team: { id: string; name: string; members: MemberRef[] };
  run: (action: () => Promise<unknown>) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [people, setPeople] = useState<MemberRef[]>([]);
  const [query, setQuery] = useState('');

  useEffect(() => {
    // Without the directory the panel still lists and removes current members.
    api
      .directory()
      .then((directory) => setPeople(directory.members))
      .catch(() => undefined);
  }, []);

  const inTeam = new Set(team.members.map((m) => m.id));
  const needle = query.trim().toLocaleLowerCase();
  const matches = needle
    ? people
        .filter((p) => !inTeam.has(p.id) && p.name.toLocaleLowerCase().includes(needle))
        .slice(0, MAX_RESULTS)
    : [];

  return (
    <Panel>
      <h3 className="text-sm font-semibold text-ink">{t('teamSettings.members.title')}</h3>
      <p className="text-xs text-ink-faint">{t('teamSettings.members.hint')}</p>
      <ul aria-label={t('teamSettings.members.title')} className="flex flex-col gap-1">
        {team.members.map((member) => (
          <li key={member.id} className="flex items-center gap-2 text-sm text-ink">
            {member.name}
            <button
              type="button"
              className={`${ghostButtonClass} ml-auto`}
              aria-label={t('teamSettings.members.removeFor', { name: member.name })}
              onClick={() => {
                if (
                  window.confirm(
                    t('teamSettings.members.confirmRemove', { name: member.name, team: team.name }),
                  )
                ) {
                  void run(() => api.removeFromTeam(team.id, member.id));
                }
              }}
            >
              {t('teamSettings.members.remove')}
            </button>
          </li>
        ))}
      </ul>
      <input
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        aria-label={t('teamSettings.members.search')}
        placeholder={t('teamSettings.members.search')}
        className={inputClass}
      />
      {needle && matches.length === 0 && (
        <p className="text-sm text-ink-muted">{t('teamSettings.members.noMatches')}</p>
      )}
      {matches.length > 0 && (
        <ul aria-label={t('teamSettings.members.results')} className="flex flex-col gap-1">
          {matches.map((person) => (
            <li key={person.id} className="flex items-center gap-2 text-sm text-ink">
              {person.name}
              <button
                type="button"
                className={`${ghostButtonClass} ml-auto`}
                aria-label={t('teamSettings.members.addFor', { name: person.name })}
                onClick={() => {
                  setQuery('');
                  void run(() => api.addToTeam(team.id, person.id));
                }}
              >
                {t('teamSettings.members.add')}
              </button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
