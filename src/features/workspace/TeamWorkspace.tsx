import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type FormEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ArrowLeftRight, Bot, BookOpen, CalendarDays, Check, ClipboardList, Filter, Folder, GripVertical, Newspaper, Megaphone, MessageCircle, Trash2, X, Paperclip, ExternalLink, Video, Maximize2, Minimize2, FileUp, MoreHorizontal, HelpCircle, Send, type LucideProps, type LucideIcon } from 'lucide-react';
import {
  activityTypeLabels,
  activityFlowLabels,
  activityFlowStages,
  activityPriorityLabels,
  addDays,
  buildCycleWeeksInRange,
  canManageActivity,
  canUpdateActivityWeek,
  formatFullDate,
  formatShortDate,
  formatWeekRange,
  generalStatusLabels,
  getGeneralStatus,
  isActivityExpected,
  mondayOfDate,
  type Activity,
  type ActivityAttachment,
  type ActivityFlowStatus,
  type ActivityPriority,
  type ActivityWipLimit,
  type ActivityType,
  type Area,
  type GeneralStatus,
  type MemberProfile,
  type WeeklyStatus,
  type WeeklyUpdate,
} from './domain';
import ProfileMenu from '../profile/ProfileMenu';
import LiveVisualEditor, { useDesktopEditor, type EditorPage } from '../developer/LiveVisualEditor';
import SharedContentWorkspace from './SharedContentWorkspace';
import TeamChat from './TeamChat';
import TeamCalendar from './TeamCalendar';
import ManualFunctions from './ManualFunctions';
import AvailabilityWorkspace from './AvailabilityWorkspace';
import MeetingsWorkspace from './MeetingsWorkspace';
import WeeklyActivityCard, { type WeeklyReportDraft } from './WeeklyActivityCard';
import PerformancePanel from '../dashboard/PerformancePanel';
import { flushPendingWorkspacePushEvents, notifyActivityChange, notifyWorkspacePush } from '../../lib/notifications';
import SolmariaWorkspace from "./SolmariaWorkspace";
import './workspace.css';
import './workspace-redesign.css';
import './workspace-home.css';

type TeamWorkspaceProps = {
  client: SupabaseClient;
  userId: string;
  profile: MemberProfile;
  theme: 'light' | 'dark';
  onThemeChange: (theme: 'light' | 'dark') => void;
  onRefreshProfile: () => void | Promise<void>;
  isDeveloper: boolean;
  onLogout: () => void;
};

type WorkspaceChannel = { id: string; slug: string; name: string; icon: string; is_open: boolean; area_id: string | null };
type TeamSettings = { cycle_start: string; cycle_end: string | null };
type ActivityMember = Pick<MemberProfile, 'user_id' | 'full_name' | 'avatar_path' | 'area_id' | 'role' | 'status'>;
type ActivityMutation = {
  area_id: string;
  name: string;
  description: string;
  activity_type: ActivityType;
  frequency: string;
  execution_condition: string;
  responsible_name: string;
  responsible_user_id: string | null;
  start_date: string | null;
  due_date: string | null;
  expected_deliverable: string;
  notes: string;
  priority: ActivityPriority;
  effort_points: number | null;
};
type FilterState = {
  search: string;
  responsible: string;
  area: string;
  type: string;
  status: string;
  from: string;
  to: string;
};
type ActivityFormState = {
  area_id: string;
  name: string;
  description: string;
  activity_type: ActivityType;
  frequency: string;
  execution_condition: string;
  responsible_name: string;
  responsible_user_id: string;
  start_date: string;
  due_date: string;
  expected_deliverable: string;
  notes: string;
  priority: ActivityPriority;
  effort_points: string;
};
type AttachmentSubmission = { files: File[]; driveName: string; driveUrl: string };
type WeeklyDraft = WeeklyReportDraft;
type WorkspaceTab = 'home' | 'activities' | 'agenda' | 'conversations' | 'membersChat' | 'files' | 'manual' | 'solmaria';
type HelpChatMessage = { role: 'user' | 'assistant'; content: string };
type AgendaSubtab = 'calendar' | 'availability' | 'meetings';
type WorkspaceTabIcon = LucideIcon;
type PushDeepLink =
  | { type: 'chat'; messageId: string; conversationId: string | null; conversationType: 'team' | 'group' | 'direct' }
  | { type: 'announcement' | 'activity'; itemId: string }
  | { type: 'calendar'; itemId: string; date: string | null };
type WeekCalendarEvent = {
  id: string;
  title: string;
  event_kind: string;
  event_scope: 'internal' | 'external';
  event_date: string;
  start_time: string | null;
  location: string;
};
const workspaceTabs: { id: WorkspaceTab; label: string; icon: WorkspaceTabIcon }[] = [
  { id: 'home', label: 'Feed', icon: Newspaper },
  { id: 'activities', label: 'Atividades', icon: ClipboardList },
  { id: 'agenda', label: 'Calendário', icon: CalendarDays },
  { id: 'conversations', label: 'Comunicados', icon: Megaphone },
  { id: 'files', label: 'Arquivos', icon: Folder },
  { id: 'manual', label: 'Normas', icon: BookOpen },
  { id: 'solmaria', label: 'SolMar.IA', icon: Bot },
];

const defaultFilters: FilterState = {
  search: '', responsible: '', area: '', type: '', status: '', from: '', to: '',
};

function parsePushDeepLink(): PushDeepLink | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const isUuid = (value: string | null): value is string => Boolean(value && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value));
  const type = params.get('push');
  if (type === 'chat') {
    const messageId = params.get('message_id');
    const rawConversationId = params.get('conversation_id');
    const conversationType = params.get('conversation_type');
    if (!isUuid(messageId) || (rawConversationId && !isUuid(rawConversationId))) return null;
    if (conversationType !== 'team' && conversationType !== 'group' && conversationType !== 'direct') return null;
    if (conversationType !== 'team' && !rawConversationId) return null;
    return { type, messageId, conversationId: rawConversationId, conversationType };
  }
  if (type === 'announcement' || type === 'activity') {
    const itemId = params.get('item_id');
    return isUuid(itemId) ? { type, itemId } : null;
  }
  if (type === 'calendar') {
    const itemId = params.get('item_id');
    const date = params.get('date');
    if (!isUuid(itemId) || (date && !/^\d{4}-\d{2}-\d{2}$/.test(date))) return null;
    return { type, itemId, date };
  }
  return null;
}

function tabForPush(target: PushDeepLink | null): WorkspaceTab {
  if (!target) return 'home';
  if (target.type === 'chat') return 'home';
  if (target.type === 'announcement') return 'conversations';
  if (target.type === 'activity') return 'activities';
  return 'agenda';
}

function workspaceRouteFromUrl(): { tab: WorkspaceTab; agendaSubtab: AgendaSubtab } {
  const params = new URLSearchParams(window.location.search);
  const pushTarget = parsePushDeepLink();
  const route = params.get('tab');
  let tab: WorkspaceTab;
  if (pushTarget) tab = tabForPush(pushTarget);
  else if (route === 'activities') tab = 'activities';
  else if (route === 'calendar' || route === 'availability' || route === 'meetings') tab = 'agenda';
  else if (route === 'announcements') tab = 'conversations';
  else if (route === 'files') tab = 'files';
  else if (route === 'norms') tab = 'manual';
  else if (route === 'inventory' || route === 'ecoceleris') tab = 'solmaria';
  else if (route === 'solmaria' || ['connected', 'error'].includes(params.get('drive') || '')) tab = 'solmaria';
  else if (route === 'chat') tab = 'membersChat';
  else tab = 'home';
  const agendaSubtab: AgendaSubtab = route === 'availability'
    ? 'availability'
    : route === 'meetings' ? 'meetings' : 'calendar';
  return { tab, agendaSubtab };
}

function workspaceRouteKey(tab: WorkspaceTab, agendaSubtab: AgendaSubtab): string {
  if (tab === 'home' || tab === 'membersChat') return 'feed';
  if (tab === 'agenda') return agendaSubtab;
  if (tab === 'activities') return 'activities';
  if (tab === 'conversations') return 'announcements';
  if (tab === 'files') return 'files';
  if (tab === 'solmaria') return 'solmaria';
  return 'norms';
}

function writeWorkspaceRoute(tab: WorkspaceTab, agendaSubtab: AgendaSubtab, replace = false): void {
  const url = new URL(window.location.href);
  url.searchParams.delete('public');
  const currentRoute=url.searchParams.get('tab');
  url.searchParams.set('tab', replace&&tab==='solmaria'&&(currentRoute==='inventory'||currentRoute==='ecoceleris')?currentRoute:workspaceRouteKey(tab, agendaSubtab));
  for (const key of ['push', 'item_id', 'message_id', 'conversation_id', 'conversation_type', 'date']) {
    url.searchParams.delete(key);
  }
  const href = `${url.pathname}${url.search}${url.hash}`;
  if (replace) window.history.replaceState(window.history.state, '', href);
  else window.history.pushState({ ...window.history.state, workspaceTab: true }, '', href);
}

function ClockWithArrowsIcon({ size = 20, className }: LucideProps) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M3.5 12.5L11 5M3.5 12.5H17.5V8M3.5 12.5V19" stroke="#0877C9" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M44.5 35.5L37 43M44.5 35.5H30.5V40M44.5 35.5V29" stroke="#0877C9" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="24" cy="24" r="16.5" fill="#EAF5FF" stroke="#0877C9" strokeWidth="3" />
      <path d="M24 13.5V24L31 28" stroke="#0877C9" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="24" cy="24" r="2.2" fill="#0877C9" />
    </svg>
  );
}

const defaultCycleStart = '2026-11-09';
const defaultCycleEnd = '2027-12-22';
const defaultCycleWeeks = 60;

const kanbanColumnDefinitions: { key: string; label: string; statuses: ActivityFlowStatus[] }[] = [
  { key: 'backlog', label: 'Backlog', statuses: ['backlog'] },
  { key: 'ready', label: 'A fazer', statuses: ['ready'] },
  { key: 'in_progress', label: 'Fazendo', statuses: ['in_progress', 'blocked'] },
  { key: 'done', label: 'Feito', statuses: ['done'] },
];

const activityFlowTransitions: Record<ActivityFlowStatus, ActivityFlowStatus[]> = {
  backlog: ['ready', 'in_progress', 'blocked', 'done'],
  ready: ['backlog', 'in_progress', 'blocked', 'done'],
  in_progress: ['backlog', 'ready', 'blocked', 'done'],
  blocked: ['backlog', 'ready', 'in_progress', 'done'],
  done: ['backlog', 'ready', 'in_progress', 'blocked'],
};

function kanbanColumnForStatus(status: ActivityFlowStatus): string {
  return kanbanColumnDefinitions.find((column) => column.statuses.includes(status))?.key ?? 'backlog';
}

function errorText(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    return error.message;
  }
  return 'Ocorreu um erro inesperado. Confira sua conexão e tente novamente.';
}

type CycleUpdateResult = { updates: WeeklyUpdate[]; detailsMigrationAvailable: boolean };

async function fetchPagedWeeklyRows(client: SupabaseClient, start: string, end: string, columns: string): Promise<Record<string, unknown>[]> {
  const allUpdates: Record<string, unknown>[] = [];
  const pageSize = 1000;
  let offset = 0;

  while (true) {
    const { data, error } = await client
      .from('weekly_updates')
      .select(columns)
      .gte('week_start', start)
      .lte('week_start', end)
      .order('week_start', { ascending: true })
      .range(offset, offset + pageSize - 1);
    if (error) throw error;
    const page = (data ?? []) as unknown as Record<string, unknown>[];
    allUpdates.push(...page);
    if (page.length < pageSize) break;
    offset += pageSize;
  }

  return allUpdates;
}

function isMissingWeeklyDetailsColumn(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: unknown; message?: unknown };
  const code = typeof candidate.code === 'string' ? candidate.code : '';
  const message = typeof candidate.message === 'string' ? candidate.message : '';
  return ['42703', 'PGRST204'].includes(code) || /column .* does not exist|could not find .*column|schema cache/i.test(message);
}

async function fetchCycleUpdates(client: SupabaseClient, start: string, end: string): Promise<CycleUpdateResult> {
  const currentColumns = 'id,activity_id,week_start,status,justification,completed_work,pending_work,difficulties,dependency_notes,next_action,updated_by,updated_at';
  try {
    const rows = await fetchPagedWeeklyRows(client, start, end, currentColumns);
    return { updates: rows as unknown as WeeklyUpdate[], detailsMigrationAvailable: true };
  } catch (error) {
    if (!isMissingWeeklyDetailsColumn(error)) throw error;
    const legacyRows = await fetchPagedWeeklyRows(client, start, end, 'id,activity_id,week_start,status,justification,updated_by,updated_at');
    const updates = legacyRows.map((row) => ({
      ...row,
      completed_work: '',
      pending_work: '',
      difficulties: '',
      dependency_notes: '',
      next_action: '',
    })) as unknown as WeeklyUpdate[];
    return { updates, detailsMigrationAvailable: false };
  }
}

function makeFormState(activity: Activity | null, firstAreaId: string): ActivityFormState {
  if (!activity) {
    return {
      area_id: firstAreaId,
      name: '',
      description: '',
      activity_type: 'rotina',
      frequency: 'Semanal',
      execution_condition: '',
      responsible_name: 'A definir',
      responsible_user_id: '',
      start_date: '',
      due_date: '',
      expected_deliverable: '',
      notes: '',
      priority: 'medium',
      effort_points: '',
    };
  }

  return {
    area_id: activity.area_id,
    name: activity.name,
    description: activity.description,
    activity_type: activity.activity_type,
    frequency: activity.frequency,
    execution_condition: activity.execution_condition,
    responsible_name: activity.responsible_name,
    responsible_user_id: activity.responsible_user_id ?? '',
    start_date: activity.start_date ?? '',
    due_date: activity.due_date ?? '',
    expected_deliverable: activity.expected_deliverable,
    notes: activity.notes,
    priority: activity.priority,
    effort_points: activity.effort_points === null ? '' : String(activity.effort_points),
  };
}

function buildMutation(form: ActivityFormState, members: ActivityMember[]): ActivityMutation {
  const linkedMember = members.find((member) => member.user_id === form.responsible_user_id);
  return {
    area_id: form.area_id,
    name: form.name.trim(),
    description: form.description.trim(),
    activity_type: form.activity_type,
    frequency: form.frequency.trim(),
    execution_condition: form.execution_condition.trim(),
    responsible_name: linkedMember?.full_name || form.responsible_name.trim() || 'A definir',
    responsible_user_id: form.responsible_user_id || null,
    start_date: form.start_date || null,
    due_date: form.due_date || null,
    expected_deliverable: form.expected_deliverable.trim(),
    notes: form.notes.trim(),
    priority: form.priority,
    effort_points: form.effort_points === '' ? null : Number(form.effort_points),
  };
}

function validateActivity(form: ActivityFormState): string | null {
  if (!form.area_id) return 'Selecione uma área.';
  if (!form.name.trim()) return 'Informe o nome da atividade.';
  // Marcos podem ser registrados sem datas; o planejamento será preenchido depois.
  if (form.activity_type === 'pontual' && !form.due_date) {
    return 'Para uma atividade Pontual, preencha o prazo.';
  }
  if (form.activity_type === 'pontual' && !form.due_date) {
    return 'Para uma atividade Pontual, preencha o prazo.';
  }
  if (form.activity_type === 'rotina' && !['Semanal', 'Quinzenal', 'Mensal'].includes(form.frequency)) {
    return 'Escolha uma frequência válida para a Rotina.';
  }
  if (form.activity_type === 'condicional' && !form.execution_condition.trim()) {
    return 'Informe a condição para executar esta atividade.';
  }
  if (form.start_date && form.due_date && form.start_date > form.due_date) {
    return 'A data inicial não pode ser posterior ao prazo.';
  }
  return null;
}

const ACTIVITY_FILE_TYPES: Record<string, { mime: string; extension: string }> = {
  'image/jpeg': { mime: 'image/jpeg', extension: 'jpg' }, 'image/png': { mime: 'image/png', extension: 'png' },
  'image/gif': { mime: 'image/gif', extension: 'gif' }, 'image/webp': { mime: 'image/webp', extension: 'webp' },
  'image/heic': { mime: 'image/heic', extension: 'heic' }, 'image/heif': { mime: 'image/heif', extension: 'heif' },
  'application/pdf': { mime: 'application/pdf', extension: 'pdf' }, 'text/plain': { mime: 'text/plain', extension: 'txt' },
  'text/csv': { mime: 'text/csv', extension: 'csv' }, 'application/msword': { mime: 'application/msword', extension: 'doc' },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', extension: 'docx' },
  'application/vnd.ms-excel': { mime: 'application/vnd.ms-excel', extension: 'xls' },
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', extension: 'xlsx' },
  'application/vnd.ms-powerpoint': { mime: 'application/vnd.ms-powerpoint', extension: 'ppt' },
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', extension: 'pptx' },
};
function safeDriveUrl(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' || url.username || url.password || !['drive.google.com', 'docs.google.com'].includes(url.hostname.toLowerCase())) return null;
    return url.href;
  } catch { return null; }
}

export default function TeamWorkspace({ client, userId, profile, theme, onThemeChange, isDeveloper, onLogout }: TeamWorkspaceProps) {
  const [visualEditorOpen, setVisualEditorOpen] = useState(false);
  const editorDesktopAvailable = useDesktopEditor();
  const [customPages,setCustomPages]=useState<EditorPage[]>([]);
  const [customPage,setCustomPage]=useState<string|null>(null);
  const [pushTarget] = useState<PushDeepLink | null>(() => parsePushDeepLink());
  const [meetingInviteId] = useState<string | null>(() => {
    const value = new URLSearchParams(window.location.search).get('meeting');
    return value && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value) ? value : null;
  });
  const [tab, setTab] = useState<WorkspaceTab>(() => workspaceRouteFromUrl().tab);
  const [resourceAnalysisRequested] = useState(() => ['inventory','ecoceleris'].includes(new URLSearchParams(window.location.search).get('tab') || ''));
  const [bscDashboardRequested] = useState(() => new URLSearchParams(window.location.search).get('tab')==='ecoceleris');
  const [workspacePopupOpen, setWorkspacePopupOpen] = useState(() => workspaceRouteFromUrl().tab !== 'home');
  const [meetingsOpen, setMeetingsOpen] = useState(() => Boolean(meetingInviteId) || new URLSearchParams(window.location.search).get('tab') === 'meetings');
  const [meetingsFullscreen, setMeetingsFullscreen] = useState(false);
  const [chatOpen, setChatOpen] = useState(() => pushTarget?.type === 'chat' || new URLSearchParams(window.location.search).get('tab') === 'chat');
  const [helpOpen, setHelpOpen] = useState(false);
  const [helpMessages, setHelpMessages] = useState<HelpChatMessage[]>([
    { role: 'assistant', content: 'Olá! Sou o assistente do Team Celeris. 🤖\n\nPosso orientar você sobre as funções do aplicativo, explicar onde encontrar cada recurso e mostrar o passo a passo. O que você precisa fazer?' },
  ]);
  const [helpDraft, setHelpDraft] = useState('');
  const [helpSending, setHelpSending] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const desktopMoreTriggerRef = useRef<HTMLButtonElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!moreMenuOpen) return;
    const trigger = desktopMoreTriggerRef.current;
    const menu = moreMenuRef.current;
    if (!trigger || !menu) return;
    const media = window.matchMedia('(min-width:901px)');
    const sidebar = trigger.closest<HTMLElement>('.workspace-app-sidebar');
    const placeMenu = () => {
      if (!media.matches) return;
      const button = trigger.getBoundingClientRect();
      const edge = sidebar?.getBoundingClientRect().right ?? button.right;
      const width = menu.getBoundingClientRect().width;
      const height = menu.getBoundingClientRect().height;
      const viewportWidth = document.documentElement.clientWidth;
      const viewportHeight = window.innerHeight;
      const left = Math.max(8, Math.min(edge + 6, viewportWidth - width - 8));
      // Align the top to the trigger; shift only as much as necessary to fit.
      const top = Math.max(8, Math.min(button.top, viewportHeight - height - 8));
      menu.style.setProperty('--desktop-more-left', left + 'px');
      menu.style.setProperty('--desktop-more-top', top + 'px');
    };
    placeMenu();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(placeMenu) : null;
    observer?.observe(trigger);
    observer?.observe(menu);
    if (sidebar) observer?.observe(sidebar);
    if (trigger.parentElement) observer?.observe(trigger.parentElement);
    window.addEventListener('resize', placeMenu);
    window.addEventListener('scroll', placeMenu, true);
    media.addEventListener('change', placeMenu);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', placeMenu);
      window.removeEventListener('scroll', placeMenu, true);
      media.removeEventListener('change', placeMenu);
    };
  }, [moreMenuOpen]);
  const [activeChannel, setActiveChannel] = useState<WorkspaceChannel | null>(null);
  const [manualSection, setManualSection] = useState<'normas' | 'funcoes'>('funcoes');
  const [chatTargetUserId, setChatTargetUserId] = useState<string | null>(null);
  const [chatReturnTab] = useState<WorkspaceTab>('home');
  const [chatCreateGroupRequest, setChatCreateGroupRequest] = useState(false);
  const [agendaSubtab, setAgendaSubtab] = useState<AgendaSubtab>(() => workspaceRouteFromUrl().agendaSubtab);
  const [activityFiltersOpen, setActivityFiltersOpen] = useState(false);
  const [meetingRoomActive, setMeetingRoomActive] = useState(false);
  const [meetingRoomTitle, setMeetingRoomTitle] = useState('');
  const handleRoomActiveChange = useCallback((active: boolean, roomTitle?: string) => {
    setMeetingRoomActive(active);
    setMeetingRoomTitle(active ? roomTitle || 'Reunião em andamento' : '');
  }, []);
  const [activities, setActivities] = useState<Activity[]>([]);
  const [activityAttachments, setActivityAttachments] = useState<ActivityAttachment[]>([]);
  const [attachmentUrls, setAttachmentUrls] = useState<Record<string, string>>({});
  const [wipLimits, setWipLimits] = useState<ActivityWipLimit[]>([]);
  const [savingFlowId, setSavingFlowId] = useState<string | null>(null);
  const [draggedActivityId, setDraggedActivityId] = useState<string | null>(null);
  const [dragOverColumnId, setDragOverColumnId] = useState<string | null>(null);
  const [flowTargetById, setFlowTargetById] = useState<Record<string, ActivityFlowStatus | ''>>({});
  const [blockedReasonById, setBlockedReasonById] = useState<Record<string, string>>({});
  const [wipAreaEditor, setWipAreaEditor] = useState('');
  const [wipDrafts, setWipDrafts] = useState<Record<string, string>>({});
  const [savingWipKey, setSavingWipKey] = useState<string | null>(null);
  const [driveDraftById, setDriveDraftById] = useState<Record<string, { name: string; url: string }>>({});
  const [weekCalendarEvents, setWeekCalendarEvents] = useState<WeekCalendarEvent[]>([]);
  const [weekEventsLoading, setWeekEventsLoading] = useState(false);
  const [weekEventsError, setWeekEventsError] = useState(false);
  const [calendarFocusDate, setCalendarFocusDate] = useState<string | undefined>(() => pushTarget?.type === 'calendar' ? pushTarget.date ?? undefined : undefined);
  const [areas, setAreas] = useState<Area[]>([]);
  const [members, setMembers] = useState<ActivityMember[]>([]);
  const [displayName, setDisplayName] = useState(profile.full_name || 'Integrante');
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [updates, setUpdates] = useState<WeeklyUpdate[]>([]);
  const [cycleStart, setCycleStart] = useState(defaultCycleStart);
  const [cycleEndDate, setCycleEndDate] = useState(defaultCycleEnd);
  const [periodMigrationAvailable, setPeriodMigrationAvailable] = useState(true);
  const [weeklyDetailsMigrationAvailable, setWeeklyDetailsMigrationAvailable] = useState(true);
  const [feedAllPeriod, setFeedAllPeriod] = useState(false);
  const [selectedWeekStart, setSelectedWeekStart] = useState(mondayOfDate(new Date(`${defaultCycleStart}T00:00:00.000Z`)));
  const [filters, setFilters] = useState<FilterState>(defaultFilters);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [savingActivity, setSavingActivity] = useState(false);
  const activityImportInput = useRef<HTMLInputElement>(null);
  const [importingActivities, setImportingActivities] = useState(false);
  const [removingActivityId, setRemovingActivityId] = useState<string | null>(null);
  const [confirmRemoveActivityId, setConfirmRemoveActivityId] = useState<string | null>(null);
  const [savingWeeklyId, setSavingWeeklyId] = useState<string | null>(null);
  const [dialogActivity, setDialogActivity] = useState<Activity | null | false>(false);
  const [periodDialogOpen, setPeriodDialogOpen] = useState(false);
  const [savingPeriod, setSavingPeriod] = useState(false);
  const [periodError, setPeriodError] = useState('');
  const [drafts, setDrafts] = useState<Record<string, WeeklyDraft>>({});
  const [draftWeekStart, setDraftWeekStart] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [feedback, setFeedback] = useState('');
  const [pushTargetNotice, setPushTargetNotice] = useState('');
  const [dialogError, setDialogError] = useState('');

  const helpCurrentSection = tab === 'agenda'
    ? `Agenda / ${agendaSubtab === 'calendar' ? 'Calendário' : agendaSubtab === 'availability' ? 'Disponibilidades' : 'Reuniões'}`
    : tab === 'home' ? 'Feed'
    : tab === 'activities' ? 'Atividades'
    : tab === 'conversations' ? 'Comunicados'
    : tab === 'membersChat' ? 'Chat'
    : tab === 'files' ? 'Arquivos'
    : tab === 'manual' ? 'Normas'
    : tab === 'solmaria' ? 'SolMar.IA'
    : 'Workspace';

  async function sendHelpMessage(rawQuestion: string) {
    const question = rawQuestion.trim();
    if (!question || helpSending) return;
    const userMessage: HelpChatMessage = { role: 'user', content: question };
    const nextMessages = [...helpMessages, userMessage].slice(-12);
    setHelpMessages((current) => [...current, userMessage]);
    setHelpDraft('');
    setHelpSending(true);
    try {
      const { data, error } = await client.auth.getSession();
      if (error || !data.session?.access_token) throw new Error('Sua sessão expirou. Entre novamente no Team Celeris.');
      const response = await fetch('/api/help-chat', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${data.session.access_token}`,
          apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
          'x-supabase-url': import.meta.env.VITE_SUPABASE_URL,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ messages: nextMessages, current_section: helpCurrentSection }),
      });
      const result = await response.json() as { reply?: string; error?: string };
      if (!response.ok || !result.reply) throw new Error(result.error || 'Não consegui responder agora. Tente novamente.');
      setHelpMessages((current) => [...current, { role: 'assistant', content: result.reply || '' }]);
    } catch (error) {
      setHelpMessages((current) => [...current, {
        role: 'assistant',
        content: error instanceof Error ? error.message : 'Ocorreu um erro ao acessar a ajuda inteligente.',
      }]);
    } finally {
      setHelpSending(false);
    }
  }

  function submitHelpMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void sendHelpMessage(helpDraft);
  }

  useEffect(() => {
    let active = true;
    client.from('workspace_channels').select('id,slug,name,icon,is_open,area_id').eq('slug', 'geral').maybeSingle()
      .then(({ data, error }) => {
        if (!active) return;
        if (error || !data) { setErrorMessage('Não foi possível carregar o espaço geral. Confira se as migrations do workspace foram aplicadas.'); return; }
        setActiveChannel(data as WorkspaceChannel);
      });
    return () => { active = false; };
  }, [client]);

  const handleInitialDirectHandled = useCallback(() => setChatTargetUserId(null), []);
  const handleCreateGroupHandled = useCallback(() => setChatCreateGroupRequest(false), []);


  async function saveProjectPeriod(start: string, end: string) {
    if (profile.role !== 'admin') return;
    if (start > end) {
      setPeriodError('A data final não pode ser anterior à data inicial.');
      return;
    }
    if (!periodMigrationAvailable) {
      setPeriodError('A migration 20261104120000_workspace_project_period.sql ainda não foi aplicada no Supabase.');
      return;
    }

    setSavingPeriod(true);
    setPeriodError('');
    try {
      const { error } = await client.from('team_settings').update({
        cycle_start: start,
        cycle_end: end,
        updated_by: userId,
      }).eq('id', 1);
      if (error) throw error;
      setPeriodDialogOpen(false);
      setFeedback('Período do projeto atualizado.');
      await loadData(true);
    } catch (error) {
      setPeriodError(`Não foi possível salvar o período. Confira a migration e sua permissão: ${errorText(error)}`);
    } finally {
      setSavingPeriod(false);
    }
  }

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    const target = pushTarget;
    if (!target || (target.type !== 'activity' && target.type !== 'announcement')) return;
    const targetType = target.type;
    const itemId = target.itemId;
    let cancelled = false;
    async function validatePushTarget() {
      if (targetType === 'activity') {
        const { data, error } = await client.from('activities').select('area_id').eq('id', itemId).maybeSingle();
        if (cancelled) return;
        if (error || !data) {
          setPushTargetNotice('Não foi possível localizar a atividade desta notificação ou sua conta não tem acesso a ela.');
          return;
        }
        return;
      }
      const { data, error } = await client.from('announcements').select('id').eq('id', itemId).maybeSingle();
      if (cancelled) return;
      if (error || !data) {
        setPushTargetNotice('Não foi possível localizar o comunicado desta notificação ou sua conta não tem acesso a ele.');
        return;
      }
    }
    void validatePushTarget();
    return () => { cancelled = true; };
  }, [client, pushTarget]);

  useEffect(() => {
    writeWorkspaceRoute(tab, agendaSubtab, true);
    const handlePopState = () => {
      const route = workspaceRouteFromUrl();
      setCustomPage(null);
      setTab(route.tab);
      setAgendaSubtab(route.agendaSubtab);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const loadData = useCallback(async (quiet = false) => {
    if (quiet) setRefreshing(true);
    else setLoading(true);
    setErrorMessage('');

    try {
      const { data: settingsData, error: settingsError } = await client
        .from('team_settings')
        .select('cycle_start,cycle_end')
        .eq('id', 1)
        .maybeSingle();
      let nextCycleStart = defaultCycleStart;
      let nextCycleEnd = defaultCycleEnd;
      if (settingsError) {
        const missingPeriodColumn = settingsError.code === '42703'
          || settingsError.code === 'PGRST204'
          || settingsError.message.toLocaleLowerCase('pt-BR').includes('cycle_end');
        if (!missingPeriodColumn) throw settingsError;
        setPeriodMigrationAvailable(false);
        const { data: legacyData, error: legacyError } = await client
          .from('team_settings')
          .select('cycle_start,cycle_weeks')
          .eq('id', 1)
          .maybeSingle();
        if (legacyError) throw legacyError;
        const legacy = legacyData as { cycle_start: string; cycle_weeks: number } | null;
        nextCycleStart = legacy?.cycle_start ?? defaultCycleStart;
        nextCycleEnd = nextCycleStart === defaultCycleStart
          ? defaultCycleEnd
          : addDays(nextCycleStart, Math.max(1, Math.min(60, legacy?.cycle_weeks ?? defaultCycleWeeks)) * 7 - 1);
      } else {
        setPeriodMigrationAvailable(true);
        const settings = settingsData as TeamSettings | null;
        nextCycleStart = settings?.cycle_start ?? defaultCycleStart;
        nextCycleEnd = settings?.cycle_end ?? (nextCycleStart === defaultCycleStart
          ? defaultCycleEnd
          : addDays(nextCycleStart, defaultCycleWeeks * 7 - 1));
      }
      const nextWeeks = buildCycleWeeksInRange(nextCycleStart, nextCycleEnd);
      if (nextWeeks.length === 0) throw new Error('O período do projeto no Supabase tem uma data final anterior à inicial.');

      const [activityResult, areaResult, profileResult, attachmentResult, wipResult] = await Promise.all([
        client.from('activities')
          .select('id,code,area_id,name,description,activity_type,frequency,execution_condition,responsible_name,responsible_user_id,start_date,due_date,expected_deliverable,notes,flow_status,priority,effort_points,blocked_reason,created_at,updated_at,archived_at')
          .is('archived_at', null)
          .order('code', { ascending: true }),
        client.from('areas')
          .select('id,name,code_prefix,nucleus_id,is_active')
          .order('name', { ascending: true }),
        client.from('profiles')
          .select('user_id,full_name,avatar_path,area_id,role,status')
          .eq('status', 'active')
          .order('full_name', { ascending: true }),
        client.from('activity_attachments').select('id,activity_id,kind,storage_path,content_type,file_name,file_size,drive_url,created_at').order('created_at', { ascending: true }),
        client.from('activity_flow_wip_limits').select('area_id,flow_status,limit_count'),
      ]);
      const failure = activityResult.error ?? areaResult.error ?? profileResult.error ?? attachmentResult.error ?? wipResult.error;
      if (failure) throw failure;

      const activitiesFromDatabase = (activityResult.data ?? []) as unknown as Activity[];
      const nextAreas = (areaResult.data ?? []) as unknown as Area[];
      const nextMembers = (profileResult.data ?? []) as unknown as ActivityMember[];
      const namesByUserId = new Map(nextMembers.map((member) => [member.user_id, member.full_name]));
      const nextActivities = activitiesFromDatabase.map((activity) => {
        const currentResponsibleName = activity.responsible_user_id
          ? namesByUserId.get(activity.responsible_user_id)
          : undefined;
        return currentResponsibleName
          ? { ...activity, responsible_name: currentResponsibleName }
          : activity;
      });
      const updateResult = await fetchCycleUpdates(client, mondayOfDate(new Date(`${nextCycleStart}T00:00:00.000Z`)), nextCycleEnd);

      setCycleStart(nextCycleStart);
      setCycleEndDate(nextCycleEnd);
      setSelectedWeekStart((current) => {
        const validStarts = new Set(nextWeeks.map((week) => week.start));
        return validStarts.has(current) ? current : (nextWeeks[0]?.start ?? nextCycleStart);
      });
      setActivities(nextActivities);
      setActivityAttachments((attachmentResult.data ?? []) as ActivityAttachment[]);
      setWipLimits((wipResult.data ?? []) as ActivityWipLimit[]);
      setAreas(nextAreas);
      setWipAreaEditor((current) => (current && nextAreas.some((area) => area.id === current && area.is_active)) ? current : (nextAreas.find((area) => area.is_active)?.id || ''));
      setMembers(nextMembers);
      setUpdates(updateResult.updates);
      setWeeklyDetailsMigrationAvailable(updateResult.detailsMigrationAvailable);
    } catch (error) {
      setErrorMessage(`Não foi possível carregar os dados do Supabase. ${errorText(error)}`);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [client]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (!wipAreaEditor) return;
    setWipDrafts(Object.fromEntries(activityFlowStages.map((stage) => {
      const limit = wipLimits.find((item) => item.area_id === wipAreaEditor && item.flow_status === stage)?.limit_count;
      return [stage, limit == null ? '' : String(limit)];
    })));
  }, [wipAreaEditor, wipLimits]);

  useEffect(() => {
    const local = activityAttachments.filter((attachment) => attachment.kind === 'file' && attachment.storage_path);
    if (!local.length) { setAttachmentUrls({}); return; }
    let active = true;
    void Promise.all(local.map(async (attachment) => {
      const { data } = await client.storage.from('activity-attachments').createSignedUrl(attachment.storage_path!, 3600);
      return [attachment.id, data?.signedUrl ?? ''] as const;
    })).then((entries) => { if (active) setAttachmentUrls(Object.fromEntries(entries.filter(([, url]) => url))); });
    return () => { active = false; };
  }, [activityAttachments, client]);

  useEffect(() => {
    if (profile.status === 'active') void flushPendingWorkspacePushEvents(client);
  }, [client, profile.status, userId]);

  const handleProfileUpdated = useCallback(({ fullName, photoUrl: nextPhotoUrl }: { fullName: string; photoUrl: string | null }) => {
    setDisplayName(fullName);
    setAvatarUrl(nextPhotoUrl);
    setMembers((current) => current.map((member) => (
      member.user_id === userId ? { ...member, full_name: fullName } : member
    )));
    setActivities((current) => current.map((activity) => (
      activity.responsible_user_id === userId
        ? { ...activity, responsible_name: fullName }
        : activity
    )));
  }, [userId]);

  const weeks = useMemo(() => buildCycleWeeksInRange(cycleStart, cycleEndDate), [cycleEndDate, cycleStart]);
  const cycleWeeksCount = weeks.length;
  const selectedWeek = weeks.find((week) => week.start === selectedWeekStart) ?? weeks[0];
  const cycleEnd = cycleEndDate;
  const feedRangeStart = feedAllPeriod ? cycleStart : selectedWeek?.start;
  const feedRangeEnd = feedAllPeriod ? cycleEnd : selectedWeek ? addDays(selectedWeek.start, 6) : undefined;

  useEffect(() => {
    if (!feedRangeStart || !feedRangeEnd) {
      setWeekCalendarEvents([]);
      setWeekEventsLoading(false);
      return;
    }
    let active = true;
    const loadWeekEvents = () => {
      void client.from('calendar_events')
        .select('id,title,event_kind,event_scope,event_date,start_time,location')
        .gte('event_date', feedRangeStart)
        .lte('event_date', feedRangeEnd)
        .order('event_date', { ascending: true })
        .order('start_time', { ascending: true })
        .then(({ data, error }) => {
        if (!active) return;
        if (error) {
          setWeekCalendarEvents([]);
          setWeekEventsError(true);
        } else {
          setWeekCalendarEvents((data ?? []) as WeekCalendarEvent[]);
        }
        setWeekEventsLoading(false);
      });
    };
    setWeekCalendarEvents([]);
    setWeekEventsLoading(true);
    setWeekEventsError(false);
    loadWeekEvents();
    const channel = client.channel(`workspace-week-calendar-${feedRangeStart}-${feedRangeEnd}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'calendar_events' }, loadWeekEvents)
      .subscribe();
    return () => { active = false; void client.removeChannel(channel); };
  }, [client, feedRangeStart, feedRangeEnd]);

  const areasById = useMemo(() => new Map(areas.map((area) => [area.id, area])), [areas]);
  const activeAreas = useMemo(() => areas.filter((area) => area.is_active), [areas]);
  const isAreaActive = (areaId: string) => areasById.get(areaId)?.is_active === true;
  const scopedActivities = activities;
  const mayUpdateActivity = (activity: Activity) => isAreaActive(activity.area_id) && canUpdateActivityWeek(profile, userId, activity);
  const updatesByActivity = useMemo(() => {
    const map = new Map<string, WeeklyUpdate[]>();
    for (const update of updates) {
      const history = map.get(update.activity_id) ?? [];
      history.push(update);
      map.set(update.activity_id, history);
    }
    return map;
  }, [updates]);
  const updatesForWeek = useMemo(() => {
    const map = new Map<string, WeeklyUpdate>();
    for (const update of updates) {
      if (update.week_start === selectedWeek?.start) map.set(update.activity_id, update);
    }
    return map;
  }, [selectedWeek?.start, updates]);

  useEffect(() => {
    if (draftWeekStart === selectedWeek?.start) {
      setDrafts((current) => Object.fromEntries(activities.map((activity) => {
        const update = updatesForWeek.get(activity.id);
        return [activity.id, current[activity.id] ?? {
          status: update?.status ?? 'not_started',
          justification: update?.justification ?? '',
          completed_work: update?.completed_work ?? '',
          pending_work: update?.pending_work ?? '',
          difficulties: update?.difficulties ?? '',
          dependency_notes: update?.dependency_notes ?? '',
          next_action: update?.next_action ?? '',
        }];
      })));
      return;
    }
    const nextDrafts: Record<string, WeeklyDraft> = {};
    for (const activity of activities) {
      const update = updatesForWeek.get(activity.id);
      nextDrafts[activity.id] = {
        status: update?.status ?? 'not_started',
        justification: update?.justification ?? '',
        completed_work: update?.completed_work ?? '',
        pending_work: update?.pending_work ?? '',
        difficulties: update?.difficulties ?? '',
        dependency_notes: update?.dependency_notes ?? '',
        next_action: update?.next_action ?? '',
      };
    }
    setDrafts(nextDrafts);
    setDraftWeekStart(selectedWeek?.start ?? '');
  }, [activities, draftWeekStart, selectedWeek?.start, updatesForWeek]);

  const generalStatusById = useMemo(() => {
    const result = new Map<string, GeneralStatus>();
    for (const activity of scopedActivities) {
      result.set(activity.id, getGeneralStatus(activity, updatesByActivity.get(activity.id) ?? []));
    }
    return result;
  }, [scopedActivities, updatesByActivity]);

  const expectedActivities = useMemo(() => {
    if (!selectedWeek) return [];
    return scopedActivities.filter((activity) => isActivityExpected(
      activity,
      selectedWeek,
      cycleStart,
      cycleEnd,
      updatesByActivity.get(activity.id) ?? [],
    ));
  }, [scopedActivities, cycleEnd, cycleStart, selectedWeek, updatesByActivity]);

  // Whole-cycle overview includes each activity once, even recurring or completed tasks.
  const periodActivities = useMemo(() => scopedActivities.filter(activity =>
    (activity.start_date ?? cycleStart) <= cycleEnd &&
    (activity.due_date ?? cycleEnd) >= cycleStart
  ), [scopedActivities, cycleStart, cycleEnd]);
  const feedActivities = feedAllPeriod ? periodActivities : expectedActivities;
  const responsibleNames = useMemo(() => [...new Set(scopedActivities.map((activity) => activity.responsible_name.trim() || 'A definir'))].sort((a, b) => a.localeCompare(b, 'pt-BR')), [scopedActivities]);

  const visibleActivities = useMemo(() => {
    const source = tab === 'home' ? feedActivities : scopedActivities;
    const search = filters.search.trim().toLocaleLowerCase('pt-BR');
    return source.filter((activity) => {
      const status = tab === 'home' && !feedAllPeriod
        ? (updatesForWeek.get(activity.id)?.status ?? 'not_started')
        : generalStatusById.get(activity.id) ?? 'not_started';
      const haystack = [activity.code, activity.name, activity.description, activity.responsible_name, activity.expected_deliverable]
        .join(' ').toLocaleLowerCase('pt-BR');
      if (search && !haystack.includes(search)) return false;
      if (filters.responsible && activity.responsible_name !== filters.responsible) return false;
      if (filters.area && activity.area_id !== filters.area) return false;
      if (filters.type && activity.activity_type !== filters.type) return false;
      const selectedStatus = tab === 'home' && !feedAllPeriod && filters.status === 'overdue' ? '' : filters.status;
      if (selectedStatus && status !== selectedStatus) return false;
      const activityStart = activity.start_date ?? '0001-01-01';
      const activityEnd = activity.due_date ?? '9999-12-31';
      if (filters.from && activityEnd < filters.from) return false;
      if (filters.to && activityStart > filters.to) return false;
      return true;
    });
  }, [feedActivities, feedAllPeriod, filters, generalStatusById, scopedActivities, tab, updatesForWeek]);

  useEffect(() => {
    if (tab !== 'activities' || loading || pushTarget?.type !== 'activity') return;
    const card = document.getElementById(`activity-card-${pushTarget.itemId}`);
    card?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [loading, pushTarget, tab, visibleActivities]);

  const boardColumns = kanbanColumnDefinitions.map((column) => {
    const boardActivities = activities.filter((activity) => isAreaActive(activity.area_id) && (!filters.area || activity.area_id === filters.area));
    const inColumn = (activity: Activity) => column.statuses.includes(activity.flow_status);
    const cards = visibleActivities.filter((activity) => isAreaActive(activity.area_id) && inColumn(activity));
    const areaIds = [...new Set(boardActivities.map((activity) => activity.area_id))];
    const wipCount = boardActivities.filter(inColumn).length;
    const exceededAreas = areaIds.flatMap((areaId) => column.statuses.flatMap((stage) => {
      const count = boardActivities.filter((activity) => activity.area_id === areaId && activity.flow_status === stage).length;
      const setting = wipLimits.find((item) => item.area_id === areaId && item.flow_status === stage);
      return setting?.limit_count !== null && setting?.limit_count !== undefined && count > setting.limit_count
        ? [{ areaId, count, limit: setting.limit_count, stage }] : [];
    }));
    const configured = areaIds.flatMap((areaId) => column.statuses.map((stage) => wipLimits.find((item) => item.area_id === areaId && item.flow_status === stage)?.limit_count)).filter((value): value is number => value !== null && value !== undefined);
    return { ...column, cards, wipCount, exceededAreas, configuredLimit: configured.length ? configured.reduce((sum, value) => sum + value, 0) : null };
  });

  function renderFlowCard(activity: Activity) {
    const area = areasById.get(activity.area_id);
    const canFlow = mayUpdateActivity(activity);
    const canEdit = isAreaActive(activity.area_id) && canManageActivity(profile, activity.area_id);
    const related = activityAttachments.filter((attachment) => attachment.activity_id === activity.id);
    const selectedTarget = flowTargetById[activity.id] ?? '';
    const isDragging = draggedActivityId === activity.id;
    return (
      <article
        id={`activity-card-${activity.id}`}
        className={`activity-board-card postit-priority-${activity.priority}${canFlow ? ' is-draggable' : ''}${isDragging ? ' is-dragging' : ''}${pushTarget?.type === 'activity' && pushTarget.itemId === activity.id ? ' is-push-target' : ''}`}
        key={activity.id}
        draggable={canFlow && savingFlowId !== activity.id}
        title={canFlow ? 'Arraste este cartão para mudar de etapa' : undefined}
        onDragStart={(event) => handleActivityDragStart(event, activity)}
        onDragEnd={() => { setDraggedActivityId(null); setDragOverColumnId(null); }}
      >
        <div className="activity-board-card-top"><span className="workspace-code">{activity.code}</span><div className="activity-board-card-badges">{canFlow && <span className="activity-card-drag-indicator" aria-hidden="true" title="Arraste o cartão"><GripVertical size={14} /></span>}{activity.flow_status === 'blocked' && <span className="activity-board-blocked-badge">Bloqueada</span>}<span className={`activity-priority priority-${activity.priority}`}>{activityPriorityLabels[activity.priority]}</span></div></div>
        <h3>{activity.name}</h3>
        <p className="activity-board-card-area">{area?.name ?? 'Área'}{activity.due_date ? ` · Prazo ${formatShortDate(activity.due_date)}` : ''}</p>
        {activity.description && <p className="activity-board-card-description">{activity.description}</p>}
        <div className="activity-board-card-facts"><span>Responsável: {activity.responsible_name || 'A definir'}</span><span>Esforço: {activity.effort_points === null ? 'não estimado' : `${activity.effort_points} ponto(s)`}</span></div>
        {activity.flow_status === 'blocked' && <p className="activity-blocked-reason"><strong>Bloqueio:</strong> {activity.blocked_reason}</p>}
        {related.length > 0 && <ul className="activity-attachments" aria-label="Anexos da atividade">{related.map((attachment) => <li key={attachment.id}>
          {attachment.kind === 'drive_link' && attachment.drive_url
            ? <a href={attachment.drive_url} target="_blank" rel="noopener noreferrer"><ExternalLink size={13} aria-hidden="true" />{attachment.file_name}<span className="sr-only"> (abre em nova aba; acesso depende das permissões do Google)</span></a>
            : attachmentUrls[attachment.id] ? <a href={attachmentUrls[attachment.id]} target="_blank" rel="noopener noreferrer"><Paperclip size={13} aria-hidden="true" />{attachment.file_name}</a> : <span><Paperclip size={13} aria-hidden="true" />{attachment.file_name} (link temporariamente indisponível)</span>}
        </li>)}</ul>}
        <div className="activity-flow-control">
          {canFlow ? <>
            <label><span>Mover cartão</span><select aria-label={`Mover ${activity.code} para outra etapa`} value={selectedTarget} disabled={savingFlowId === activity.id} onChange={(event) => {
              const target = event.target.value as ActivityFlowStatus | '';
              setFlowTargetById((current) => ({ ...current, [activity.id]: target }));
              if (target && target !== 'blocked') void moveActivityFlow(activity, target);
            }}>
              <option value="">Escolha uma etapa…</option>{activityFlowTransitions[activity.flow_status].map((target) => <option key={target} value={target}>{activityFlowLabels[target]}</option>)}
            </select></label>
            {selectedTarget === 'blocked' && <div className="activity-block-form"><label><span>Motivo do bloqueio <b>obrigatório</b></span><textarea value={blockedReasonById[activity.id] ?? ''} rows={2} onChange={(event) => setBlockedReasonById((current) => ({ ...current, [activity.id]: event.target.value }))} /></label><button type="button" disabled={savingFlowId === activity.id || !(blockedReasonById[activity.id] ?? '').trim()} onClick={() => void moveActivityFlow(activity, 'blocked', blockedReasonById[activity.id] ?? '')}>{savingFlowId === activity.id ? 'Salvando…' : 'Registrar bloqueio'}</button></div>}
          </> : <span className="workspace-read-only">Fluxo somente leitura</span>}
          {canFlow && <div className="activity-card-attachment-controls"><label><span>Anexar arquivo</span><input type="file" multiple accept="image/jpeg,image/png,image/gif,image/webp,image/heic,image/heif,application/pdf,text/plain,text/csv,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.presentationml.presentation" disabled={savingFlowId === activity.id} onChange={(event) => { const selected = Array.from(event.target.files ?? []); if (selected.length) void uploadActivityFiles(activity, selected); event.target.value = ''; }} /></label><label><span>Nome do link Google</span><input maxLength={240} value={driveDraftById[activity.id]?.name ?? ''} onChange={(event) => setDriveDraftById((current) => ({ ...current, [activity.id]: { ...(current[activity.id] ?? { name: '', url: '' }), name: event.target.value } }))} /></label><label><span>URL do Drive/Docs</span><input type="url" value={driveDraftById[activity.id]?.url ?? ''} onChange={(event) => setDriveDraftById((current) => ({ ...current, [activity.id]: { ...(current[activity.id] ?? { name: '', url: '' }), url: event.target.value } }))} /></label><button type="button" onClick={() => void addActivityDriveLink(activity)} disabled={savingFlowId === activity.id}>Adicionar link</button></div>}
          {canEdit && <div className="activity-card-actions">
            <button type="button" className="activity-card-edit" onClick={() => { setDialogError(''); setDialogActivity(activity); }}>Editar</button>
            {confirmRemoveActivityId === activity.id ? (
              <div className="activity-card-remove-confirm" role="group" aria-label={`Confirmar remoção de ${activity.code}`}>
                <span>Remover?</span>
                <button type="button" className="activity-card-remove-confirm-button" onClick={() => void removeActivity(activity)} disabled={removingActivityId === activity.id}><Check size={13} aria-hidden="true" />{removingActivityId === activity.id ? 'Removendo…' : 'Confirmar'}</button>
                <button type="button" className="activity-card-cancel-remove" onClick={() => setConfirmRemoveActivityId(null)} disabled={removingActivityId === activity.id} aria-label={`Cancelar remoção de ${activity.code}`}><X size={13} aria-hidden="true" />Cancelar</button>
              </div>
            ) : <button type="button" className="activity-card-remove" onClick={() => setConfirmRemoveActivityId(activity.id)}><Trash2 size={13} aria-hidden="true" />Remover</button>}
          </div>}
        </div>
      </article>
    );
  }

  const activityEditorAreas = useMemo(
    () => profile.role === 'area_lead' ? activeAreas.filter((area) => area.id === profile.area_id) : activeAreas,
    [activeAreas, profile.area_id, profile.role],
  );

  const permissionSummary = profile.role === 'admin'
    ? 'Você pode editar atividades e registrar status em toda a equipe.'
    : profile.role === 'area_lead'
      ? `Você lidera ${areasById.get(profile.area_id ?? '')?.name ?? 'sua área'}; as permissões de gravação também são conferidas pelo banco.`
      : profile.role === 'member'
        ? 'Você pode atualizar status das atividades vinculadas à sua conta; a edição também é conferida pelo banco.'
        : 'Seu perfil é somente leitura.';

  async function saveActivity(form: ActivityFormState, submission: AttachmentSubmission) {
    const validation = validateActivity(form);
    if (validation) { setDialogError(validation); return; }
    if (form.effort_points !== '' && (!Number.isInteger(Number(form.effort_points)) || Number(form.effort_points) < 0 || Number(form.effort_points) > 100)) {
      setDialogError('Informe um esforço inteiro entre 0 e 100, ou deixe em branco.'); return;
    }
    if (!dialogActivity && profile.role !== 'admin') {
      setDialogError('Somente Administradores podem criar atividades.'); return;
    }
    const driveUrl = submission.driveUrl.trim() ? safeDriveUrl(submission.driveUrl) : null;
    if (submission.driveUrl.trim() && !driveUrl) { setDialogError('Use um link HTTPS do host exato drive.google.com ou docs.google.com, sem credenciais.'); return; }
    for (const file of submission.files) {
      const mime = file.type.toLowerCase();
      if (!ACTIVITY_FILE_TYPES[mime] || file.size <= 0 || file.size > 15 * 1024 * 1024) {
        setDialogError(`Arquivo “${file.name}” inválido. Aceite apenas imagem, PDF, TXT/CSV ou DOC/XLS/PPT até 15 MiB.`); return;
      }
    }
    if (driveUrl && !submission.driveName.trim()) { setDialogError('Informe um nome para o link do Google Drive/Docs.'); return; }

    setSavingActivity(true);
    setDialogError('');
    const payload = buildMutation(form, members);
    const oldResponsibleUserId = dialogActivity ? dialogActivity.responsible_user_id : null;
    const shouldNotifyAssignee = Boolean(payload.responsible_user_id) && payload.responsible_user_id !== oldResponsibleUserId;
    let savedActivityId = '';
    let parentSaved = false;
    try {
      if (dialogActivity) {
        const { data, error } = await client.from('activities').update(payload).eq('id', dialogActivity.id).select('id').single();
        if (error) throw error;
        savedActivityId = data.id;
        parentSaved = true;
      } else {
        const { data, error } = await client.from('activities').insert({ ...payload, flow_status: 'backlog', blocked_reason: '' }).select('id').single();
        if (error) throw error;
        savedActivityId = data.id;
        parentSaved = true;
      }
      for (const file of submission.files) {
        const kind = ACTIVITY_FILE_TYPES[file.type.toLowerCase()];
        const objectPath = `${userId}/${savedActivityId}/${crypto.randomUUID()}.${kind.extension}`;
        const { error: uploadError } = await client.storage.from('activity-attachments').upload(objectPath, file, { contentType: kind.mime, upsert: false });
        if (uploadError) throw uploadError;
        const { error: metadataError } = await client.from('activity_attachments').insert({
          activity_id: savedActivityId, kind: 'file', storage_path: objectPath, content_type: kind.mime,
          file_name: file.name.trim().slice(0, 240), file_size: file.size, created_by: userId,
        });
        if (metadataError) {
          await client.storage.from('activity-attachments').remove([objectPath]);
          throw metadataError;
        }
      }
      if (driveUrl) {
        const { error } = await client.from('activity_attachments').insert({
          activity_id: savedActivityId, kind: 'drive_link', file_name: submission.driveName.trim().slice(0, 240), drive_url: driveUrl, created_by: userId,
        });
        if (error) throw error;
      }
      setDialogActivity(false);
      setFeedback(dialogActivity ? 'Atividade atualizada.' : 'Atividade cadastrada no Backlog. O código foi gerado pelo banco.');
      if (shouldNotifyAssignee) {
        void notifyWorkspacePush(client, 'activity_assigned', savedActivityId).then((result) => {
          if (result === 'failed') setFeedback('Atividade salva, mas o push da nova atribuição não foi enviado. A atividade continua salva.');
        });
      }
      await loadData(true);
      void notifyActivityChange(client, 'activities', savedActivityId).then((result) => {
        if (result.status === 'failed') setFeedback('Atividade salva, mas o aviso por e-mail não pôde ser enviado. A atividade continua salva.');
      });
    } catch (error) {
      if (parentSaved && !dialogActivity) {
        setDialogActivity(false);
        await loadData(true);
        setFeedback(`Atividade criada; não foi possível completar todos os anexos. Você pode tentar novamente ao editar o cartão. ${errorText(error)}`);
      } else setDialogError(`Não foi possível salvar a atividade ou seus anexos. Os arquivos enviados sem metadados foram removidos. ${errorText(error)}`);
    } finally { setSavingActivity(false); }
  }

  async function importActivitiesFile(file: File | undefined) {
    if (!file) return;
    if (profile.role !== 'admin' || profile.status !== 'active') {
      setFeedback('Somente administradores ativos podem importar atividades.');
      return;
    }
    setImportingActivities(true);
    setFeedback('');
    try {
      const parsed: unknown = JSON.parse(await file.text());
      if (!Array.isArray(parsed) || parsed.length === 0) {
        throw new Error('O arquivo precisa conter uma lista JSON de atividades.');
      }
      if (parsed.length > 250) throw new Error('Importe no máximo 250 atividades por arquivo.');
      const areaByName = new Map(areas.map((area) => [area.name.trim().toLocaleLowerCase('pt-BR'), area.id]));
      const allowedTypes: ActivityType[] = ['marco', 'pontual', 'rotina', 'condicional'];
      const rows = parsed.map((entry, index) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          throw new Error(`Atividade ${index + 1}: registro inválido.`);
        }
        const item = entry as Record<string, unknown>;
        const areaName = String(item.area ?? item.area_name ?? '').trim();
        const areaId = areaByName.get(areaName.toLocaleLowerCase('pt-BR'));
        if (!areaId) throw new Error(`Atividade ${index + 1}: setor “${areaName || 'não informado'}” não encontrado.`);
        const name = String(item.name ?? '').trim();
        if (!name) throw new Error(`Atividade ${index + 1}: nome obrigatório.`);
        const rawType = String(item.activity_type ?? item.type ?? '').trim().toLocaleLowerCase('pt-BR');
        const normalizedType = rawType === 'projeto' ? 'pontual' : rawType;
        if (!allowedTypes.includes(normalizedType as ActivityType)) {
          throw new Error(`Atividade “${name}”: tipo inválido. Use Marco, Pontual, Rotina ou Condicional.`);
        }
        const activityType = normalizedType as ActivityType;
        const startDate = String(item.start_date ?? '').trim() || null;
        const dueDate = String(item.due_date ?? '').trim() || null;
        const isDate = (value: string | null) => !value || /^\d{4}-\d{2}-\d{2}$/.test(value);
        if (!isDate(startDate) || !isDate(dueDate)) throw new Error(`Atividade “${name}”: datas devem usar AAAA-MM-DD.`);
        if (startDate && dueDate && dueDate < startDate) throw new Error(`Atividade “${name}”: a data final antecede a inicial.`);
        const frequency = String(item.frequency ?? '').trim();
        const condition = String(item.execution_condition ?? '').trim();
        if (activityType === 'marco' && (!startDate || !dueDate)) throw new Error(`Atividade “${name}”: Marco exige data inicial e final.`);
        if (activityType === 'pontual' && !dueDate) throw new Error(`Atividade “${name}”: Pontual exige data final.`);
        if (activityType === 'rotina' && !['Semanal', 'Quinzenal', 'Mensal'].includes(frequency)) throw new Error(`Atividade “${name}”: Rotina exige frequência Semanal, Quinzenal ou Mensal.`);
        if (activityType === 'condicional' && !condition) throw new Error(`Atividade “${name}”: Condicional exige uma condição de execução.`);
        const priority = String(item.priority ?? 'medium');
        if (!['low', 'medium', 'high', 'urgent'].includes(priority)) throw new Error(`Atividade “${name}”: prioridade inválida.`);
        const effort = item.effort_points === null || item.effort_points === undefined || item.effort_points === '' ? null : Number(item.effort_points);
        if (effort !== null && (!Number.isInteger(effort) || effort < 0 || effort > 100)) throw new Error(`Atividade “${name}”: esforço deve ser um inteiro entre 0 e 100.`);
        return {
          area_id: areaId,
          name,
          description: String(item.description ?? ''),
          activity_type: activityType,
          frequency,
          execution_condition: condition,
          responsible_name: String(item.responsible_name ?? 'A definir'),
          responsible_user_id: null,
          start_date: startDate,
          due_date: dueDate,
          expected_deliverable: String(item.expected_deliverable ?? ''),
          notes: String(item.notes ?? ''),
          priority,
          effort_points: effort,
          flow_status: 'backlog',
          blocked_reason: '',
        };
      });
      const { data, error } = await client.from('activities').insert(rows).select('id');
      if (error) throw error;
      setFeedback(`${data?.length ?? rows.length} atividades importadas com sua sessão autenticada. Todas foram adicionadas ao Backlog.`);
      await loadData(true);
    } catch (error) {
      setFeedback(`Importação não concluída: ${errorText(error)}`);
    } finally {
      setImportingActivities(false);
      if (activityImportInput.current) activityImportInput.current.value = '';
    }
  }

  async function uploadActivityFiles(activity: Activity, files: File[]) {
    if (!mayUpdateActivity(activity)) return;
    const unsupported = files.find((file) => !ACTIVITY_FILE_TYPES[file.type.toLowerCase()] || file.size <= 0 || file.size > 15 * 1024 * 1024);
    if (unsupported) { setFeedback(`Arquivo “${unsupported.name}” não permitido. Use os tipos seguros aceitos até 15 MiB.`); return; }
    setSavingFlowId(activity.id); setFeedback('');
    try {
      for (const file of files) {
        const kind = ACTIVITY_FILE_TYPES[file.type.toLowerCase()];
        const objectPath = `${userId}/${activity.id}/${crypto.randomUUID()}.${kind.extension}`;
        const { error: uploadError } = await client.storage.from('activity-attachments').upload(objectPath, file, { contentType: kind.mime, upsert: false });
        if (uploadError) throw uploadError;
        const { error: metadataError } = await client.from('activity_attachments').insert({ activity_id: activity.id, kind: 'file', storage_path: objectPath, content_type: kind.mime, file_name: file.name.trim().slice(0, 240), file_size: file.size, created_by: userId });
        if (metadataError) { await client.storage.from('activity-attachments').remove([objectPath]); throw metadataError; }
      }
      await loadData(true); setFeedback('Anexo(s) adicionado(s) à atividade.');
    } catch (error) {
      setFeedback(`Não foi possível concluir o envio. Arquivos sem metadados foram removidos; anexos já salvos permanecem disponíveis. ${errorText(error)}`);
    } finally { setSavingFlowId(null); }
  }

  async function addActivityDriveLink(activity: Activity) {
    if (!mayUpdateActivity(activity)) return;
    const draft = driveDraftById[activity.id] ?? { name: '', url: '' };
    const url = safeDriveUrl(draft.url);
    if (!draft.name.trim() || !url) { setFeedback('Informe um nome e um link HTTPS válido de drive.google.com ou docs.google.com.'); return; }
    setSavingFlowId(activity.id);
    try {
      const { error } = await client.from('activity_attachments').insert({ activity_id: activity.id, kind: 'drive_link', file_name: draft.name.trim().slice(0, 240), drive_url: url, created_by: userId });
      if (error) throw error;
      setDriveDraftById((current) => ({ ...current, [activity.id]: { name: '', url: '' } }));
      await loadData(true); setFeedback('Link nomeado adicionado. A abertura depende das permissões do Google.');
    } catch (error) { setFeedback(`Não foi possível salvar o link: ${errorText(error)}`); }
    finally { setSavingFlowId(null); }
  }

  async function moveActivityFlow(activity: Activity, target: ActivityFlowStatus, blockedReason = '') {
    if (!mayUpdateActivity(activity)) { setFeedback('Você não tem permissão para alterar o fluxo desta atividade.'); return; }
    if (target === 'blocked' && !blockedReason.trim()) { setFeedback('Informe o motivo obrigatório do bloqueio.'); return; }
    setSavingFlowId(activity.id);
    setFeedback('');
    try {
      const { data, error } = await client.rpc('move_activity_flow', {
        p_activity_id: activity.id, p_flow_status: target, p_blocked_reason: blockedReason.trim(),
      });
      if (error) throw error;
      const updated = data as Activity;
      setActivities((current) => current.map((item) => item.id === activity.id ? { ...item, flow_status: updated.flow_status, blocked_reason: updated.blocked_reason } : item));
      setFlowTargetById((current) => ({ ...current, [activity.id]: '' }));
      setBlockedReasonById((current) => ({ ...current, [activity.id]: '' }));
      setFeedback(`Cartão ${activity.code} movido para ${activityFlowLabels[target]}.`);
    } catch (error) {
      const message = errorText(error);
      setFeedback(message.includes('Transição não permitida')
        ? 'O Supabase ainda usa a regra antiga de etapas. Aplique a migration 20261106211000_kanban_drag_drop.sql para habilitar o arraste entre as quatro colunas.'
        : `Não foi possível mover o cartão: ${message}`);
    }
    finally { setSavingFlowId(null); }
  }

  function handleActivityDragStart(event: DragEvent<HTMLElement>, activity: Activity) {
    if (!mayUpdateActivity(activity) || savingFlowId === activity.id) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', activity.id);
    setDraggedActivityId(activity.id);
  }

  async function handleActivityDrop(event: DragEvent<HTMLElement>, targetColumnKey: string) {
    event.preventDefault();
    setDragOverColumnId(null);
    const activityId = event.dataTransfer.getData('text/plain') || draggedActivityId;
    setDraggedActivityId(null);
    const activity = activities.find((item) => item.id === activityId);
    const targetColumn = kanbanColumnDefinitions.find((column) => column.key === targetColumnKey);
    if (!activity || !targetColumn || !mayUpdateActivity(activity)) return;
    const sameVisualColumn = kanbanColumnForStatus(activity.flow_status) === targetColumn.key;
    if (sameVisualColumn && !(activity.flow_status === 'blocked' && targetColumn.key === 'in_progress')) return;

    const target = targetColumn.key === 'in_progress' ? 'in_progress' : targetColumn.statuses[0];
    if (!activityFlowTransitions[activity.flow_status].includes(target)) {
      setFeedback(`Não é possível mover de ${activityFlowLabels[activity.flow_status]} para ${targetColumn.label} sem concluir a etapa atual.`);
      return;
    }
    await moveActivityFlow(activity, target);
  }

  async function saveWipSettings() {
    if (profile.role !== 'admin' || !wipAreaEditor) return;
    setSavingWipKey(wipAreaEditor); setFeedback('');
    try {
      for (const stage of activityFlowStages) {
        const raw = wipDrafts[stage] ?? '';
        if (raw !== '' && (!/^\d+$/.test(raw) || Number(raw) > 10000)) throw new Error(`O limite de ${activityFlowLabels[stage]} deve ser um inteiro não negativo ou ficar vazio.`);
      }
      for (const stage of activityFlowStages) {
        const raw = wipDrafts[stage] ?? '';
        const { error } = await client.from('activity_flow_wip_limits').upsert({
          area_id: wipAreaEditor, flow_status: stage, limit_count: raw === '' ? null : Number(raw), updated_by: userId,
        }, { onConflict: 'area_id,flow_status' });
        if (error) throw error;
      }
      const { data, error } = await client.from('activity_flow_wip_limits').select('area_id,flow_status,limit_count');
      if (error) throw error;
      setWipLimits((data ?? []) as ActivityWipLimit[]);
      setFeedback('Limites WIP atualizados. Campo vazio significa sem limite configurado.');
    } catch (error) { setFeedback(`Não foi possível salvar os limites WIP: ${errorText(error)}`); }
    finally { setSavingWipKey(null); }
  }

  async function removeActivity(activity: Activity) {
    setRemovingActivityId(activity.id);
    setErrorMessage('');
    setFeedback('');
    try {
      const { error } = await client.rpc('remove_activity', { p_activity_id: activity.id });
      if (error) throw error;
      setConfirmRemoveActivityId(null);
      setFeedback(`Atividade ${activity.code} removida da lista. O histórico semanal foi preservado.`);
      await loadData(true);
    } catch (error) {
      setErrorMessage(`Não foi possível remover a atividade: ${errorText(error)}`);
    } finally {
      setRemovingActivityId(null);
    }
  }

  async function saveWeekly(activity: Activity) {
    const draft = drafts[activity.id] ?? {
      status: 'not_started' as WeeklyStatus,
      justification: '',
      completed_work: '', pending_work: '', difficulties: '', dependency_notes: '', next_action: '',
    };
    if (draft.status === 'pending' && !draft.justification.trim()) {
      setFeedback('Para registrar Pendente, escreva uma justificativa.');
      return;
    }
    if (!selectedWeek || feedAllPeriod) return;
    setSavingWeeklyId(activity.id);
    setFeedback('');
    try {
      const basePayload = {
        activity_id: activity.id,
        week_start: selectedWeek.start,
        status: draft.status,
        justification: draft.justification.trim(),
      };
      const payload = weeklyDetailsMigrationAvailable ? {
        ...basePayload,
        completed_work: draft.completed_work.trim(),
        pending_work: draft.pending_work.trim(),
        difficulties: draft.difficulties.trim(),
        dependency_notes: draft.dependency_notes.trim(),
        next_action: draft.next_action.trim(),
      } : basePayload;
      const { data, error } = await client.from('weekly_updates').upsert(payload, { onConflict: 'activity_id,week_start' }).select('id').single();
      if (error) throw error;
      setFeedback(`Atualização de ${activity.code} salva para a semana ${selectedWeek.number}.`);
      await loadData(true);
      void notifyActivityChange(client, 'weekly_updates', data.id).then((result) => {
        if (result.status === 'failed') {
          setFeedback('Status salvo, mas o aviso por e-mail não pôde ser enviado. O registro continua salvo.');
        }
      });
    } catch (error) {
      setFeedback(`Não foi possível salvar o status. O banco também verifica sua permissão: ${errorText(error)}`);
    } finally {
      setSavingWeeklyId(null);
    }
  }

  function updateFilter<K extends keyof FilterState>(key: K, value: FilterState[K]) {
    setFilters((current) => ({ ...current, [key]: value }));
  }

  function navigateToTab(nextTab: WorkspaceTab) {
    const leavingLiveMeeting = meetingsOpen;
    if (meetingRoomActive && (nextTab !== tab || leavingLiveMeeting) && !window.confirm('Você está em uma reunião. Sair desta tela desconectará sua chamada. Deseja continuar?')) return;
    if (meetingRoomActive && (nextTab !== tab || leavingLiveMeeting)) { setMeetingRoomActive(false); setMeetingsOpen(false); }
    setCustomPage(null);
    setMoreMenuOpen(false);
    if (nextTab === 'manual') setManualSection('funcoes');
    setTab(nextTab);
    setWorkspacePopupOpen(nextTab !== 'home');
    writeWorkspaceRoute(nextTab, agendaSubtab);
    return true;
  }

  function navigateEditorPage(id:string) {
    if(id==='chat'){
      if(meetingRoomActive&&!window.confirm('Sair da reunião para abrir o chat?'))return;
      if(meetingRoomActive)setMeetingRoomActive(false);
      setMeetingsOpen(false);setChatOpen(true);return;
    }
    if(id==='meetings'){setChatOpen(false);setMeetingsOpen(true);return;}
    if(id==='availability'){if(navigateToAgendaSubtab('availability')){setChatOpen(false);setMeetingsOpen(false);}return;}
    if(id.startsWith('custom-')&&(customPages.some(p=>p.id===id)||(visualEditorOpen&&isDeveloper&&editorDesktopAvailable))){
      if(!navigateToTab('home'))return;
      setChatOpen(false);setMeetingsOpen(false);setCustomPage(id);return;
    }
    if(workspaceTabs.some(p=>p.id===id)&&navigateToTab(id as WorkspaceTab)){setChatOpen(false);setMeetingsOpen(false);}
  }

  function navigateToAgendaSubtab(nextSubtab: AgendaSubtab) {
    if (meetingRoomActive && !window.confirm('Você está em uma reunião. Sair desta tela desconectará sua chamada. Deseja continuar?')) return;
    if (meetingRoomActive) { setMeetingRoomActive(false); setMeetingsOpen(false); }
    setMoreMenuOpen(false);
    setCustomPage(null);
    setAgendaSubtab(nextSubtab);
    setTab('agenda');
    setWorkspacePopupOpen(true);
    writeWorkspaceRoute('agenda', nextSubtab);
    return true;
  }

  function handleProfileLogout() {
    if (meetingRoomActive && !window.confirm('Você está em uma reunião. Sair do Team Celeris desconectará sua chamada. Deseja continuar?')) return;
    onLogout();
  }

  const pageHeading = tab === 'home'
    ? { kicker: 'FEED DA EQUIPE', title: 'Início', subtitle: feedAllPeriod ? 'Acompanhe todas as atividades e os compromissos do período do projeto.' : selectedWeek ? `Acompanhe as atividades da semana ${selectedWeek.number} e os próximos compromissos da equipe.` : 'Acompanhe as atividades e os próximos compromissos da equipe.' }
    : tab === 'agenda'
      ? { kicker: 'CALENDÁRIO E DISPONIBILIDADES', title: agendaSubtab === 'calendar' ? 'Calendário' : 'Disponibilidades', subtitle: agendaSubtab === 'calendar' ? 'Consulte e organize os eventos e compromissos da equipe.' : 'Consulte e atualize a disponibilidade dos integrantes da equipe.' }
      : tab === 'activities'
      ? { kicker: 'CADASTRO DA EQUIPE', title: 'Atividades', subtitle: 'Consulte, filtre e mantenha as atividades do ciclo atualizadas.' }
      : tab === 'files'
        ? { kicker: 'LINKS COMPARTILHADOS', title: 'Arquivos da equipe.', subtitle: 'Consulte documentos enviados, pastas e atalhos de internet compartilhados.' }
        : tab === 'conversations'
          ? { kicker: 'MURAL DA EQUIPE', title: 'Comunicados', subtitle: 'Avisos compartilhados com todos os integrantes da equipe.' }
          : tab === 'membersChat'
            ? { kicker: 'MENSAGENS PRIVADAS', title: 'Chat', subtitle: 'Conversas abertas pelo diretório de membros.' }
                : tab === 'solmaria'
                  ? { kicker: 'INTELIGÊNCIA OPERACIONAL', title: 'SolMar.IA', subtitle: 'Agente inteligente para analisar informações, organizar evidências e executar tarefas no ambiente institucional.' }
                  : { kicker: 'DOCUMENTAÇÃO DA EQUIPE', title: 'Documentação', subtitle: 'Consulte as normas de conduta e os manuais de funções de todas as áreas em um único lugar.' };

  const contextualPageHeading = tab === 'manual'
    ? { ...pageHeading, kicker: 'NORMAS E REFERÊNCIAS', title: 'Normas', subtitle: 'Normas de conduta e manuais de funções reunidos em um único lugar.' }
    : pageHeading;

  return (
    <section className="workspace-screen" aria-label="Espaço de trabalho Team Celeris">
      <header className="workspace-topbar workspace-app-sidebar">
        <a className="workspace-brand" href="#workspace" aria-label="SolMar Celeris — Início" onClick={(event) => { event.preventDefault(); navigateToTab('home'); }}>
          <img src="/assets/solmar-celeris-logo.png" alt="SolMar Celeris" />
        </a>

        <div className="workspace-top-actions">
          <span className={`workspace-role workspace-role-${profile.role}`} title={`Nível de acesso: ${profile.role==='admin'?'Administrador':profile.role==='developer'?'Desenvolvedor':'Membro'}`}>{profile.role==='admin'?'Administrador':profile.role==='developer'?'Desenvolvedor':'Membro'}</span>
          <ProfileMenu
            client={client}
            userId={userId}
            fallbackName={displayName}
            photoUrl={avatarUrl}
            theme={theme}
            onThemeChange={onThemeChange}
            onUpdated={handleProfileUpdated}
            isDeveloper={isDeveloper&&editorDesktopAvailable}
            onOpenDeveloperStudio={() => {if(isDeveloper&&editorDesktopAvailable)setVisualEditorOpen(true);}}
            onLogout={handleProfileLogout}
          />
        </div>
        <nav className="workspace-nav workspace-desktop-nav" aria-label="Navegação principal">
          {(['files', 'activities', 'agenda', 'solmaria'] as WorkspaceTab[]).map((id) => workspaceTabs.find((item) => item.id === id)!).map((item) => (
            <Fragment key={item.id}>
              {item.id === 'agenda' ? (
                <>
                  <button type="button" title="Calendário" aria-label="Calendário" className={tab === 'agenda' && agendaSubtab === 'calendar' ? 'is-active' : ''} onClick={() => navigateToAgendaSubtab('calendar')} aria-current={tab === 'agenda' && agendaSubtab === 'calendar' ? 'page' : undefined}>
                    <span className="workspace-nav-icon"><CalendarDays aria-hidden="true" /></span>
                    <span className="workspace-nav-label">Calendário</span>
                  </button>

                </>
              ) : (
                <button type="button" title={item.label} aria-label={item.label} className={tab === item.id ? 'is-active' : ''} onClick={() => navigateToTab(item.id)} aria-current={tab === item.id ? 'page' : undefined}>
                  <span className="workspace-nav-icon"><item.icon aria-hidden="true" /></span>
                  <span className="workspace-nav-label">{item.label}</span>
                </button>
              )}
            </Fragment>
          ))}

          <button type="button" title="Reunião" aria-label="Reunião" onClick={() => setMeetingsOpen(true)}>
            <span className="workspace-nav-icon"><Video aria-hidden="true" /></span><span className="workspace-nav-label">Reunião</span>
          </button>
          <button type="button" title="Chat" aria-label="Chat" onClick={() => setChatOpen(true)}>
            <span className="workspace-nav-icon"><MessageCircle aria-hidden="true" /></span><span className="workspace-nav-label">Chat</span>
          </button>
          <button ref={desktopMoreTriggerRef} type="button" className={customPage || ['conversations', 'manual'].includes(tab) || (tab === 'agenda' && agendaSubtab === 'availability') ? 'is-active workspace-more-trigger' : 'workspace-more-trigger'} title="Mais opções" aria-label="Mais opções" aria-current={['conversations', 'manual'].includes(tab) || (tab === 'agenda' && agendaSubtab === 'availability') ? 'page' : undefined} aria-expanded={moreMenuOpen} aria-controls={moreMenuOpen ? 'workspace-more-menu' : undefined} onClick={() => setMoreMenuOpen((open) => !open)}>
            <span className="workspace-nav-icon"><MoreHorizontal aria-hidden="true" /></span><span className="workspace-nav-label">Mais</span>
          </button>
        </nav>
      </header>

      <button type="button" className="workspace-help-floater" aria-label="Ajuda do Team Celeris" title="Ajuda" aria-expanded={helpOpen} onClick={() => setHelpOpen((open) => !open)}>
        <HelpCircle aria-hidden="true" />
      </button>
      {helpOpen && (
        <section className="workspace-help-panel" role="dialog" aria-label="Assistente de ajuda do Team Celeris">
          <header className="workspace-help-header">
            <div className="workspace-help-identity">
              <span className="workspace-help-robot"><Bot size={20} aria-hidden="true" /></span>
              <span><strong>Assistente Team Celeris</strong><small>Ajuda inteligente do aplicativo</small></span>
            </div>
            <div className="workspace-help-header-actions">
              <button type="button" aria-label="Nova conversa" title="Nova conversa" onClick={() => setHelpMessages([{ role: 'assistant', content: 'Olá! Sou o assistente do Team Celeris. 🤖\n\nPosso orientar você sobre as funções do aplicativo, explicar onde encontrar cada recurso e mostrar o passo a passo. O que você precisa fazer?' }])}><Trash2 size={16} /></button>
              <button type="button" aria-label="Fechar ajuda" title="Fechar" onClick={() => setHelpOpen(false)}><X size={18} /></button>
            </div>
          </header>
          <div className="workspace-help-messages" aria-live="polite" aria-relevant="additions">
            {helpMessages.map((message, index) => (
              <div className={`workspace-help-message ${message.role === 'user' ? 'is-user' : 'is-assistant'}`} key={index}>
                {message.role === 'assistant' && <span className="workspace-help-message-avatar"><Bot size={15} aria-hidden="true" /></span>}
                <p>{message.content}</p>
              </div>
            ))}
            {helpSending && <div className="workspace-help-typing"><span className="workspace-help-message-avatar"><Bot size={15} aria-hidden="true" /></span><span>O assistente está preparando a resposta…</span></div>}
          </div>
          {helpMessages.length === 1 && (
            <div className="workspace-help-suggestions">
              <button type="button" onClick={() => void sendHelpMessage('Como atualizo minhas atividades da semana?')}>Atualizar atividades</button>
              <button type="button" onClick={() => void sendHelpMessage('Como publico um comunicado?')}>Publicar comunicado</button>
              <button type="button" onClick={() => void sendHelpMessage('Como uso o calendário e as disponibilidades?')}>Calendário e horários</button>
            </div>
          )}
          <form className="workspace-help-composer" onSubmit={submitHelpMessage}>
            <input
              value={helpDraft}
              onChange={(event) => setHelpDraft(event.target.value)}
              placeholder="Pergunte como usar o Team Celeris…"
              aria-label="Mensagem para o assistente"
              maxLength={2000}
              disabled={helpSending}
            />
            <button type="submit" aria-label="Enviar mensagem" title="Enviar mensagem" disabled={!helpDraft.trim() || helpSending}><Send size={18} /></button>
          </form>
          <p className="workspace-help-disclaimer">Orientações baseadas na documentação do aplicativo. O assistente não altera registros.</p>
        </section>
      )}

      <nav className="workspace-nav workspace-bottom-nav" aria-label="Navegação principal">
        <button type="button" title="Arquivos" aria-label="Arquivos" className={tab === 'files' ? 'is-active' : ''} onClick={() => navigateToTab('files')} aria-current={tab === 'files' ? 'page' : undefined}>
          <span className="workspace-nav-icon"><Folder aria-hidden="true" /></span><span className="workspace-nav-label">Arquivos</span>
        </button>
        <button type="button" title="Atividades" aria-label="Atividades" className={tab === 'activities' ? 'is-active' : ''} onClick={() => navigateToTab('activities')} aria-current={tab === 'activities' ? 'page' : undefined}>
          <span className="workspace-nav-icon"><ClipboardList aria-hidden="true" /></span><span className="workspace-nav-label">Atividades</span>
        </button>
        <button type="button" title="Calendário" aria-label="Calendário" className={tab === 'agenda' && agendaSubtab === 'calendar' ? 'is-active' : ''} onClick={() => navigateToAgendaSubtab('calendar')} aria-current={tab === 'agenda' && agendaSubtab === 'calendar' ? 'page' : undefined}>
          <span className="workspace-nav-icon"><CalendarDays aria-hidden="true" /></span><span className="workspace-nav-label">Calendário</span>
        </button>
        <button type="button" title="Chat" aria-label="Chat" className={chatOpen ? 'is-active' : ''} aria-pressed={chatOpen} onClick={() => setChatOpen(true)}>
          <span className="workspace-nav-icon"><MessageCircle aria-hidden="true" /></span><span className="workspace-nav-label">Chat</span>
        </button>
        <button type="button" title="Reunião" aria-label="Reunião" className={meetingsOpen ? 'is-active' : ''} aria-pressed={meetingsOpen} onClick={() => setMeetingsOpen(true)}>
          <span className="workspace-nav-icon"><Video aria-hidden="true" /></span><span className="workspace-nav-label">Reunião</span>
        </button>
        <button type="button" title="SolMar.IA" aria-label="SolMar.IA" className={tab === 'solmaria' ? 'is-active' : ''} onClick={() => navigateToTab('solmaria')} aria-current={tab === 'solmaria' ? 'page' : undefined}>
          <span className="workspace-nav-icon"><Bot aria-hidden="true" /></span><span className="workspace-nav-label">SolMar.IA</span>
        </button>
        <button type="button" title="Mais" aria-label="Mais opções" aria-current={ ['conversations', 'manual'].includes(tab) || (tab === 'agenda' && agendaSubtab === 'availability') ? 'page' : undefined} aria-expanded={moreMenuOpen} className={moreMenuOpen || customPage || ['conversations', 'manual'].includes(tab) || (tab === 'agenda' && agendaSubtab === 'availability') ? 'is-active' : ''} onClick={() => setMoreMenuOpen((open) => !open)}>
          <span className="workspace-nav-icon"><span className="workspace-more-dots">•••</span></span><span className="workspace-nav-label">Mais</span>
        </button>
      </nav>
      {moreMenuOpen && <div id="workspace-more-menu" ref={moreMenuRef} className="workspace-more-menu" role="menu" aria-label="Mais seções">
        <button type="button" role="menuitem" className={tab === 'agenda' && agendaSubtab === 'availability' ? 'is-active' : ''} aria-current={tab === 'agenda' && agendaSubtab === 'availability' ? 'page' : undefined} onClick={() => { setMoreMenuOpen(false); navigateToAgendaSubtab('availability'); }}><ClockWithArrowsIcon/> Disponibilidades</button>
        <button type="button" role="menuitem" className={tab === 'conversations' ? 'is-active' : ''} aria-current={tab === 'conversations' ? 'page' : undefined} onClick={() => { setMoreMenuOpen(false); navigateToTab('conversations'); }}><Megaphone/> Comunicados</button>
        <button type="button" role="menuitem" className={tab === 'manual' ? 'is-active' : ''} aria-current={tab === 'manual' ? 'page' : undefined} onClick={() => { setMoreMenuOpen(false); navigateToTab('manual'); }}><BookOpen/> Normas</button>
        {customPages.map(p=><button type="button" role="menuitem" key={p.id} className={customPage===p.id?'is-active':''} aria-current={customPage===p.id?'page':undefined} onClick={()=>navigateEditorPage(p.id)}><Folder/> {p.label}</button>)}
      </div>}
      <button type="button" className="workspace-files-floater" onClick={() => navigateToTab('files')} aria-label="Abrir Arquivos" title="Arquivos">
        <Folder aria-hidden="true" />
      </button>

      <div className={`workspace-frame${workspacePopupOpen ? ' is-popup' : ''}`} role={workspacePopupOpen ? 'dialog' : undefined} aria-modal={workspacePopupOpen || undefined} aria-label={workspacePopupOpen ? contextualPageHeading.title : undefined}>
        <main className={`workspace-main${tab === 'membersChat' ? ' is-chat-page' : ''}${tab === 'home' ? ' is-home-page' : ' is-fullscreen-page'}${tab === 'solmaria' ? ' is-solmaria-page' : ''}`} id="workspace" data-custom-page={customPage||undefined}>
          {tab === 'home' && (
            <section className="home-workspace-intro" aria-label="Visão geral do workspace">
              <div className="home-workspace-hero">
                <div className="home-workspace-welcome">
                  <span className="home-workspace-eyebrow"><span aria-hidden="true"/> TEAM CELERIS · ESPAÇO DE TRABALHO</span>
                  <h1>Olá, {displayName.trim().split(/\s+/)[0] || 'integrante'}!</h1>
                  <p>Organize suas atividades, acompanhe a evolução da equipe e acesse suas ferramentas em um só lugar.</p>
                  <div className="home-workspace-period"><CalendarDays size={15} aria-hidden="true"/><span>{formatFullDate(cycleStart)} – {formatFullDate(cycleEnd)} · {cycleWeeksCount} semanas</span></div>
                </div>
                <div className="home-workspace-controls">
                  <label className="home-workspace-week">
                    <span>Período de acompanhamento</span>
                    <select value={feedAllPeriod ? '__all__' : selectedWeekStart} onChange={(event) => { if (event.target.value === '__all__') setFeedAllPeriod(true); else { setFeedAllPeriod(false); setSelectedWeekStart(event.target.value); } }} disabled={!weeks.length}>
                      {weeks.length > 0 && <option value="__all__">Todo o período · {formatFullDate(cycleStart)} – {formatFullDate(cycleEnd)}</option>}
                      {weeks.length ? weeks.map(week => <option key={week.start} value={week.start}>Semana {String(week.number).padStart(2, '0')} · {formatWeekRange(week)}</option>) : <option value="">Nenhuma semana cadastrada</option>}
                    </select>
                  </label>
                  <div className="home-workspace-actions">
                    {profile.role === 'admin' && <button type="button" onClick={() => { setPeriodError(''); setPeriodDialogOpen(true); }}>Editar período</button>}
                    <button type="button" onClick={() => void loadData(true)} disabled={loading || refreshing}>{refreshing ? 'Atualizando…' : '↻ Atualizar dados'}</button>
                  </div>
                </div>
              </div>
              <div className="home-workspace-tools" aria-label="Acesso rápido">
                <div className="home-workspace-section-title"><h2>Acesso rápido</h2><span>Ferramentas de trabalho</span></div>
                <div className="home-workspace-tool-grid">
                  <button type="button" onClick={() => navigateToTab('activities')}><span className="home-tool-icon"><ClipboardList size={21}/></span><span className="home-tool-copy"><strong>Atividades</strong><small>Tarefas e entregas</small></span><span className="home-tool-arrow" aria-hidden="true">›</span></button>
                  <button type="button" onClick={() => navigateToAgendaSubtab('calendar')}><span className="home-tool-icon"><CalendarDays size={21}/></span><span className="home-tool-copy"><strong>Calendário</strong><small>Eventos e prazos</small></span><span className="home-tool-arrow" aria-hidden="true">›</span></button>
                  <button type="button" onClick={() => navigateToTab('files')}><span className="home-tool-icon"><Folder size={21}/></span><span className="home-tool-copy"><strong>Arquivos</strong><small>Documentos da equipe</small></span><span className="home-tool-arrow" aria-hidden="true">›</span></button>
                  <button type="button" className="home-tool-ai" onClick={() => navigateToTab('solmaria')}><span className="home-tool-icon"><Bot size={21}/></span><span className="home-tool-copy"><strong>SolMar.IA</strong><small>Assistente e automações</small></span><span className="home-tool-arrow" aria-hidden="true">›</span></button>
                </div>
              </div>
            </section>
          )}
          {tab !== 'solmaria' && tab !== 'home' && (
          <div className={`workspace-page-heading${tab === 'agenda' ? ' is-calendar-heading' : ''}${tab === 'activities' ? ' is-activities-heading' : ''}`}>
            <div className="workspace-heading-identity">
              <span className="workspace-heading-icon" aria-hidden="true">
                {tab === 'activities' ? <ClipboardList /> : tab === 'agenda' ? <CalendarDays /> : tab === 'conversations' ? <Megaphone /> : tab === 'membersChat' ? <MessageCircle /> : tab === 'files' ? <Folder /> : <BookOpen />}
              </span>
              <div className="workspace-heading-copy">
                <p className="workspace-kicker">{contextualPageHeading.kicker}</p>
                <h1>{tab === 'agenda' ? (agendaSubtab === 'calendar' ? 'Calendário' : agendaSubtab === 'availability' ? 'Disponibilidades' : 'Reuniões') : contextualPageHeading.title}</h1>
                <p className="workspace-subtitle">{contextualPageHeading.subtitle}</p>
              </div>
            </div>
            <div className="workspace-heading-actions">
              {workspacePopupOpen && <button className="workspace-popup-close" type="button" aria-label="Fechar guia" title="Fechar" onClick={() => { setWorkspacePopupOpen(false); navigateToTab('home'); }}><X aria-hidden="true" /></button>}
              {tab === 'membersChat' && <button className="workspace-refresh" type="button" onClick={() => navigateToTab(chatReturnTab)}><ArrowLeftRight size={14} /> Voltar ao workspace</button>}
              {tab === 'activities' && <span className="workspace-cycle-chip">PERÍODO · {formatFullDate(cycleStart)} – {formatFullDate(cycleEnd)} · {cycleWeeksCount} SEMANAS</span>}
              {tab === 'activities' && profile.role === 'admin' && <button className="workspace-refresh workspace-period-button" type="button" onClick={() => { setPeriodError(''); setPeriodDialogOpen(true); }}>Editar período</button>}
              {tab === 'activities' && <button className="workspace-refresh" type="button" onClick={() => void loadData(true)} disabled={loading || refreshing}>
                {refreshing ? 'Atualizando…' : '↻ Atualizar'}
              </button>}
              {tab === 'activities' && profile.role === 'admin' && (
                <>
                  <input
                    ref={activityImportInput}
                    type="file"
                    accept="application/json,.json"
                    hidden
                    onChange={(event) => void importActivitiesFile(event.currentTarget.files?.[0])}
                  />
                  <button className="workspace-refresh workspace-import-button" type="button" title="Importar o arquivo JSON com as atividades de 2027" aria-label="Importar JSON 2027" onClick={() => activityImportInput.current?.click()} disabled={importingActivities || loading}>
                    <FileUp size={15} aria-hidden="true" /> {importingActivities ? 'Importando 2027…' : 'Importar JSON 2027'}
                  </button>
                  <button className="workspace-add-button" type="button" onClick={() => { setDialogError(''); setDialogActivity(null); }}>
                    <span aria-hidden="true">+</span> Nova atividade
                  </button>
                </>
              )}
            </div>
          </div>
          )}

          <div id="tc-builder-mount" className="tc-builder-canvas"/>
          {tab === 'agenda' && <div className="workspace-module-tabs is-agenda" role="tablist" aria-label="Guias do calendário">
            <button type="button" role="tab" aria-selected={agendaSubtab === 'calendar'} className={agendaSubtab === 'calendar' ? 'is-active' : ''} onClick={() => navigateToAgendaSubtab('calendar')}><CalendarDays aria-hidden="true" /><span>Calendário</span></button>
            <button type="button" role="tab" aria-selected={agendaSubtab === 'availability'} className={agendaSubtab === 'availability' ? 'is-active' : ''} onClick={() => navigateToAgendaSubtab('availability')}><ClockWithArrowsIcon size={20} /><span>Disponibilidades</span></button>
            </div>}

          {tab === 'home' && <p className="workspace-permission-note">{permissionSummary}</p>}

          {errorMessage && (
            <div className="workspace-alert workspace-alert-error" role="alert">
              <strong>Não foi possível carregar as informações.</strong>
              <p>{errorMessage}</p>
              <span>Confira se o banco recebeu a migração e se este usuário tem perfil ativo. Não altere as políticas RLS para contornar o erro.</span>
            </div>
          )}
          {feedback && <p className="workspace-feedback" role="status">{feedback}</p>}
          {pushTargetNotice && <p className="workspace-feedback" role="status">{pushTargetNotice}</p>}



          {tab === 'home' && <PerformancePanel
            periodLabel={feedAllPeriod ? `Todo o período · ${formatFullDate(cycleStart)} – ${formatFullDate(cycleEnd)}` : selectedWeek ? `Semana ${selectedWeek.number} · ${formatWeekRange(selectedWeek)}` : 'Indicadores do ciclo atual'}
            items={(feedAllPeriod ? visibleActivities : feedActivities).map((activity) => {
              const weeklyStatus = feedAllPeriod ? generalStatusById.get(activity.id) : updatesForWeek.get(activity.id)?.status;
              const generalStatus = generalStatusById.get(activity.id);
              const status = (weeklyStatus === 'completed' || (feedAllPeriod && activity.flow_status === 'done')) ? 'completed'
                : activity.flow_status === 'blocked' ? 'blocked'
                : generalStatus === 'overdue' ? 'overdue'
                : (weeklyStatus === 'in_progress' || (feedAllPeriod && activity.flow_status === 'in_progress')) ? 'in_progress'
                : 'pending';
              return {
                id: activity.id,
                code: activity.code,
                name: activity.name,
                area: areasById.get(activity.area_id)?.name ?? 'Sem área',
                responsible: activity.responsible_name,
                dueDate: activity.due_date,
                status,
              };
            })}
          />}
          {tab === 'home' && (
            <div className="workspace-feed-layout">
            <section className="workspace-week-section workspace-feed-main" aria-labelledby="selected-week-title">
              <div className="workspace-week-heading">
                <div>
                  <p className="workspace-kicker">{feedAllPeriod ? 'VISÃO CONSOLIDADA DO PROJETO' : 'REGISTRO DA SEMANA'}</p>
                  <h2 id="selected-week-title">{feedAllPeriod ? 'Todo o período' : selectedWeek ? formatWeekRange(selectedWeek) : 'Ciclo sem semanas'}</h2>
                  <p>{feedAllPeriod ? `${formatFullDate(cycleStart)} – ${formatFullDate(cycleEnd)} · ${visibleActivities.length} de ${feedActivities.length} atividade(s) · ${weekCalendarEvents.length} evento(s)` : selectedWeek ? `Semana ${selectedWeek.number} de ${cycleWeeksCount} · ${expectedActivities.length} atividade(s) · ${weekCalendarEvents.length} evento(s)` : 'Configure o ciclo do time no Supabase.'}</p>
                </div>
                <span className="home-week-count">{weekEventsLoading ? 'Carregando agenda…' : `${weekCalendarEvents.length} evento(s) ${feedAllPeriod ? 'no período' : 'na semana'}`}</span>
              </div>

              {!feedAllPeriod && !weeklyDetailsMigrationAvailable && <div className="workspace-alert" role="status">
                <strong>Relato detalhado e histórico ainda não estão habilitados.</strong>
                <p>Aplique <code>supabase/migrations/20261108122000_weekly_update_details_history.sql</code> no Supabase para liberar os novos campos. O acompanhamento existente continua disponível.</p>
              </div>}

              {loading ? <WorkspaceLoading /> : (
                <>
                  {visibleActivities.length === 0 && weekCalendarEvents.length === 0 && !weekEventsLoading && (
                    <EmptyState title={activities.length === 0 ? 'Nenhuma atividade foi encontrada.' : 'Nada previsto com estes filtros.'}>
                      {activities.length === 0
                        ? 'Confirme no SQL Editor se a migração foi aplicada no Supabase que este site está usando.'
                        : (feedAllPeriod ? 'Nenhuma atividade neste período com os filtros atuais.' : 'Tente outra semana ou limpe os filtros. Atividades aparecem aqui de acordo com sua frequência e janela de datas.')}
                    </EmptyState>
                  )}
                  {feedAllPeriod && <div className="feed-period-note feed-period-filter-bar">
                    <div className="feed-period-filter-fields" role="group" aria-label="Filtros de atividades do período">
                      <label><span>Setor</span><select value={filters.area} onChange={event => updateFilter('area', event.target.value)}><option value="">Todos os setores</option>{areas.filter(area => area.is_active || periodActivities.some(activity => activity.area_id === area.id) || filters.area === area.id).map(area => <option key={area.id} value={area.id}>{area.name}{area.is_active ? '' : ' · inativo'}</option>)}</select></label>
                      <label><span>Tipo de atividade</span><select value={filters.type} onChange={event => updateFilter('type', event.target.value)}><option value="">Todos os tipos</option>{(Object.keys(activityTypeLabels) as ActivityType[]).map(type => <option key={type} value={type}>{activityTypeLabels[type]}</option>)}</select></label>
                      <button type="button" onClick={() => setFilters(defaultFilters)} disabled={!Object.values(filters).some(Boolean)}>Limpar filtros</button>
                      <span className="feed-period-filter-count" role="status">{visibleActivities.length} de {feedActivities.length} atividades</span>
                    </div>
                    <button type="button" onClick={() => setFeedAllPeriod(false)}>Voltar à semana selecionada</button>
                    <small className="feed-period-filter-hint">Cada atividade aparece uma única vez. Selecione uma semana para preencher ou editar o relato semanal.</small>
                  </div>}
                  {feedAllPeriod && visibleActivities.length === 0 && feedActivities.length > 0 && weekCalendarEvents.length > 0 && <p className="workspace-week-events-note">Nenhuma atividade corresponde aos filtros selecionados.</p>}
                  {feedAllPeriod && visibleActivities.length > 0 && <div className="feed-period-list">
                    {visibleActivities.map(activity => <article key={activity.id} className="feed-period-card">
                      <div className="feed-period-card-top"><span className="workspace-code">{activity.code}</span><span>{activityFlowLabels[activity.flow_status]}</span></div>
                      <h3>{activity.name}</h3>
                      <p>{areasById.get(activity.area_id)?.name ?? 'Sem área'} · {activityTypeLabels[activity.activity_type]}</p>
                      {activity.description && <p>{activity.description}</p>}
                      <div className="feed-period-facts"><span>Responsável: {activity.responsible_name || 'A definir'}</span><span>Início: {activity.start_date ? formatShortDate(activity.start_date) : 'Início do ciclo'} · Prazo: {activity.due_date ? formatShortDate(activity.due_date) : 'Fim do ciclo'}</span><span>Situação dos registros: {generalStatusLabels[generalStatusById.get(activity.id) ?? 'not_started']}</span></div>
                      {activity.expected_deliverable && <p><strong>Entrega esperada: </strong>{activity.expected_deliverable}</p>}
                    </article>)}
                  </div>}
                  {!feedAllPeriod && visibleActivities.length > 0 && <div className="workspace-week-list">
                  {visibleActivities.map((activity) => {
                    const saved = updatesForWeek.get(activity.id);
                    const draft = drafts[activity.id] ?? {
                      status: 'not_started' as WeeklyStatus,
                      justification: '',
                      completed_work: '', pending_work: '', difficulties: '', dependency_notes: '', next_action: '',
                    };
                    const area = areasById.get(activity.area_id);
                    const mayUpdate = mayUpdateActivity(activity);
                    return (
                      <WeeklyActivityCard
                        key={`${activity.id}:${selectedWeek?.start ?? ''}:${saved?.updated_at ?? 'novo'}`}
                        client={client}
                        activity={activity}
                        areaName={area?.name ?? 'Área removida'}
                        weekStart={selectedWeek?.start ?? ''}
                        draft={draft}
                        saved={saved}
                        canUpdate={mayUpdate}
                        saving={savingWeeklyId === activity.id}
                        busy={savingWeeklyId === activity.id || savingFlowId === activity.id}
                        attachmentBusy={savingFlowId === activity.id}
                        detailsMigrationAvailable={weeklyDetailsMigrationAvailable}
                        attachments={activityAttachments.filter((attachment) => attachment.activity_id === activity.id)}
                        attachmentUrls={attachmentUrls}
                        driveDraft={driveDraftById[activity.id] ?? { name: '', url: '' }}
                        onDraftChange={(patch) => setDrafts((current) => ({ ...current, [activity.id]: { ...(current[activity.id] ?? draft), ...patch } }))}
                        onSave={() => void saveWeekly(activity)}
                        onUploadFiles={(files) => void uploadActivityFiles(activity, files)}
                        onDriveDraftChange={(patch) => setDriveDraftById((current) => ({
                          ...current,
                          [activity.id]: { ...(current[activity.id] ?? { name: '', url: '' }), ...patch },
                        }))}
                        onAddDriveLink={() => void addActivityDriveLink(activity)}
                      />
                    );
                  })}
                  </div>}
                  {weekEventsError && <p className="workspace-week-events-note">Os eventos do calendário não puderam ser carregados. Confira se as migrations do Calendário estão aplicadas no Supabase.</p>}
                  {weekEventsLoading && <p className="workspace-week-events-note">{feedAllPeriod ? 'Carregando eventos do período…' : 'Carregando eventos da semana…'}</p>}
                  {weekCalendarEvents.length > 0 && (
                    <section className="workspace-week-events" aria-labelledby="week-events-title">
                      <div className="workspace-week-events-heading">
                        <div><p className="workspace-kicker">CALENDÁRIO</p><h3 id="week-events-title">{feedAllPeriod ? "Eventos do período" : "Eventos desta semana"}</h3></div>
                        <span>{weekCalendarEvents.length} evento(s)</span>
                      </div>
                      <div className="workspace-week-events-list">
                        {weekCalendarEvents.map((event) => (
                          <article className={`workspace-week-event is-${event.event_scope}`} key={event.id}>
                            <div className="workspace-week-event-date"><CalendarDays aria-hidden="true" /><strong>{formatShortDate(event.event_date)}</strong>{event.start_time && <span>{event.start_time.slice(0, 5)}</span>}</div>
                            <div className="workspace-week-event-details"><span>{event.event_scope === 'internal' ? 'EVENTO INTERNO' : 'EVENTO EXTERNO'}</span><h4>{event.title}</h4>{event.location && <p>{event.location}</p>}</div>
                            <button type="button" onClick={() => { setCalendarFocusDate(event.event_date); navigateToAgendaSubtab('calendar'); }}>Ver no calendário</button>
                          </article>
                        ))}
                      </div>
                    </section>
                  )}
                </>
              )}
            </section>
            </div>
          )}

          {tab === 'activities' && (
            <section className="workspace-activities-section" aria-labelledby="activity-view-title">
              <div className="workspace-list-heading">
                <div><p className="workspace-kicker">FLUXO CONTÍNUO · SEM SPRINTS OBRIGATÓRIAS</p><h2 id="activity-view-title">Quadro Kanban de atividades</h2></div>
                <div className="activity-view-tools"><span className="workspace-count">{visibleActivities.length} de {activities.length}</span><button className={`workspace-refresh workspace-filter-icon-button${Object.values(filters).some(Boolean) ? ' has-active-filters' : ''}`} type="button" aria-label="Abrir filtros" title="Filtros" aria-expanded={activityFiltersOpen} aria-controls="workspace-filter-panel" onClick={() => setActivityFiltersOpen((current) => !current)}><Filter size={19} aria-hidden="true" />{Object.values(filters).some(Boolean) && <span className="workspace-filter-active-dot" aria-label="Filtros ativos" />}</button></div>
              </div>
          {tab === 'activities' && activityFiltersOpen && <div className="workspace-filter-panel is-marketplace" id="workspace-filter-panel">
            <div className="workspace-filter-panel-heading"><strong>Filtrar atividades</strong><button type="button" aria-label="Fechar filtros" onClick={() => setActivityFiltersOpen(false)}><X size={16} /></button></div>
            <label className="workspace-search">
              <span>Buscar</span>
              <input value={filters.search} onChange={(event) => updateFilter('search', event.target.value)} placeholder="Código, nome, descrição…" />
            </label>
            <label>
              <span>Responsável</span>
              <select value={filters.responsible} onChange={(event) => updateFilter('responsible', event.target.value)}>
                <option value="">Todos</option>
                {responsibleNames.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
            </label>
            <label>
              <span>Área</span>
              <select value={filters.area} onChange={(event) => updateFilter('area', event.target.value)}>
                <option value="">Todas</option>
                {activityEditorAreas.map((area) => <option key={area.id} value={area.id}>{area.is_active ? area.name : `${area.name} · inativa`}</option>)}
              </select>
            </label>
            <label>
              <span>Tipo</span>
              <select value={filters.type} onChange={(event) => updateFilter('type', event.target.value)}>
                <option value="">Todos</option>
                {(Object.keys(activityTypeLabels) as ActivityType[]).map((type) => <option key={type} value={type}>{activityTypeLabels[type]}</option>)}
              </select>
            </label>
            <label>
              <span>Situação geral</span>
              <select value={filters.status} onChange={(event) => updateFilter('status', event.target.value)}>
                <option value="">Todos</option>
                {Object.entries(generalStatusLabels).map(([status, label]) => <option key={status} value={status}>{label}</option>)}
              </select>
            </label>
            <label>
              <span>De</span>
              <input type="date" value={filters.from} onChange={(event) => updateFilter('from', event.target.value)} />
            </label>
            <label>
              <span>Até</span>
              <input type="date" value={filters.to} onChange={(event) => updateFilter('to', event.target.value)} />
            </label>
            <button className="workspace-clear-filters" type="button" onClick={() => setFilters(defaultFilters)}>Limpar filtros</button>
          </div>}
              {profile.role === 'admin' && (
                <section className="activity-wip-editor" aria-label="Configuração de limites WIP">
                  <div><strong>Limites WIP por área</strong><p>Opcional e configurável pela Administração; vazio significa sem limite. Ajuste após observar o fluxo da equipe.</p></div>
                  <label><span>Área do quadro</span><select value={wipAreaEditor} onChange={(event) => {
                    const areaId = event.target.value; setWipAreaEditor(areaId);
                    const next: Record<string, string> = {}; for (const stage of activityFlowStages) { const setting = wipLimits.find((item) => item.area_id === areaId && item.flow_status === stage); next[stage] = setting?.limit_count == null ? '' : String(setting.limit_count); }
                    setWipDrafts(next);
                  }}><option value="">Selecione uma área</option>{activityEditorAreas.map((area) => <option value={area.id} key={area.id}>{area.name}</option>)}</select></label>
                  {wipAreaEditor && <div className="activity-wip-fields">{activityFlowStages.map((stage) => <label key={stage}><span>{activityFlowLabels[stage]}</span><input aria-label={`Limite WIP para ${activityFlowLabels[stage]}`} type="number" min="0" step="1" placeholder="Sem limite" value={wipDrafts[stage] ?? ''} onChange={(event) => setWipDrafts((current) => ({ ...current, [stage]: event.target.value }))} /></label>)}<button type="button" onClick={() => void saveWipSettings()} disabled={savingWipKey === wipAreaEditor}>{savingWipKey ? 'Salvando…' : 'Salvar limites'}</button></div>}
                </section>
              )}
              {loading ? <WorkspaceLoading /> : (
                <>
                  {visibleActivities.length === 0 && <EmptyState title={activities.length === 0 ? 'Ainda não há atividades no banco.' : 'Nenhuma atividade corresponde aos filtros.'}>{activities.length === 0 ? 'Confirme que a migration exclusiva de fluxo e anexos foi aplicada no Supabase conectado.' : 'Limpe os filtros ou tente outra busca.'}</EmptyState>}
                  <div className="activity-board" aria-label="Quadro Kanban de atividades">
                  {boardColumns.map(({ key, label, cards, wipCount, exceededAreas, configuredLimit }) => (
                    <section
                      className={`activity-board-column${exceededAreas.length ? ' is-over-wip' : ''}${dragOverColumnId === key ? ' is-drop-target' : ''}`}
                      key={key}
                      aria-labelledby={`activity-stage-${key}`}
                      onDragOver={(event) => {
                        if (!draggedActivityId) return;
                        event.preventDefault();
                        event.dataTransfer.dropEffect = 'move';
                        setDragOverColumnId((current) => current === key ? current : key);
                      }}
                      onDragLeave={(event) => {
                        const next = event.relatedTarget;
                        if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
                          setDragOverColumnId((current) => current === key ? null : current);
                        }
                      }}
                      onDrop={(event) => void handleActivityDrop(event, key)}
                    >
                      <header><div><h3 id={`activity-stage-${key}`}>{label}</h3><span className="activity-board-count">{cards.length} cartão(ões)</span></div><span className={`activity-wip-badge${exceededAreas.length ? ' is-over' : ''}`}>{configuredLimit === null ? `${wipCount} · sem limite` : `WIP ${wipCount} · limite somado ${configuredLimit}`}</span></header>
                      {exceededAreas.length > 0 && <p className="activity-wip-warning" role="status">Limite excedido: {exceededAreas.map((item) => `${areasById.get(item.areaId)?.name ?? 'Área'} — ${activityFlowLabels[item.stage]} (${item.count}/${item.limit})`).join(', ')}</p>}
                      <div className="activity-board-cards">{cards.length ? cards.map(renderFlowCard) : <p className="activity-board-empty">Nenhum cartão nesta etapa.</p>}</div>
                    </section>
                  ))}
                  </div>
                </>
              )}
            </section>
          )}

          {tab === 'files' && (
            <section className="workspace-files-module" aria-label="Central de arquivos">
              <SharedContentWorkspace client={client} mode="files" userId={userId} isAdmin={profile.role === 'admin'} areas={activeAreas} members={members} areaId={null} isGeneralChannel={true} channelId={activeChannel?.id ?? ''} />
            </section>
          )}
          {tab === 'solmaria' && <SolmariaWorkspace client={client} userId={userId} isAdmin={profile.role === 'admin'} initialResources={resourceAnalysisRequested} initialDashboard={bscDashboardRequested} onClose={() => navigateToTab('home')} />}
          {tab === 'conversations' && (
            <SharedContentWorkspace client={client} mode="announcements" userId={userId} isAdmin={profile.role === 'admin'} areas={activeAreas} members={members} areaId={null} isGeneralChannel={true} channelId={activeChannel?.id ?? ''} targetAnnouncementId={pushTarget?.type === 'announcement' ? pushTarget.itemId : undefined} />
          )}
          {tab === 'agenda' && agendaSubtab === 'availability' && <AvailabilityWorkspace client={client} userId={userId} profile={profile} />}
          {tab === 'agenda' && agendaSubtab === 'calendar' && <TeamCalendar client={client} userId={userId} isAdmin={profile.role === 'admin'} initialDate={calendarFocusDate} initialEventId={pushTarget?.type === 'calendar' ? pushTarget.itemId : undefined} />}
          {tab === 'manual' && (
            <section className="workspace-documentation" aria-label="Documentação da equipe">
              <div className="workspace-documentation-tabs" role="tablist" aria-label="Seções da documentação">
                <button type="button" role="tab" aria-selected={manualSection === 'normas'} className={manualSection === 'normas' ? 'is-active' : ''} onClick={() => setManualSection('normas')}>Normas de Conduta</button>
                <button type="button" role="tab" aria-selected={manualSection === 'funcoes'} className={manualSection === 'funcoes' ? 'is-active' : ''} onClick={() => setManualSection('funcoes')}>Manuais de Funções</button>
              </div>
              {manualSection === 'normas' ? (
                <div className="workspace-normas-coming-soon" role="status"><span>EM BREVE</span></div>
              ) : <ManualFunctions />}
            </section>
          )}

          <footer className="workspace-footer" aria-label="Identidade do projeto">
            <img src="/assets/teamceleris-app-mark.png" alt="Símbolo do app Team Celeris" />
            <strong>TEAM CELERIS</strong>
            <i />
            <span>UFCI/RJ</span>
            <small>· DADOS DO SUPABASE</small>
          </footer>
        </main>
      </div>

      {meetingsOpen && (
        <section className={`workspace-meetings-overlay${meetingsFullscreen ? " is-fullscreen" : ""}${meetingRoomActive ? " is-in-call" : ""}`} role="dialog" aria-modal="true" aria-label="Reuniões Team Celeris">
          <div className="workspace-meetings-dialog">
            <header className="workspace-chat-overlay-header workspace-meetings-dialog-header">
              <div className="workspace-chat-overlay-title"><Video aria-hidden="true" /><strong>{meetingRoomActive ? meetingRoomTitle || "Reunião em andamento" : "Reuniões"}</strong>{!meetingRoomActive && <span className="workspace-meetings-header-caption">Team Celeris · Videoconferência</span>}</div>
              <div className="workspace-chat-overlay-actions">
                <button type="button" className="workspace-meetings-window-action" aria-label={meetingsFullscreen ? "Sair da tela cheia" : "Expandir para tela cheia"} title={meetingsFullscreen ? "Sair da tela cheia" : "Expandir"} onClick={() => setMeetingsFullscreen(value => !value)}>
                  {meetingsFullscreen ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
                </button>
                <button type="button" className="workspace-chat-close" aria-label="Fechar Reuniões" title="Fechar Reuniões" onClick={() => { if (meetingRoomActive && !window.confirm('Fechar esta janela desconectará você da reunião. Deseja continuar?')) return; setMeetingsOpen(false); setMeetingsFullscreen(false); setMeetingRoomActive(false); }}><X aria-hidden="true" /></button>
              </div>
            </header>
            <div id="tc-builder-meetings" className="tc-builder-canvas"/>
            <div className="workspace-meetings-overlay-body">
              <MeetingsWorkspace client={client} userId={userId} displayName={displayName} onRoomActiveChange={handleRoomActiveChange} initialRoomId={meetingInviteId} />
            </div>
          </div>
        </section>
      )}

      {chatOpen && (
        <section className="workspace-chat-overlay" role="dialog" aria-modal="true" aria-label="Chat SolMar Celeris">
          <header className="workspace-chat-overlay-header">
            <div className="workspace-chat-overlay-title"><MessageCircle aria-hidden="true" /><strong>Chat</strong></div>
            <div className="workspace-chat-overlay-actions">
              <button type="button" className="workspace-chat-close" aria-label="Fechar Chat" title="Fechar Chat" onClick={() => setChatOpen(false)}><X aria-hidden="true" /></button>
            </div>
          </header>
          <div id="tc-builder-chat" className="tc-builder-canvas"/>
          <div className="workspace-chat-overlay-body">
            <TeamChat client={client} userId={userId} isAdmin={profile.role === 'admin'} members={members} onMembersChanged={() => void loadData(true)} onClose={() => setChatOpen(false)} initialMessageId={pushTarget?.type === 'chat' ? pushTarget.messageId : undefined} initialConversationId={pushTarget?.type === 'chat' ? pushTarget.conversationId : undefined} initialConversationType={pushTarget?.type === 'chat' ? pushTarget.conversationType : undefined} initialDirectUserId={chatTargetUserId} onInitialDirectHandled={handleInitialDirectHandled} openCreateGroup={chatCreateGroupRequest} onCreateGroupHandled={handleCreateGroupHandled} />
          </div>
        </section>
      )}

      {dialogActivity !== false && (
        <ActivityDialog
          activity={dialogActivity}
          areas={activityEditorAreas}
          members={members}
          busy={savingActivity}
          error={dialogError}
          onClose={() => { if (!savingActivity) { setDialogActivity(false); setDialogError(''); } }}
          onSave={(form, submission) => void saveActivity(form, submission)}
        />
      )}
      {periodDialogOpen && (
        <ProjectPeriodDialog
          startDate={cycleStart}
          endDate={cycleEndDate}
          busy={savingPeriod}
          error={periodError}
          migrationAvailable={periodMigrationAvailable}
          onClose={() => { if (!savingPeriod) setPeriodDialogOpen(false); }}
          onSave={(start, end) => void saveProjectPeriod(start, end)}
        />
      )}
      <LiveVisualEditor client={client} userId={userId} isDeveloper={isDeveloper} open={visualEditorOpen} onClose={() => setVisualEditorOpen(false)} page={meetingsOpen?"meetings":chatOpen?"chat":customPage||(tab==="agenda"&&agendaSubtab==="availability"?"availability":tab)} onNavigate={navigateEditorPage} onPagesChange={setCustomPages}/>
    </section>
  );
}

function WorkspaceLoading() {
  return <div className="workspace-loading" role="status"><span />Carregando informações do Supabase…</div>;
}

function EmptyState({ title, children }: { title: string; children: string }) {
  return <div className="workspace-empty"><span aria-hidden="true">○</span><strong>{title}</strong><p>{children}</p></div>;
}

function ProjectPeriodDialog({
  startDate,
  endDate,
  busy,
  error,
  migrationAvailable,
  onClose,
  onSave,
}: {
  startDate: string;
  endDate: string;
  busy: boolean;
  error: string;
  migrationAvailable: boolean;
  onClose: () => void;
  onSave: (start: string, end: string) => void;
}) {
  const [start, setStart] = useState(startDate);
  const [end, setEnd] = useState(endDate);

  useEffect(() => {
    setStart(startDate);
    setEnd(endDate);
  }, [startDate, endDate]);

  return (
    <div className="workspace-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="workspace-dialog" role="dialog" aria-modal="true" aria-labelledby="period-dialog-title">
        <div className="workspace-dialog-heading">
          <div>
            <p className="workspace-kicker">CONFIGURAÇÃO DO PROJETO</p>
            <h2 id="period-dialog-title">Ajustar período</h2>
          </div>
          <button type="button" className="workspace-dialog-close" aria-label="Fechar" onClick={onClose} disabled={busy}>×</button>
        </div>
        <p className="workspace-dialog-note">O período define as semanas disponíveis para acompanhamento de toda a equipe. O término é inclusivo; a última semana pode ser parcial. Alterá-lo não apaga atividades ou atualizações; registros fora do intervalo deixam de aparecer no acompanhamento até que o período seja ampliado novamente.</p>
        {!migrationAvailable && <p className="workspace-dialog-error" role="alert">Para salvar, aplique `20261104120000_workspace_project_period.sql` no Supabase e atualize esta página.</p>}
        <form className="workspace-activity-form workspace-period-form" onSubmit={(event) => { event.preventDefault(); onSave(start, end); }}>
          <label><span>Início do projeto <b>obrigatório</b></span>
            <input type="date" required value={start} onChange={(event) => setStart(event.target.value)} />
          </label>
          <label><span>Fim do projeto <b>obrigatório</b></span>
            <input type="date" required min={start} value={end} onChange={(event) => setEnd(event.target.value)} />
          </label>
          <p className="workspace-period-help form-span-2">O início pode ser qualquer data. A semana que contém esse dia começa na segunda-feira correspondente; o acompanhamento inicia na data escolhida. Padrão do projeto: 09/11/2026 a 22/12/2027.</p>
          {error && <p className="workspace-dialog-error form-span-2" role="alert">{error}</p>}
          <div className="workspace-dialog-actions form-span-2">
            <button type="button" className="workspace-cancel-button" onClick={onClose} disabled={busy}>Cancelar</button>
            <button type="submit" className="workspace-save-button" disabled={busy || !migrationAvailable}>{busy ? 'Salvando…' : 'Salvar período'}</button>
          </div>
        </form>
      </section>
    </div>
  );
}

function ActivityDialog({
  activity,
  areas,
  members,
  busy,
  error,
  onClose,
  onSave,
}: {
  activity: Activity | null;
  areas: Area[];
  members: ActivityMember[];
  busy: boolean;
  error: string;
  onClose: () => void;
  onSave: (form: ActivityFormState, submission: AttachmentSubmission) => void;
}) {
  const [form, setForm] = useState<ActivityFormState>(() => makeFormState(activity, areas[0]?.id ?? ''));
  const [files, setFiles] = useState<File[]>([]);
  const [driveName, setDriveName] = useState('');
  const [driveUrl, setDriveUrl] = useState('');

  useEffect(() => {
    setForm(makeFormState(activity, areas[0]?.id ?? ''));
    setFiles([]); setDriveName(''); setDriveUrl('');
  }, [activity, areas]);

  function change<K extends keyof ActivityFormState>(key: K, value: ActivityFormState[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onSave(form, { files, driveName, driveUrl });
  }

  const orderedMembers = [...members].sort((a, b) => a.full_name.localeCompare(b.full_name, 'pt-BR'));

  return (
    <div className="workspace-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="workspace-dialog" role="dialog" aria-modal="true" aria-labelledby="activity-dialog-title">
        <div className="workspace-dialog-heading">
          <div>
            <p className="workspace-kicker">{activity ? `EDITAR · ${activity.code}` : 'NOVA ATIVIDADE'}</p>
            <h2 id="activity-dialog-title">{activity ? 'Atualizar atividade' : 'Cadastrar atividade'}</h2>
          </div>
          <button type="button" className="workspace-dialog-close" aria-label="Fechar" onClick={onClose} disabled={busy}>×</button>
        </div>
        <p className="workspace-dialog-note">O banco gera o código automaticamente e registra quem alterou as informações.</p>
        <form className="workspace-activity-form" onSubmit={handleSubmit}>
          <label className="form-span-2"><span>Área <b>obrigatória</b></span>
            <select required value={form.area_id} onChange={(event) => change('area_id', event.target.value)}>
              <option value="">Selecione uma área</option>
              {areas.map((area) => <option key={area.id} value={area.id}>{area.name}</option>)}
            </select>
          </label>
          <label className="form-span-2"><span>Nome da atividade <b>obrigatório</b></span>
            <input required maxLength={200} value={form.name} onChange={(event) => change('name', event.target.value)} placeholder="Ex.: Conferir o sistema de propulsão" />
          </label>
          <label className="form-span-2"><span>Descrição</span>
            <textarea rows={2} value={form.description} onChange={(event) => change('description', event.target.value)} />
          </label>
          <label><span>Tipo <b>obrigatório</b></span>
            <select value={form.activity_type} onChange={(event) => {
              const type = event.target.value as ActivityType;
              change('activity_type', type);
              if (type === 'rotina') change('frequency', 'Semanal');
              else if (type === 'condicional') change('frequency', 'Sob demanda');
              else change('frequency', 'Única');
            }}>
              {(Object.keys(activityTypeLabels) as ActivityType[]).map((type) => <option key={type} value={type}>{activityTypeLabels[type]}</option>)}
            </select>
          </label>
          {form.activity_type === 'rotina' ? (
            <label><span>Frequência <b>obrigatória</b></span>
              <select value={form.frequency} onChange={(event) => change('frequency', event.target.value)}>
                <option value="Semanal">Semanal</option><option value="Quinzenal">Quinzenal</option><option value="Mensal">Mensal</option>
              </select>
            </label>
          ) : (
            <label><span>Frequência / recorrência</span>
              <input value={form.frequency} onChange={(event) => change('frequency', event.target.value)} placeholder={form.activity_type === 'condicional' ? 'Sob demanda' : 'Única'} />
            </label>
          )}
          {form.activity_type === 'condicional' && (
            <label className="form-span-2"><span>Condição de execução <b>obrigatória</b></span>
              <textarea required rows={2} value={form.execution_condition} onChange={(event) => change('execution_condition', event.target.value)} placeholder="Quando esta atividade deve ser realizada?" />
            </label>
          )}
          <label><span>Data inicial</span>
            <input type="date" value={form.start_date} onChange={(event) => change('start_date', event.target.value)} />
          </label>
          <label><span>Prazo{form.activity_type === 'pontual' && <b> obrigatório</b>}</span>
            <input type="date" required={form.activity_type === 'pontual'} value={form.due_date} onChange={(event) => change('due_date', event.target.value)} />
          </label>
          <label><span>Responsável</span>
            <input maxLength={120} value={form.responsible_name} onChange={(event) => change('responsible_name', event.target.value)} placeholder="Nome ou A definir" />
          </label>
          <label><span>Vincular à conta da equipe</span>
            <select value={form.responsible_user_id} onChange={(event) => {
              const userId = event.target.value;
              change('responsible_user_id', userId);
              if (userId) {
                const member = orderedMembers.find((candidate) => candidate.user_id === userId);
                if (member?.full_name) change('responsible_name', member.full_name);
              }
            }}>
              <option value="">Sem vínculo de conta</option>
              {orderedMembers.map((member) => <option key={member.user_id} value={member.user_id}>{member.full_name || 'Integrante sem nome'}</option>)}
            </select>
          </label>
          <label className="form-span-2"><span>Entregável esperado</span>
            <textarea rows={2} value={form.expected_deliverable} onChange={(event) => change('expected_deliverable', event.target.value)} />
          </label>
          <label className="form-span-2"><span>Observações</span>
            <textarea rows={2} value={form.notes} onChange={(event) => change('notes', event.target.value)} />
          </label>
          <label><span>Prioridade</span><select value={form.priority} onChange={(event) => change('priority', event.target.value as ActivityPriority)}>{(Object.keys(activityPriorityLabels) as ActivityPriority[]).map((priority) => <option key={priority} value={priority}>{activityPriorityLabels[priority]}</option>)}</select></label>
          <label><span>Esforço (pontos simples)</span><input type="number" min="0" max="100" step="1" inputMode="numeric" value={form.effort_points} onChange={(event) => change('effort_points', event.target.value)} placeholder="Não estimado" /></label>
          <label className="form-span-2"><span>Anexar arquivos (máx. 15 MiB por arquivo)</span><input type="file" multiple accept="image/jpeg,image/png,image/gif,image/webp,image/heic,image/heif,application/pdf,text/plain,text/csv,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.presentationml.presentation" onChange={(event) => setFiles(Array.from(event.target.files ?? []))} />{files.length > 0 && <small>{files.map((file) => file.name).join(', ')}</small>}</label>
          <label><span>Nome para link Drive/Docs</span><input maxLength={240} value={driveName} onChange={(event) => setDriveName(event.target.value)} placeholder="Ex.: Documento de planejamento" /></label>
          <label><span>Link Google Drive/Docs</span><input type="url" value={driveUrl} onChange={(event) => setDriveUrl(event.target.value)} placeholder="https://drive.google.com/…" /></label>
          <p className="workspace-period-help form-span-2">Links externos aceitam somente HTTPS nos hosts exatos drive.google.com ou docs.google.com. Abrirão em nova aba; o acesso depende das permissões configuradas no Google.</p>
          {error && <p className="workspace-dialog-error form-span-2" role="alert">{error}</p>}
          <div className="workspace-dialog-actions form-span-2">
            <button type="button" className="workspace-cancel-button" onClick={onClose} disabled={busy}>Cancelar</button>
            <button type="submit" className="workspace-save-button" disabled={busy || areas.length === 0}>
              {busy ? 'Salvando…' : activity ? 'Salvar alterações' : 'Criar atividade'}
            </button>
          </div>
          {areas.length === 0 && <p className="workspace-dialog-error form-span-2">Não há áreas ativas disponíveis no Supabase; não é possível salvar uma atividade.</p>}
        </form>
      </section>
    </div>
  );
}
