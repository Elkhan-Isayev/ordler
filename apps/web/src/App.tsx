import { useEffect } from 'react';
import type { MeResponse } from '@ordler/shared';
import { useTranslation } from 'react-i18next';
import { AdminPage, adminSections } from './admin/AdminPage.js';
import { CommandPalette, useCommandPalette } from './components/CommandPalette.js';
import { Sidebar } from './components/Sidebar.js';
import { UpdateBanner } from './components/UpdateBanner.js';
import { useNarrowScreen, useSidebarCollapsed } from './components/useSidebarCollapsed.js';
import { HelpPage } from './help/HelpPage.js';
import { IssuePage } from './issues/IssuePage.js';
import { MyIssuesPage } from './issues/MyIssuesPage.js';
import { InboxPage, useInboxCounts } from './notifications/InboxPage.js';
import { TeamIssuesPage } from './issues/TeamIssuesPage.js';
import { CyclePage, CyclesPage } from './cycles/CyclePages.js';
import { InitiativePage, InitiativesPage } from './projects/InitiativePages.js';
import { ProjectPage } from './projects/ProjectPage.js';
import { ProjectsPage } from './projects/ProjectsPage.js';
import { ViewsPage } from './issues/ViewsPage.js';
import { WhiteboardPage } from './whiteboards/WhiteboardPage.js';
import { WhiteboardsPage } from './whiteboards/WhiteboardsPage.js';
import { WikiHome } from './wiki/WikiHome.js';
import { WikiMap } from './wiki/WikiMap.js';
import { WikiPageScreen } from './wiki/WikiPageScreen.js';
import { WikiSpacePage } from './wiki/WikiSpacePage.js';
import { TeamSettingsPage } from './issues/TeamSettingsPage.js';
import { TriagePage } from './issues/TriagePage.js';
import { NewRequestPage } from './requests/NewRequestPage.js';
import { PortalsPage } from './requests/PortalsPage.js';
import {
  ApprovalsPage,
  DepartmentRequestsPage,
  MyRequestsPage,
  RequestGroupPage,
  TeamRequestsPage,
} from './requests/RequestLists.js';
import { RequestPage } from './requests/RequestPage.js';
import { OutOfOfficePage } from './settings/OutOfOfficePage.js';
import { SettingsTabs } from './settings/SettingsTabs.js';
import { AppearancePage } from './settings/AppearancePage.js';
import { SlackPage } from './settings/SlackPage.js';
import { TokensPage } from './settings/TokensPage.js';
import { Link, usePathname } from './router.js';

const LAYOUTS = { issues: 'list', board: 'board', timeline: 'timeline' } as const;

export function App({ me, onSignOut }: { me: MeResponse; onSignOut: () => void }) {
  const { t } = useTranslation();
  const path = usePathname();
  const adminSection = /^\/admin(?:\/([A-Za-z]+))?\/?$/.exec(path);
  const teamPage = /^\/teams\/([A-Za-z0-9]+)\/(issues|board|timeline)\/?$/.exec(path);
  const triagePage = /^\/teams\/([A-Za-z0-9]+)\/triage\/?$/.exec(path);
  const cyclesPage = /^\/teams\/([A-Za-z0-9]+)\/cycles(?:\/(current|upcoming))?\/?$/.exec(path);
  const cyclePage = /^\/cycles\/([0-9a-f-]{36})\/?$/.exec(path);
  const projectPage = /^\/projects\/([0-9a-f-]{36})\/?$/.exec(path);
  const initiativePage = /^\/initiatives\/([0-9a-f-]{36})\/?$/.exec(path);
  const teamViews = /^\/teams\/([A-Za-z0-9]+)\/views\/?$/.exec(path);
  const teamProjects = /^\/teams\/([A-Za-z0-9]+)\/projects\/?$/.exec(path);
  const teamRequests = /^\/teams\/([A-Za-z0-9]+)\/requests\/?$/.exec(path);
  const teamIntegrations = /^\/teams\/([A-Za-z0-9]+)\/settings\/?$/.exec(path);
  const managedTeam = teamIntegrations
    ? me.departments
        .flatMap((d) => d.teams)
        .find((team) => team.manage && team.key === teamIntegrations[1]!.toUpperCase())
    : undefined;
  const departmentRequests = /^\/departments\/([0-9a-f-]{36})\/requests\/?$/.exec(path);
  const newRequest = /^\/portals\/new\/([0-9a-f-]{36})\/?$/.exec(path);
  const newGroup = /^\/portals\/group\/([0-9a-f,-]+)\/?$/.exec(path);
  const requestPage = /^\/requests\/(REQ-\d+)\/?$/i.exec(path);
  const groupPage = /^\/request-groups\/(REQ-G-\d+)\/?$/i.exec(path);
  const whiteboardPage = /^\/whiteboards\/([0-9a-f-]{36})\/?$/.exec(path);
  const wikiSpace = /^\/wiki\/([0-9a-f-]{36})\/?$/.exec(path);
  const wikiMap = /^\/wiki\/map(?:\/([0-9a-f-]{36}))?\/?$/.exec(path);
  const wikiPage = /^\/wiki\/page\/([0-9a-f-]{36})(\/edit)?\/?$/.exec(path);
  const issuePage = /^\/issue\/([A-Za-z0-9]+-\d+)\/?$/.exec(path);
  const canAdminister = adminSections(me.organizationPermissions).length > 0;
  const counts = useInboxCounts(me.member.id);
  const [searching, setSearching] = useCommandPalette();
  const [sidebarCollapsed, toggleSidebar, closeSidebar] = useSidebarCollapsed();
  const narrow = useNarrowScreen();
  // On phones the sidebar is a drawer: following a link or turning to phone size closes it.
  useEffect(() => {
    if (narrow) closeSidebar();
  }, [path, narrow, closeSidebar]);
  useEffect(() => {
    if (!narrow || sidebarCollapsed) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeSidebar();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [narrow, sidebarCollapsed, closeSidebar]);

  return (
    // dvh: on phones the browser bars come and go, and 100vh would hide the bottom of the page.
    <div className="flex h-dvh">
      {searching && <CommandPalette onClose={() => setSearching(false)} />}
      <Sidebar
        workspaceName={me.workspace.companyName}
        inboxCount={counts.unread}
        pendingApprovals={counts.approvals}
        onSearch={() => setSearching(true)}
        departments={me.departments}
        showAdmin={canAdminister}
        currentPath={path}
        collapsed={sidebarCollapsed}
        onToggleCollapsed={toggleSidebar}
        overlay={narrow}
        footer={
          <div className="flex items-center justify-between gap-2 px-2">
            <Link
              href="/settings/appearance"
              title={t('appearance.openSettings')}
              className="truncate text-ink hover:underline"
            >
              {me.member.name}
            </Link>
            <button
              type="button"
              onClick={onSignOut}
              className="rounded-md px-2 py-1 text-xs hover:bg-hover hover:text-ink"
            >
              {t('auth.signOut')}
            </button>
          </div>
        }
      />
      <div className="flex min-w-0 flex-1 flex-col overflow-y-auto">
        <UpdateBanner isAdmin={me.organizationPermissions.includes('org.manage')} />
        {adminSection ? (
          <AdminPage me={me} section={adminSection[1]} />
        ) : teamPage ? (
          <TeamIssuesPage
            key={teamPage[1]}
            teamKey={teamPage[1]!.toUpperCase()}
            view={LAYOUTS[teamPage[2] as keyof typeof LAYOUTS]}
          />
        ) : cyclesPage ? (
          <CyclesPage
            key={path}
            teamKey={cyclesPage[1]!.toUpperCase()}
            filter={(cyclesPage[2] as 'current' | 'upcoming' | undefined) ?? 'all'}
          />
        ) : path === '/initiatives' ? (
          <InitiativesPage canCreate={me.organizationPermissions.includes('initiative.manage')} />
        ) : initiativePage ? (
          <InitiativePage key={initiativePage[1]} initiativeId={initiativePage[1]!} />
        ) : path === '/wiki' ? (
          <WikiHome />
        ) : wikiMap ? (
          <WikiMap
            key={wikiMap[1] ?? 'all'}
            {...(wikiMap[1] ? { departmentId: wikiMap[1] } : {})}
          />
        ) : wikiSpace ? (
          <WikiSpacePage key={wikiSpace[1]} departmentId={wikiSpace[1]!} />
        ) : wikiPage ? (
          <WikiPageScreen key={wikiPage[1]} id={wikiPage[1]!} edit={Boolean(wikiPage[2])} />
        ) : path === '/whiteboards' ? (
          <WhiteboardsPage />
        ) : whiteboardPage ? (
          <WhiteboardPage key={whiteboardPage[1]} id={whiteboardPage[1]!} />
        ) : path === '/views' ? (
          <ViewsPage />
        ) : teamViews ? (
          <ViewsPage key={teamViews[1]} teamKey={teamViews[1]!.toUpperCase()} />
        ) : path === '/projects' ? (
          <ProjectsPage />
        ) : teamProjects ? (
          <ProjectsPage key={teamProjects[1]} teamKey={teamProjects[1]!.toUpperCase()} />
        ) : projectPage ? (
          <ProjectPage key={projectPage[1]} projectId={projectPage[1]!} />
        ) : cyclePage ? (
          <CyclePage key={cyclePage[1]} cycleId={cyclePage[1]!} />
        ) : triagePage ? (
          <TriagePage key={triagePage[1]} teamKey={triagePage[1]!.toUpperCase()} />
        ) : teamRequests ? (
          <TeamRequestsPage key={teamRequests[1]} teamKey={teamRequests[1]!.toUpperCase()} />
        ) : managedTeam ? (
          <TeamSettingsPage key={managedTeam.id} teamKey={managedTeam.key} />
        ) : departmentRequests ? (
          <DepartmentRequestsPage
            key={departmentRequests[1]}
            departmentId={departmentRequests[1]!}
          />
        ) : path === '/portals' ? (
          <PortalsPage />
        ) : newRequest ? (
          <NewRequestPage key={newRequest[1]} typeIds={[newRequest[1]!]} />
        ) : newGroup ? (
          <NewRequestPage key={newGroup[1]} typeIds={newGroup[1]!.split(',')} />
        ) : requestPage ? (
          <RequestPage key={requestPage[1]} identifier={requestPage[1]!.toUpperCase()} />
        ) : groupPage ? (
          <RequestGroupPage key={groupPage[1]} identifier={groupPage[1]!.toUpperCase()} />
        ) : path === '/settings/tokens' ? (
          <div className="flex flex-col">
            <SettingsTabs path={path} />
            <TokensPage />
          </div>
        ) : path === '/settings/out-of-office' ? (
          <div className="flex flex-col">
            <SettingsTabs path={path} />
            <OutOfOfficePage memberId={me.member.id} />
          </div>
        ) : path === '/settings/slack' ? (
          <div className="flex flex-col">
            <SettingsTabs path={path} />
            <SlackPage />
          </div>
        ) : path === '/settings/appearance' ? (
          <div className="flex flex-col">
            <SettingsTabs path={path} />
            <AppearancePage defaultLocale={me.workspace.defaultLocale} />
          </div>
        ) : path === '/inbox' ? (
          <InboxPage memberId={me.member.id} />
        ) : path === '/my-requests' ? (
          <MyRequestsPage />
        ) : path === '/approvals' ? (
          <ApprovalsPage />
        ) : path === '/help' ? (
          <HelpPage />
        ) : issuePage ? (
          <IssuePage key={issuePage[1]} identifier={issuePage[1]!.toUpperCase()} />
        ) : path === '/my-issues' ? (
          <MyIssuesPage />
        ) : (
          <main className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
            <h1 className="text-xl font-semibold">{t('home.title')}</h1>
            <p className="text-ink-muted">{t('home.hint')}</p>
          </main>
        )}
      </div>
    </div>
  );
}
