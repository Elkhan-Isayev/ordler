import {
  Ban,
  BadgeCheck,
  Bot,
  BookOpen,
  CalendarPlus,
  ChartLine,
  CircleCheck,
  Inbox,
  IterationCw,
  KeyRound,
  Languages,
  ListFilter,
  ListPlus,
  Network,
  Send,
  Shapes,
  Stamp,
  Table,
  Undo2,
  UserPlus,
  UsersRound,
  type LucideIcon,
} from 'lucide-react';

export type HelpSection = 'account' | 'requests' | 'work' | 'knowledge' | 'agents' | 'admin';

export interface HelpTopic {
  /** Anchor on /help and the clip's file name; titles live under `help.topics.<id>`. */
  id: string;
  section: HelpSection;
  icon: LucideIcon;
  /** Recorded by scripts/help-clips; a missing file shows "coming soon" instead. */
  clip?: string;
  /** Written steps under the clip (`help.steps.<id>`), for tasks people must find unaided. */
  steps?: boolean;
}

export const HELP_SECTIONS: HelpSection[] = [
  'account',
  'requests',
  'work',
  'knowledge',
  'agents',
  'admin',
];

/** Served from apps/web/public/help, so clips ship inside the image and work offline. */
const clip = (id: string) => `/help/${id}.webm`;

export const HELP_TOPICS: HelpTopic[] = (
  [
    { id: 'language-change', section: 'account', icon: Languages, steps: true },
    { id: 'request-other-department', section: 'requests', icon: Send },
    { id: 'request-receive', section: 'requests', icon: Inbox },
    { id: 'request-several-departments', section: 'requests', icon: Network },
    { id: 'request-add-approvals', section: 'requests', icon: UserPlus },
    { id: 'approval-decide', section: 'requests', icon: Stamp },
    { id: 'issue-create', section: 'work', icon: CircleCheck },
    { id: 'issue-blocking', section: 'work', icon: Ban },
    { id: 'cycle-enable', section: 'work', icon: IterationCw },
    { id: 'cycle-add-issue', section: 'work', icon: CalendarPlus },
    { id: 'cycle-from-backlog', section: 'work', icon: ListPlus },
    { id: 'cycle-to-backlog', section: 'work', icon: Undo2 },
    { id: 'cycle-progress', section: 'work', icon: ChartLine },
    { id: 'cycle-board-assignee', section: 'work', icon: ListFilter },
    { id: 'wiki-page', section: 'knowledge', icon: BookOpen },
    { id: 'whiteboard-diagram', section: 'knowledge', icon: Shapes },
    { id: 'wiki-table', section: 'knowledge', icon: Table },
    { id: 'mcp-connect-claude', section: 'agents', icon: Bot },
    { id: 'mcp-token', section: 'agents', icon: KeyRound },
    { id: 'department-head', section: 'admin', icon: BadgeCheck },
    { id: 'team-members', section: 'admin', icon: UsersRound },
  ] satisfies Omit<HelpTopic, 'clip'>[]
).map((topic) => ({ ...topic, clip: clip(topic.id) }));
