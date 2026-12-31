'use client';
// The Calm frame (DESIGN.md, Layout): a 42px title bar, the workspace (sidebar, main pane, side panel with its icon strip)
// and a 26px status bar, built on Mantine (plan 2a). Light and Dark are Mantine's colour scheme; the three panes resize
// and remember their sizes.
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Bell, ChartColumn, ChevronDown, Code2, FileStack, Folder, Gauge, GitBranch, Globe, History, Kanban, MessageSquare, MessageSquareText, Moon, NotebookText, Sparkles,
  PanelLeft, PanelRightClose, PanelRightOpen, Pencil, Plus, Search, SlidersHorizontal, Sun, SquareTerminal, X } from 'lucide-react';
import { useLocalStorage } from '@mantine/hooks';
import { ActionIcon, Badge, Box, Button, Group, Popover, ScrollArea, Tabs, Text, TextInput, Title, Tooltip, UnstyledButton, useComputedColorScheme, useMantineColorScheme } from '@mantine/core';
import { Group as PanelGroup, Panel, Separator, useDefaultLayout } from 'react-resizable-panels';
import classes from './frame.module.css';
import { EmptyState } from './layout-parts';
import type { CalmTask, CalmWorkspace, TaskState } from './sample';
import { Kbd, Segmented, StateSymbol, TillerMark } from './frame-parts';
import { ChatView, type LiveReply } from './chat';
import { ChatDraftProvider, useChatDrafts } from './chat-drafts';
import type { Command, EditPrompt, Model, Team, Template } from '../../lib/teams-api';
import { TeamBoard, type EditAnswerLabel } from './board';
import { inboxWho, laneDisplayState, MANAGER_LABEL, nextLaneSpec, retryTaskCommand, retryTaskLabel, retryTaskReason, STATE_LABEL, teamDecisions, teamManagerState, type Decision } from './team-model';
import { DecisionCard } from './decision-card';
import type { InboxItem } from '../../lib/teams-api';
import { SideTeam } from './side-team';
import { LanePanel } from './lane-panel';
import { TeamWizard } from './wizard';
import { TeamMenu } from './team-overlays';
import { AddProjectForm } from './add-project';
import { SearchPanel } from './panels';
import dynamic from 'next/dynamic';
import { ProjectFileTree } from './file-tree';
import { CalmSettings, type SettingsSection } from './settings';
import type { TaskChanges } from './changes';
import { ChangesView, CommentBox, FILE_LETTER, FileCounts, FileRow, type ReviewComment } from './changes-view';
import { CodeWorkspace } from './code-workspace';
import { CHAT_MODES, ChatsHome, type ChatMode } from './chats-home';
import { ADD_MODELS, ModelPicker, modelProblemForPick, noModelsText, pickIn, startArgs, subscriptionsOf, type RunPick } from './run-model';
import { PaScreen, usePaChat, usePaOverview } from './pa';
import { teamScriptAttention, useAttention, type Attention } from './attention';
import { RecordsPanel } from './records';
import { PreviewPanel } from './preview-panel';
import { CodeAgentEdits, CodeBottomPane } from './code-agent';
import type { TeamsClient } from './teams-client';
import { request } from '../../lib/runner';
import { counted } from './words';
import { UsagePanel } from './usage-panel';
import { PiContextPanel } from './pi-context-panel';
import { PiHistory } from './pi-history';
import { SessionNavigator } from './session-navigator';
import { WorkspaceSwitcher, useWorkspacePreference, type WorkspaceKind } from './workspace-switcher';
import { StudentDesk } from './student-desk';
import { ResearchDesk } from './research-desk';
import { type Conversation, type PermissionMode } from './conversation';
const InteractiveTerminal = dynamic(() => import('./interactive-terminal').then((module) => module.InteractiveTerminal), { ssr: false, loading: () => <p className="c-meta">Opening terminal…</p> });

export { Kbd, StateSymbol, TillerMark };

export type Theme = 'light' | 'dark';
type Grouping = 'status' | 'project' | 'lane';
type View = 'chat' | 'changes' | 'code';
type Overlay = null | 'palette' | 'newtask' | 'settings' | 'newteam' | 'teamsettings' | 'addproject' | 'projects' | 'needs';


// The prototype's nine panels, in its order; a separator comes before Context. Integrations lives in Settings.
export const PANELS = [
  { key: 'files', label: 'Files', icon: Folder },
  { key: 'search', label: 'Search', icon: Search },
  { key: 'changes', label: 'Changes', icon: GitBranch },
  { key: 'comments', label: 'Comments', icon: MessageSquareText },
  { key: 'history', label: 'History', icon: History },
  { key: 'term', label: 'Terminal', icon: SquareTerminal },
  { key: 'context', label: 'Context', icon: Gauge },
  { key: 'usage', label: 'Usage', icon: ChartColumn },
  { key: 'preview', label: 'Preview', icon: Globe },
  // Records (spec section 5, row 5): the ledger, decisions, handovers and standing rules. The prototype predates it.
  { key: 'records', label: 'Records', icon: NotebookText },
] as const;
// PA is not on the rail: it opens in the side panel from its title-bar button and the command menu (Elroy, 7 Dec).
type PanelKey = (typeof PANELS)[number]['key'] | 'pa';

/** Settings sections. Connectors, MCP servers, GitHub watches and Harness are 0.1.0 surfaces given a home here. */

const STATE_WORD: Record<TaskState, string> = {
  idle: 'ready', needs: 'waiting on you', running: 'running', review: 'ready to review', done: 'done', queued: 'queued',
  backlog: 'backlog', blocked: 'blocked', paused: 'paused', stopped: 'stopped',
};
/** Why a task shows no conversation yet, said plainly (never a blank pane). */
function emptyReason(task: CalmTask): { title: string; reason: string } {
  const why: Partial<Record<TaskState, [string, string]>> = {
    backlog: ['Not started yet', 'This task is in the backlog.'],
    queued: ['Waiting to start', 'This task is queued and starts when a lane is free.'],
    paused: ['Paused', 'This task is paused.'],
    stopped: ['Stopped', 'This task was stopped before it finished.'],
  };
  const [title, reason] = why[task.state] ?? ['No conversation yet', 'Nothing has been said in this task yet.'];
  return { title, reason: task.note ? `${reason} ${task.note}` : reason };
}

const STATUS_GROUPS: { state: TaskState; label: string }[] = [
  { state: 'needs', label: 'Needs you' }, { state: 'running', label: 'Running' }, { state: 'review', label: 'Ready to review' },
  { state: 'blocked', label: 'Blocked' }, { state: 'queued', label: 'Queued' }, { state: 'paused', label: 'Paused' }, { state: 'stopped', label: 'Stopped' },
  { state: 'backlog', label: 'Backlog' }, { state: 'idle', label: 'Ready' }, { state: 'done', label: 'Done' },
];

/** A task header chip (DESIGN.md "Chips"): paper surface, 7px radius, meta type. */
const CHIP = { variant: 'default', radius: 'sm', className: classes.chip } as const;

function groupTasks(tasks: CalmTask[], by: Grouping, projectName: (id: string) => string | null = () => null): { key: string; label: string; tasks: CalmTask[] }[] {
  if (by === 'status') {
    return STATUS_GROUPS.map((g) => ({ key: g.state, label: g.label, tasks: tasks.filter((t) => t.state === g.state) })).filter((g) => g.tasks.length);
  }
  const key = (t: CalmTask) => (by === 'project' ? t.project : t.lane ?? 'Solo chats');
  // A project group is headed by the project's name, never its engine id; chats outside any folder are "No folder".
  // Chats outside any lane are "Solo chats". Project and lane names keep their own case (sweep T16).
  const label = (k: string) => (by !== 'project' ? k : k === '' ? 'No folder' : projectName(k) ?? 'Unknown project');
  const order: string[] = [];
  for (const t of tasks) if (!order.includes(key(t))) order.push(key(t));
  return order.map((k) => ({ key: k, label: label(k), tasks: tasks.filter((t) => key(t) === k) }));
}

/** A note without the word its status group already says ("Solo · Blocked" under Blocked reads "Solo"; sweep H3). */
function withoutWord(note: string, group: string): string {
  return note.split(' · ').filter((part) => part.trim().toLowerCase() !== group.toLowerCase()).join(' · ');
}

/** The Ctrl K groups, in the prototype palette's order (prototype.html palette()). */
const PALETTE_GROUPS = ['Tasks', 'Files', 'Commands', 'Team', 'Settings', 'Panels'] as const;
type PaletteRow = { id: string; group: (typeof PALETTE_GROUPS)[number]; label: string; hint?: string; keys?: string; run: () => void };
/** The palette lists the first file matches only; the Code view's quick open (Ctrl P) is the full file search. */
const PALETTE_FILES = 8;

function Dialog({ label, onClose, children, wide, bare, nt }: { label: string; onClose: () => void; children: ReactNode; wide?: boolean; bare?: boolean; nt?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // A field first, then the selected tab, and only then any button: Close is never the first stop.
    const root = ref.current;
    const first = root?.querySelector<HTMLElement>('input, textarea')
      ?? root?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
      ?? root?.querySelector<HTMLElement>('button');
    first?.focus();
  }, []);
  return (
    <div className="c-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} className={`c-sheet${wide ? ' c-sheet-wide' : ''}${bare ? ' c-sheet-bare' : ''}${nt ? ' c-sheet-nt' : ''}`} role="dialog" aria-modal="true" aria-label={label}>
        {/* A bare sheet (the Ctrl K palette) has no title row: its field is the top edge, and Esc or a click outside closes it. */}
        {!bare && <div className="c-sheet-head">
          <h2 className="c-title">{label}</h2>
          <button type="button" className="c-ib" aria-label="Close" onClick={onClose}><X size={15} /></button>
        </div>}
        {children}
      </div>
    </div>
  );
}


/** Send, queue and stop are passed only once the engine has routes for them (engine request 9); until then they stay off. */
type Done = void | Promise<void>;
export type ChatRoutes = {
  onSend?: (taskId: string, text: string) => Done; onQueue?: (taskId: string, text: string) => Done; onStop?: (taskId: string) => Done; onStopSending?: (taskId: string) => Done;
  /** A chat's running turn as the engine reports it, or null where the task is no chat (a team lane). */
  live?: (taskId: string) => Promise<LiveReply | null>;
  /** Retries a stalled reply: stops it, then sends the last message again on the chat's own model. */
  onRetry?: (taskId: string, shownIdentity?: string | null) => Done;
  onRetryWithModel?: (taskId: string, shownIdentity: string, model: Model) => Promise<void>;
  onContinueUnknown?: (taskId: string, recovery: { chatId: string; dispatchId: string; imported?: boolean }) => Done;
  /** review_task: accept or return a task ready for review, with the checkpoint entry the review was shown for. */
  onReview?: (taskId: string, accepted: boolean, entryId: string | null) => Done;
  /** Answers a card (edit prompt or inbox item). Without it, answers stay on this screen only. */
  onAnswer?: (taskId: string, cardId: string, answer: string) => Done;
  /** One team command; null team for create. The owner sends them in order, each against the latest revision. */
  /** Resolves to the team the engine acted on, so a new team can be shown. */
  onTeamCommand?: (teamId: string | null, command: Command) => void | Promise<string | void>;
  /** Answers a pending edit from the board card, with the chat card's answers. */
  onAnswerEdit?: (editId: string, answer: EditAnswerLabel) => Done;
  /** Starts a solo chat in the open project: a project run outside any team. Resolves to its run id
   * when the engine names one, so the home can open the chat once it is listed. */
  onStartTask?: (title: string, model: string, mode?: ChatMode, modelId?: string) => void | Promise<unknown>;
  /** Starts a chat with no folder (a managed Pi chat). Resolves to its task id so the home can open it once listed. */
  onStartChat?: (title: string, model: string, mode?: ChatMode, modelId?: string) => void | Promise<unknown>;
  /** The engine starts a chat in the mode asked (and echoes it), so the home offers the mode picker. */
  chatModes?: boolean;
  /** Changes an open chat's own mode (a solo or folderless chat); resolves once the engine applied it. */
  onChatMode?: (taskId: string, mode: ChatMode) => Done;
  /** The model an open chat of its own runs on, as the engine reports it; null where the task is no chat of its own. */
  chatPick?: (taskId: string) => RunPick | null;
  /** Moves an open chat of its own to another model from its next turn. */
  onChatModel?: (taskId: string, pick: RunPick) => Done;
  /** Names an open chat of its own. */
  onRenameChat?: (taskId: string, title: string) => Done;
};

/** The team screens' data: snapshot teams and templates, the models a lane may use, and pending edit prompts. */
export type TeamData = { teams: Team[]; templates: Template[]; models: Model[]; pendingEdits?: EditPrompt[];
  /** Why Pi's model list is empty (its read failed or it listed none); null when it was read. */
  modelsProblem?: string | null;
  /** Pi's display name per "provider/id" (live-teams.ts); an id with none shows as itself. */
  modelNames?: Record<string, string> };

const quiet = (d: void | Promise<unknown>) => { void Promise.resolve(d).catch(() => {}); };

const NO_CONVERSATIONS: Record<string, Conversation> = {};
const NO_CHANGES: Record<string, TaskChanges> = {};
const NO_ROUTES: ChatRoutes = {};
const NO_CLIENT = { snapshot: () => Promise.reject(new Error('No engine to read.')) } as unknown as TeamsClient;
const NO_PROJECTS: { id: string; name: string }[] = [];

/** The projects the chip switches between, and what to do when one is picked or added. */
export type ProjectChoice = { list: { id: string; name: string }[]; current: string | null; pick: (id: string) => void; added: (id: string) => void };

type CalmFrameProps = {
  /** The screen Tiller opens on: the chats home (spec row 1), or the first task for screens that start inside one. */
  opensOn?: 'home' | 'task';
  /** False while the initial workspace is being read; existing tasks are not new notifications. */
  notificationsReady?: boolean;
  workspace: CalmWorkspace; conversations?: Record<string, Conversation>; changes?: Record<string, TaskChanges>; routes?: ChatRoutes;
  /** A line for the status bar, such as the engine's last error. */
  notice?: string | null;
  /** What the main pane says when there is no task to show, e.g. the engine could not be read, with an optional retry. */
  empty?: { title: string; detail?: string; onRetry?: () => void; addProject?: boolean } | null;
  /** The registered projects and the open one, for the project chip, Add project and the command menu. */
  projects?: ProjectChoice;
  team?: TeamData | null;
  /** The bundled Pi version the engine reports (GET /api/settings/pi); omitted from the footer when unknown. */
  piVersion?: string | null;
  /** The engine client, for screens that read across projects (PA). Without it PA is not offered. */
  client?: TeamsClient;
};

export function CalmFrame(props: CalmFrameProps) {
  return useChatDrafts() ? <FrameContent {...props} /> : <ChatDraftProvider><FrameContent {...props} /></ChatDraftProvider>;
}

function FrameContent({ workspace, conversations = NO_CONVERSATIONS, changes = NO_CHANGES, routes = NO_ROUTES, notice = null, empty = null, team = null, projects, piVersion = null, opensOn = 'home', notificationsReady = true, client }: CalmFrameProps) {
  const { drafts: chatDrafts, setDrafts: setChatDrafts, sends: chatSends, beginSend, notice: draftNotice, blocked: draftsBlocked, retryLoading: retryDrafts, uncertain: uncertainDrafts, confirmUncertain } = useChatDrafts()!;
  // Conversations are held per task; a new read from the engine replaces them, and answers overlay them meanwhile.
  const [chats, setChats] = useState(conversations);
  useEffect(() => { setChats(conversations); }, [conversations]);
  // A permission asked of the engine per task, shown as pending until the engine's snapshot reports it.
  const [modeAsked, setModeAsked] = useState<Record<string, PermissionMode>>({});
  const [modelStatus, setModelStatus] = useState<Record<string, string>>({});
  const [modelChanging, setModelChanging] = useState<Record<string, boolean>>({});
  const modelSaves = useRef(new Set<string>());
  useEffect(() => {
    setModeAsked((current) => {
      const confirmed = Object.keys(current).filter((id) => chats[id]?.policy?.mode === current[id]);
      if (!confirmed.length) return current;
      const next = { ...current };
      for (const id of confirmed) delete next[id];
      return next;
    });
  }, [chats]);
  const updateChat = (id: string, f: (c: Conversation) => Conversation) => setChats((all) => (all[id] ? { ...all, [id]: f(all[id]) } : all));
  // The desktop tour marks its labelled fixture content as demo data; read after mount so the static page hydrates as built.
  const [demo, setDemo] = useState(false);
  useEffect(() => { setDemo((window as { tillerDemo?: boolean }).tillerDemo === true); }, []);
  const { setColorScheme } = useMantineColorScheme();
  const theme: Theme = useComputedColorScheme('light', { getInitialValueInEffect: false });
  const [grouping, setGrouping] = useState<Grouping>('status');
  const [currentId, setCurrentId] = useState(workspace.tasks[0]?.id ?? '');
  const [view, setView] = useState<View>('chat');
  const [codeVisited, setCodeVisited] = useState(false);
  const [lastCodeProject, setLastCodeProject] = useState<string | null>(null);
  const [panel, setPanel] = useState<PanelKey>('changes');
  // The panel PA replaced: closing PA brings it back, so a closed PA does not reappear in another view's side panel
  // (tour 134-136: closed on the board, back on the next task).
  const beforePa = useRef<Exclude<PanelKey, 'pa'>>('changes');
  const leavePa = () => setPanel((p) => (p === 'pa' ? beforePa.current : p));
  // Opening another task closes PA (sweep T1): PA opened once stayed beside every task after it. The task's side panel
  // shows its own panel again.
  const shownTask = useRef(currentId);
  useEffect(() => {
    if (shownTask.current === currentId) return;
    shownTask.current = currentId;
    setPanel((p) => (p === 'pa' ? beforePa.current : p));
  }, [currentId]);
  // On the board the lanes get the width: the side panel opens only for a picked lane or a panel picked from the strip.
  const [boardPanel, setBoardPanel] = useState(false);
  // The side panel on a task: open by default; a second click on its rail button closes it (prototype panel(p)). When the
  // window narrows below 1000px it folds to the rail so the task keeps the room; a panel opened again there stays open.
  const [taskPanel, setTaskPanel] = useState(true);
  // Below 1000px open panels are drawers. Keep PA open so switching layouts does not interrupt its conversation.
  const [narrow, setNarrow] = useState(false);
  // The task list as a drawer below 1000px (sweep N1); it closes when the window widens or a task is picked.
  const [tasksDrawer, setTasksDrawer] = useState(false);
  useEffect(() => { if (!narrow) setTasksDrawer(false); }, [narrow]);
  const wasNarrow = useRef(false);
  useEffect(() => {
    const fold = () => {
      const now = window.innerWidth < 1000;
      if (now && !wasNarrow.current && panel !== 'pa') {
        setTaskPanel(false);
        setBoardPanel(false);
      }
      wasNarrow.current = now;
      setNarrow(now);
    };
    fold();
    window.addEventListener('resize', fold);
    return () => window.removeEventListener('resize', fold);
  }, [panel]);
  const [editorRequest, setEditorRequest] = useState<{ path: string; line: number | null; nonce: number } | null>(null);
  const [openEditorFiles, setOpenEditorFiles] = useState<Record<string, string[]>>({});
  const [messageRequest, setMessageRequest] = useState<{ laneId: string; nonce: number } | null>(null);
  const projectId = projects?.current ?? null;
  const hasProject = workspace.project !== '';
  // The engine names a project by id; the chip shows the registered name.
  const projectName = projects?.list.find((p) => p.id === workspace.project)?.name ?? workspace.project;
  const [overlay, setOverlay] = useState<Overlay>(null);
  const [worktreeAvailable, setWorktreeAvailable] = useState<boolean | null | undefined>(undefined);
  const [worktreeNested, setWorktreeNested] = useState(false);
  const [worktreeCheckedProject, setWorktreeCheckedProject] = useState<string | null>(null);
  const [worktreeRefresh, setWorktreeRefresh] = useState(0);
  const currentProjectRef = useRef(projects?.current);
  currentProjectRef.current = projects?.current;
  const sideLanePending = useRef(false);
  const [sideLaneAdding, setSideLaneAdding] = useState(false);
  const [sideLaneError, setSideLaneError] = useState<string | null>(null);
  const frameAlive = useRef(true);
  useEffect(() => { frameAlive.current = true; return () => { frameAlive.current = false; }; }, []);
  useEffect(() => {
    if (!projects?.current || !client?.worktreeCapability) {
      setWorktreeAvailable(undefined); setWorktreeNested(false); setWorktreeCheckedProject(null); return;
    }
    const checkedProject = projects.current;
    let active = true;
    setWorktreeAvailable(null); setWorktreeNested(false); setWorktreeCheckedProject(null);
    void client.worktreeCapability(checkedProject).then(
      (result) => { if (active) { setWorktreeAvailable(result.available === true); setWorktreeNested(result.available === true && result.nested === true); setWorktreeCheckedProject(checkedProject); } },
      () => { if (active) { setWorktreeAvailable(false); setWorktreeCheckedProject(checkedProject); } },
    );
    return () => { active = false; };
  }, [overlay, projects?.current, client, worktreeRefresh]);
  const chip = useRef<HTMLButtonElement>(null);
  const overlayRef = useRef<Overlay>(null);
  overlayRef.current = overlay;
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('Models');
  const [query, setQuery] = useState('');
  const [pickedPath, setPickedPath] = useState<string | null>(null);
  // Tiller opens on the chats home (spec row 1); a task, the board or the sessions replace it in the main pane.
  const [mainMode, setMainMode] = useState<'home' | 'task' | 'board' | 'sessions'>(opensOn);
  // PA lives in the side panel beside whatever is open (Elroy, 7 Dec: "PA should open on the sidebar instead of like a
  // chat on its own"); it reads the engine only while it is shown.
  const paOpen = panel === 'pa' && (mainMode === 'board' && team !== null ? boardPanel : taskPanel);
  const pa = usePaOverview(client ?? NO_CLIENT, projects?.list ?? NO_PROJECTS, paOpen && !!client);
  const paChat = usePaChat(client, paOpen);
  const homeComposer = useRef<HTMLTextAreaElement>(null);
  const [homeFocus, setHomeFocus] = useState(0);
  useEffect(() => { if (homeFocus && mainMode === 'home') homeComposer.current?.focus(); }, [homeFocus, mainMode]);
  const [chatMode, setChatMode] = useState<ChatMode>('allow_all');
  const [chatWhere, setChatWhere] = useState<'folder' | 'none'>('folder');
  // A chat started from the home opens as soon as the engine lists it.
  const [openWhenListed, setOpenWhenListed] = useState<string | null>(null);
  const sideViewport = useRef<HTMLDivElement>(null);
  // Opening the board brings the team block (TEAM · name, Close board) back into view: a task clicked lower down leaves the list scrolled past it.
  useEffect(() => { if (mainMode === 'board' && sideViewport.current) sideViewport.current.scrollTop = 0; }, [mainMode]);
  const [sessionVisited, setSessionVisited] = useState(false);
  // Bumped when the header's Sessions button opens the workspace, so it shows the directory (sweep K3).
  const [sessionsHome, setSessionsHome] = useState(0);
  const [sessionOpen, setSessionOpen] = useState<{ id: string; project: string; title: string; nonce: number } | null>(null);
  const [reviewComments, setReviewComments] = useState<Record<string, ReviewComment[]>>({});
  const [commentStoreReady, setCommentStoreReady] = useState(false);
  const [sendingComments, setSendingComments] = useState(false);
  const commentsInFlight = useRef(false);
  const commentSerial = useRef(0);
  const [selectionSending, setSelectionSending] = useState(false);
  const selectionInFlight = useRef(false);
  const [desk, chooseDesk] = useWorkspacePreference();
  const [visitedDesks, setVisitedDesks] = useState<{ project: string; kind: WorkspaceKind }[]>([]);
  useEffect(() => {
    if (!projectId || desk === 'developer') return;
    setVisitedDesks((items) => items.some((item) => item.project === projectId && item.kind === desk) ? items : [...items, { project: projectId, kind: desk }]);
  }, [projectId, desk]);
  const [teamId, setTeamId] = useState<string | null>(null);
  const [laneId, setLaneId] = useState<string | null>(null);
  const [localNotice, setLocalNotice] = useState<string | null>(null);

  useEffect(() => {
    try {
      const raw = localStorage.getItem('tiller.review-comment-drafts.v1');
      if (raw) {
        const stored: unknown = JSON.parse(raw);
        if (!stored || typeof stored !== 'object' || Array.isArray(stored)) throw new Error('Invalid saved review drafts');
        const result: Record<string, ReviewComment[]> = {};
        for (const [task, rows] of Object.entries(stored)) {
          if (!Array.isArray(rows) || !rows.every((row) => row && typeof row.id === 'string' && typeof row.path === 'string' && typeof row.text === 'string' && typeof row.lineText === 'string' && (row.oldLine === null || Number.isInteger(row.oldLine)) && (row.newLine === null || Number.isInteger(row.newLine)))) throw new Error('Invalid saved review drafts');
          result[task] = rows.map((row) => ({ ...row, sent: false }));
        }
        setReviewComments(result);
      }
      setCommentStoreReady(true);
    } catch { setLocalNotice('Could not read saved review drafts. They have not been overwritten.'); }
  }, []);
  useEffect(() => {
    if (!commentStoreReady) return;
    try {
      const drafts = Object.fromEntries(Object.entries(reviewComments).map(([task, comments]) => [task, comments.filter((comment) => !comment.sent)]).filter(([, comments]) => comments.length));
      localStorage.setItem('tiller.review-comment-drafts.v1', JSON.stringify(drafts));
    } catch { setLocalNotice('Could not update saved review drafts. Keep this window open; previously sent comments may reappear after restart.'); }
  }, [reviewComments, commentStoreReady]);

  const [taskText, setTaskText] = useState('');
  const [taskBusy, setTaskBusy] = useState(false);
  const [taskError, setTaskError] = useState<string | null>(null);
  // The model comes from Pi's list (run-model.tsx); taskPick is the user's choice, pick the one in force.
  const [taskPick, setTaskPickState] = useState<RunPick | null>(null);
  // The model chosen last is kept for the next start, also after a restart; pickIn falls back when Pi no longer lists it.
  useEffect(() => { const saved = readPick(); if (saved) setTaskPickState(saved); }, []);
  const setTaskPick = useCallback((next: RunPick) => {
    setTaskPickState(next);
    try { localStorage.setItem(PICK_KEY, JSON.stringify(next)); } catch { /* Kept for this window only. */ }
  }, []);
  const piModels = team?.models ?? [];
  const pick = pickIn(piModels, taskPick);
  const noModels = noModelsText(team?.modelsProblem);
  const [taskWhere, setTaskWhere] = useState<'solo' | 'team'>('solo');
  const shownTeam = team ? team.teams.find((t) => t.id === teamId) ?? team.teams[0] ?? null : null;
  const shownTeamRef = useRef(shownTeam?.id);
  shownTeamRef.current = shownTeam?.id;
  useEffect(() => { setSideLaneError(null); }, [projects?.current, shownTeam?.id]);
  // Without a team route (sample data) nothing is sent, and the status bar says so instead of pretending.
  // The promise goes back to the caller (the channel keeps its draft on a rejection); it is marked handled here so a
  // caller that does not wait for it never leaves an unhandled rejection.
  const sendTeam = (id: string | null) => (command: Command): Promise<string | void> | void => {
    if (!routes.onTeamCommand) { setLocalNotice('Sample data: nothing was sent.'); return; }
    setLocalNotice(null);
    const sent = Promise.resolve(routes.onTeamCommand(id, command));
    sent.catch(() => {});
    return sent;
  };
  // The draft is kept until a start succeeds or it is discarded: closing the sheet or a rejection never loses it.
  const openNewTask = () => { setTaskError(null); setTaskWhere(shownTeam ? 'team' : 'solo'); setOverlay('newtask'); };
  const startTask = async () => {
    const title = taskText.trim();
    const send = taskWhere === 'team' && shownTeam
      ? (routes.onTeamCommand ? () => routes.onTeamCommand!(shownTeam.id, { kind: 'add_task', title, sourceRef: null }) : null)
      : (routes.onStartTask ? () => { if (!pick) throw new Error(noModels); return routes.onStartTask!(title, ...startArgs(pick, routes.chatModes ? chatMode : undefined)); } : null);
    if (!send) { setLocalNotice('Sample data: nothing was sent.'); setOverlay(null); return; }
    setTaskBusy(true); setTaskError(null); setLocalNotice(null);
    try {
      await send();
      setTaskText(''); setTaskWhere('solo'); setOverlay(null);
    } catch (err) {
      setTaskError(err instanceof Error ? err.message : String(err));
    } finally { setTaskBusy(false); }
  };
  // Run on two models: the prompt once per subscription in the selected folder. A rejection says
  // which model failed and keeps the draft; the first start is not undone.
  const startTwo = async () => {
    const title = taskText.trim();
    const start = routes.onStartTask;
    if (!title || !start) return;
    const [first, second] = subscriptionsOf(piModels);
    if (!second) return;
    setTaskBusy(true); setTaskError(null); setLocalNotice(null);
    const run = (provider: string) => start(title, ...startArgs({ provider, id: null }, routes.chatModes ? chatMode : undefined));
    const said = (err: unknown) => (err instanceof Error ? err.message : String(err));
    try {
      try { await run(first); } catch (err) { setTaskError(`${first}: ${said(err)}`); return; }
      try { await run(second); } catch (err) { setTaskError(`Started on ${first}. ${second}: ${said(err)}`); return; }
      setTaskText('');
    } finally { setTaskBusy(false); }
  };
  const openNewChat = () => { chooseDesk('developer'); setMainMode('home'); setView('chat'); setLaneId(null); setHomeFocus((n) => n + 1); };
  const startChat = async () => {
    const title = taskText.trim();
    if (!title) return;
    const start = !hasProject || chatWhere === 'none' ? routes.onStartChat : routes.onStartTask;
    if (!start) { setLocalNotice('Sample data: nothing was sent.'); return; }
    setTaskBusy(true); setTaskError(null); setLocalNotice(null);
    try {
      if (!pick) { setTaskError(noModels); return; }
      const id = await start(title, ...startArgs(pick, routes.chatModes ? chatMode : undefined));
      setTaskText('');
      if (typeof id === 'string') setOpenWhenListed(id);
    } catch (err) {
      setTaskError(err instanceof Error ? err.message : String(err));
    } finally { setTaskBusy(false); }
  };
  const openTask = (id: string) => { chooseDesk('developer'); setCurrentId(id); setView('chat'); setMainMode('task'); setLaneId(null); };

  const chooseTheme = useCallback((next: Theme) => setColorScheme(next), [setColorScheme]);

  // On the home no task is open: the main pane is the composer and the recent chats.
  // Task titles by every id the engine may name a task by (the task id and its chat id), for the Records ledger.
  const recordTitles = useMemo(() => Object.fromEntries(workspace.tasks.flatMap((t) => {
    const chat = chats[t.id]?.historyChatId;
    return chat ? [[t.id, t.title], [chat, t.title]] : [[t.id, t.title]];
  })), [workspace.tasks, chats]);
  const current = mainMode === 'home' ? undefined : workspace.tasks.find((t) => t.id === currentId) ?? workspace.tasks[0];
  const taskTeam = current?.team ? team?.teams.find((item) => item.id === current.team) : undefined;
  const teamTask = taskTeam?.tasks.find((item) => item.id === current?.id);
  const taskRetry = taskTeam && teamTask ? retryTaskCommand(taskTeam, teamTask) : null;
  const sendBlocked = teamTask?.state === 'stopped' || (teamTask?.state === 'blocked' && (teamTask.editApproval || taskRetry))
    ? taskRetry ? 'Retry this task before sending a message.' : 'This task is stopped. Your draft stays here.'
    : teamTask?.state === 'queued' && (teamTask.checkpoint || teamTask.interruptedClaim)
      ? 'This task is waiting for its lane. Your draft stays here.' : undefined;
  useEffect(() => {
    if (openWhenListed && workspace.tasks.some((t) => t.id === openWhenListed)) { openTask(openWhenListed); setOpenWhenListed(null); }
  }, [openWhenListed, workspace.tasks]);
  // The needs-you toast (prototype toast(title, note, id)): a task that starts waiting on you while another is open.
  // Only a change counts: tasks already waiting when the window opened are in the bell and the sidebar, not toasted.
  const [toasts, setToasts] = useState<{ id: string; title: string; note: string }[]>([]);
  const waitingBefore = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!notificationsReady) { waitingBefore.current = null; return; }
    const now = new Set(workspace.tasks.filter((t) => t.state === 'needs').map((t) => t.id));
    const before = waitingBefore.current;
    waitingBefore.current = now;
    if (!before) return;
    const fresh = workspace.tasks.filter((t) => t.state === 'needs' && !before.has(t.id) && t.id !== current?.id);
    setToasts((list) => {
      const retained = list.filter((x) => now.has(x.id) && !fresh.some((f) => f.id === x.id));
      if (!fresh.length && retained.length === list.length) return list;
      return [...retained, ...fresh.map((t) => ({ id: t.id, title: t.title, note: t.note }))].slice(-3);
    });
  }, [workspace.tasks, current?.id, notificationsReady]);
  const dropToast = (id: string) => setToasts((list) => list.filter((x) => x.id !== id));
  // PA's team recommendations and requests to run a connector tool (rows 4 and 6), read from the engine: cards like the
  // teams' questions, each answered on its own engine route.
  const attention = useAttention(client, !!client, {
    project: (id) => projects?.list.find((p) => p.id === id)?.name ?? null,
    owner: (id) => {
      for (const currentTeam of team?.teams ?? []) {
        if (currentTeam.manager?.id === id) return `${currentTeam.name} · Manager`;
        const lane = currentTeam.lanes.find((item) => item.id === id || item.session?.id === id);
        if (lane) return `${currentTeam.name} · ${lane.name}`;
      }
      return workspace.tasks.find((t) => t.id === id || t.chatId === id)?.title ?? null;
    },
  });
  // What the bell lists: every team decision the board shows (including ones with no task), then any task that needs
  // you which no decision already covers (sample data, a solo run).
  const decisions: Decision[] = useMemo(() => (team?.teams ?? []).flatMap((t) => teamDecisions(t, team?.pendingEdits ?? [])), [team]);
  const waitingTasks = workspace.tasks.filter((t) => t.state === 'needs' && !decisions.some((d) => d.taskId === t.id));
  const needs = decisions.length + waitingTasks.length + attention.length;
  // Questions with choices, from every team (spec section 4): each pops up once as a card and stays in Needs you.
  // The plan has its own card in the channel; edits have theirs on the board and in the task.
  const questions = useMemo(() => (team?.teams ?? []).flatMap((t) => t.inbox
    .filter((i) => i.status === 'pending' && i.kind !== 'plan' && i.choices.length > 0)
    .map((item) => ({ item, teamId: t.id, teamName: t.name, who: inboxWho(t, item) }))), [team]);
  const answerQuestion = (teamId: string, item: InboxItem, choiceId: string) =>
    sendTeam(teamId)({ kind: 'answer', itemId: item.id, choiceId });
  const cards: (Attention & { open?: () => void })[] = [
    ...questions.map((q) => ({ key: q.item.id, item: q.item, who: q.who, teamName: q.teamName,
      answer: (choiceId: string) => Promise.resolve(answerQuestion(q.teamId, q.item, choiceId)),
      open: () => openDecision({ key: `inbox:${q.item.id}`, teamId: q.teamId, title: q.item.title, taskId: q.item.taskId, kind: 'inbox' }) })),
    ...((routes.onAnswerEdit && team) ? (team.pendingEdits ?? []).filter((edit) => edit.tool === 'script_run').flatMap((edit) => {
      const owner = team.teams.find((item) => item.id === edit.teamId);
      if (!owner) return [];
      return [teamScriptAttention(edit, owner, async (id, approved) => { await routes.onAnswerEdit!(id, approved ? 'Allowed' : 'Rejected'); })];
    }) : []),
    ...attention,
  ];
  const [later, setLater] = useState<Set<string>>(() => new Set());
  const popups = cards.filter((q) => !later.has(q.key));
  // The badge (spec section 4): the count of what needs you rides in the window title, which the title bar and the
  // taskbar show while Tiller is in the background.
  useEffect(() => { document.title = needs > 0 ? `(${needs}) Tiller` : 'Tiller'; }, [needs]);
  // A desktop notification for each question that arrives while Tiller is open, when the system lets Tiller notify.
  const asked = useRef<Set<string> | null>(null);
  useEffect(() => {
    const ids = new Set(questions.map((q) => q.item.id));
    const before = asked.current;
    asked.current = ids;
    if (!before || typeof Notification === 'undefined') return;
    for (const q of questions) {
      if (before.has(q.item.id)) continue;
      const show = () => { try { new Notification(`${q.who} asks: ${q.item.title}`, { body: q.item.recommendation ? `Recommends: ${q.item.recommendation}` : q.teamName, tag: q.item.id }); } catch { /* the bell and the card still show it */ } };
      if (Notification.permission === 'granted') show();
      else if (Notification.permission === 'default') void Notification.requestPermission().then((p) => { if (p === 'granted') show(); }, () => {});
    }
  }, [questions]);
  const openDecision = (d: Decision) => {
    setOverlay(null);
    if (d.kind !== 'review_recovery' && d.taskId && workspace.tasks.some((t) => t.id === d.taskId)) openTask(d.taskId);
    else { setTeamId(d.teamId); setLaneId(null); setMainMode('board'); }
  };
  const running = workspace.tasks.filter((t) => t.state === 'running').length;
  // What each lane's and manager's session is doing on the board, by "project:session" (sweep B13: a stopped lane's
  // session read "idle", Pi's own word for a session with no turn running).
  const sessionStates = useMemo(() => Object.fromEntries((team?.teams ?? []).flatMap((t) => [
    ...t.lanes.flatMap((l) => l.session ? [[`${l.session.projectId ?? t.projectId}:${l.session.id}`, STATE_LABEL[laneDisplayState(l, t)]]] : []),
    ...(t.manager ? [[`${t.manager.projectId ?? t.projectId}:${t.manager.id}`, MANAGER_LABEL[teamManagerState(t)]]] : []),
  ])), [team]);
  const groups = useMemo(() => groupTasks(workspace.tasks, grouping, (id) => projects?.list.find((p) => p.id === id)?.name ?? null), [workspace.tasks, grouping, projects]);
  // A card's answer (edit, command, plan), from the chat or from Code's agent edit bar: with an engine route the card shows
  // the answer only once the engine accepted it.
  const answerEntry = (id: string, answer: string) => {
    if (!current) return;
    const task = current.id;
    const mark = () => updateChat(task, (c) => ({ ...c, entries: c.entries.map((e) => (e.id === id && 'answer' in e ? { ...e, answer } : e)) }));
    if (routes.onAnswer) void Promise.resolve(routes.onAnswer(task, id, answer)).then(mark, () => {});
    else mark();
  };
  const sendSelection = (action: string, path: string, text: string, fromLine: number, toLine: number) => {
    if (!current || !routes.onSend || selectionInFlight.current) return;
    const task = current.id;
    const lines = fromLine === toLine ? `line ${fromLine}` : `lines ${fromLine}–${toLine}`;
    const prompt = `${action === 'Add to task' ? 'Context' : action} · ${path}, ${lines} (editor selection):\n\n${text}`;
    const preserve = () => setChatDrafts((drafts) => ({ ...drafts, [task]: [drafts[task], prompt].filter(Boolean).join('\n\n') }));
    setMainMode('task'); setView('chat');
    if (action === 'Add to task') { preserve(); return; }
    selectionInFlight.current = true; setSelectionSending(true); setLocalNotice('Sending selection to the task…');
    void Promise.resolve().then(() => routes.onSend!(task, prompt)).then(() => setLocalNotice(null)).catch((problem: unknown) => {
      preserve(); setLocalNotice(`Selection was not sent: ${problem instanceof Error ? problem.message : String(problem)}. It was added to the task draft.`);
    }).finally(() => { selectionInFlight.current = false; setSelectionSending(false); });
  };
  const currentComments = current ? reviewComments[current.id] ?? [] : [];
  const sendReviewComments = () => {
    if (!current || !routes.onSend || commentsInFlight.current) return;
    const task = current.id;
    const drafts = (reviewComments[task] ?? []).filter((comment) => !comment.sent);
    if (!drafts.length) return;
    const ids = new Set(drafts.map((comment) => comment.id));
    const message = `Please address these review comments:\n\n${drafts.map((comment, index) => `${index + 1}. ${comment.path} · ${comment.newLine != null ? `new line ${comment.newLine}` : `old line ${comment.oldLine}`}\nCode: ${comment.lineText}\nComment: ${comment.text}`).join('\n\n')}`;
    commentsInFlight.current = true; setSendingComments(true); setLocalNotice('Sending review comments…');
    void Promise.resolve().then(() => routes.onSend!(task, message)).then(() => {
      setReviewComments((all) => ({ ...all, [task]: (all[task] ?? []).map((comment) => ids.has(comment.id) ? { ...comment, sent: true } : comment) }));
      setLocalNotice(null);
    }).catch((problem: unknown) => setLocalNotice(`Review comments were not sent: ${problem instanceof Error ? problem.message : String(problem)}. Drafts are still available.`))
      .finally(() => { commentsInFlight.current = false; setSendingComments(false); });
  };
  const taskChanges: TaskChanges = (current && changes[current.id]) || { files: [] };
  // The tab counts the files the body lists, from the same read; blank until the session is read, 0 once it is.
  // The prototype's draft count needs review comments, which do not exist yet, so it is omitted rather than shown as 0.
  const changesRead = !!current && !!changes[current.id];
  const changed = taskChanges.files.length;
  // Proposed edits: the files the conversation asks you to apply (pending edit cards), apart from the verified count, so the
  // tab and the card agree without counting an unapplied edit as a change (Manager on c1fe362).
  const proposed = current ? new Set((chats[current.id]?.entries ?? []).filter((e) => e.kind === 'ask-edit' && !e.answer).map((e) => e.kind === 'ask-edit' ? e.file.path : '')).size : 0;
  const chatNow = current ? chats[current.id] : undefined;
  // The lane's model the way the Board and sidebar name it (sweep T2); a chat's own model for a task with no lane.
  const laneModel = current ? [current.lane, current.laneModel ?? chatNow?.model].filter(Boolean).join(' · ') : '';
  // Nothing applied reads as nothing applied (sweep T8): no "+0 −0 in 0 files" sentence and no zero chip.
  const appliedNone = !!current && current.added === 0 && current.removed === 0 && (current.files ?? 0) === 0;
  // Lines changed: the engine's settled counts, else the sum of a read patch when every file in it was counted.
  const patchCounts = changesRead && taskChanges.files.length > 0 && taskChanges.files.every((f) => f.added != null && f.removed != null)
    ? { added: taskChanges.files.reduce((n, f) => n + (f.added ?? 0), 0), removed: taskChanges.files.reduce((n, f) => n + (f.removed ?? 0), 0) } : null;
  const lineCounts = current && !appliedNone && current.added != null && current.removed != null ? { added: current.added, removed: current.removed } : appliedNone ? null : patchCounts;
  const openFile = (path: string) => { setPickedPath(path); setView('changes'); };
  const openEditor = (path: string, line: number | null = null) => { chooseDesk('developer'); setEditorRequest((previous) => ({ path, line, nonce: (previous?.nonce ?? 0) + 1 })); setMainMode('task'); setView('code'); };
  useEffect(() => { setEditorRequest(null); }, [currentId, projectId]);
  // A chat's live report (the agent row and its steps in ChatView): read every 250 ms while its turn runs so the steps move
  // as they happen, and once a second while idle (Manager, 8 Dec). Shown only while the turn runs; none for a lane.
  const liveRoute = routes.live;
  const turnRunning = !!(current && chats[current.id]?.running);
  const [live, setLive] = useState<{ task: string; reply: LiveReply | null } | null>(null);
  useEffect(() => {
    if (!current || !liveRoute) return;
    let alive = true;
    const task = current.id;
    const read = () => void liveRoute(task).then((reply) => { if (alive) setLive({ task, reply }); }, () => {});
    read();
    const timer = setInterval(read, turnRunning ? 250 : 1_000);
    return () => { alive = false; clearInterval(timer); };
  }, [current?.id, turnRunning, liveRoute]); // eslint-disable-line react-hooks/exhaustive-deps
  const chatRoutes = current ? {
    live: live?.task === current.id && turnRunning ? live.reply : null,
    onRetry: routes.onRetry && (() => {
      const identity = chatNow?.replyRetryEligible ? chatNow.replyRetryIdentity : chatNow?.initialRetryIdentity;
      return quiet(identity ? routes.onRetry!(current.id, identity) : routes.onRetry!(current.id));
    }),
    // A failed post is reported by the route's owner (the notice); it must not surface as an unhandled rejection.
    onSend: routes.onSend && ((t: string) => routes.onSend!(current.id, t)),
    onQueue: routes.onQueue && ((t: string) => routes.onQueue!(current.id, t)),
    onStop: routes.onStop && (() => quiet(routes.onStop!(current.id))),
    onStopSending: routes.onStopSending && current.chatId && !current.team && !current.id.startsWith('chat:')
      ? () => quiet(routes.onStopSending!(current.id)) : undefined,
    onContinueUnknown: routes.onContinueUnknown && ((recovery: { chatId: string; dispatchId: string; imported?: boolean }) => routes.onContinueUnknown!(current.id, recovery)),
  } : {};
  const onReview = current && routes.onReview ? (accepted: boolean) => quiet(routes.onReview!(current.id, accepted, current.checkpointEntry ?? null)) : undefined;
  // "Applied edits" is the engine's own name for this measure (TEAMS-API.md, request 1); shown only when measured.
  const applied = current && !appliedNone && current.added != null && current.removed != null
    ? `Applied edits +${current.added} −${current.removed}${current.files != null ? ` in ${current.files} ${current.files === 1 ? 'file' : 'files'}` : ''}` : null;

  const openSettings = useCallback((section?: SettingsSection) => {
    if (section) setSettingsSection(section);
    setOverlay('settings');
  }, []);
  useEffect(() => {
    const add = () => openSettings('Models');
    window.addEventListener(ADD_MODELS, add);
    return () => window.removeEventListener(ADD_MODELS, add);
  }, [openSettings]);

  // If the project closes while Code is showing, go back to the conversation rather than show a tab that is gone.
  useEffect(() => { if (!projectId) setView((v) => (v === 'code' ? 'chat' : v)); }, [projectId]);
  useEffect(() => { if (view === 'code' && projectId) { setCodeVisited(true); setLastCodeProject(projectId); } }, [view, projectId]);

  useEffect(() => {
    const dropdownEscapes = new WeakSet<KeyboardEvent>();
    const captureKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && document.querySelector('[role="combobox"][aria-expanded="true"]')) dropdownEscapes.add(e);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || dropdownEscapes.has(e)) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      const teamSheet = document.querySelector('[data-team-wizard="true"]');
      if (teamSheet && mod && (k === 'k' || k === 'n' || k === ',') && (teamSheet.hasAttribute('data-team-unsaved') || teamSheet.hasAttribute('data-team-submit-pending') || document.querySelector('[data-team-discard-confirm="true"]'))) {
        e.preventDefault();
        if (!document.querySelector('[data-team-submit-pending="true"], [data-team-discard-confirm="true"]')) teamSheet.querySelector<HTMLButtonElement>('button[aria-label="Close"]')?.click();
        return;
      }
      if (mod && k === 'k') { e.preventDefault(); setQuery(''); setOverlay((o) => (o === 'palette' ? null : 'palette')); }
      else if (mod && k === 'n') { e.preventDefault(); if (hasProject || routes.onStartChat) openNewChat(); }
      else if (mod && k === ',') { e.preventDefault(); setOverlay('settings'); }
      // Code reads files from the open project, so with none open there is nothing for it to show (audit #11).
      else if (mod && e.key === '\\') { e.preventDefault(); if (projectId) setView((v) => (v === 'code' ? 'chat' : 'code')); }
      else if (mod && /^[1-9]$/.test(e.key)) {
        const t = workspace.tasks[Number(e.key) - 1];
        if (t) { e.preventDefault(); chooseDesk('developer'); setCurrentId(t.id); setView('chat'); setMainMode('task'); setLaneId(null); }
      } else if (e.key === 'Escape') {
        if (document.querySelector('[data-team-submit-pending="true"]')) return;
        const teamDiscard = document.querySelector('[data-team-discard-confirm="true"]');
        if (teamDiscard) { teamDiscard.querySelector<HTMLButtonElement>('button[aria-label="Close"]')?.click(); return; }
        const teamWizard = document.querySelector('[data-team-wizard="true"]');
        if (teamWizard) { teamWizard.querySelector<HTMLButtonElement>('button[aria-label="Close"]')?.click(); return; }
        if (overlayRef.current) setOverlay(null); else setLaneId(null);
      }
    };
    document.addEventListener('keydown', captureKey, true);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', captureKey, true); document.removeEventListener('keydown', onKey); };
  }, [workspace.tasks, hasProject, projectId, routes.onStartChat]);

  const commands = useMemo((): PaletteRow[] => [
    ...workspace.tasks.map((t): PaletteRow => ({ id: `task:${t.id}`, group: 'Tasks', label: t.title, hint: STATE_WORD[t.state].charAt(0).toUpperCase() + STATE_WORD[t.state].slice(1), run: () => { chooseDesk('developer'); setCurrentId(t.id); setView('chat'); setMainMode('task'); setLaneId(null); } })),
    ...(hasProject || routes.onStartChat ? [{ id: 'new', group: 'Commands', label: 'New chat', keys: 'Ctrl N', run: () => openNewChat() } as PaletteRow] : []),
    ...(hasProject && team ? [{ id: 'newtask', group: 'Team', label: 'Add a task to a team', run: () => openNewTask() } as PaletteRow] : []),
    ...(client ? [{ id: 'pa', group: 'Team', label: 'Open PA', hint: 'Oversight of every team', run: () => { chooseDesk('developer'); showPanel('pa'); } } as PaletteRow] : []),
    ...(team ? [
      { id: 'board', group: 'Team', label: 'Show the board', hint: 'Manager and lanes', run: () => { chooseDesk('developer'); setMainMode('board'); setLaneId(null); } },
      { id: 'newteam', group: 'Team', label: 'New team', run: () => { chooseDesk('developer'); setMainMode('board'); setOverlay('newteam'); } },
    ] as PaletteRow[] : []),
    ...(['developer', 'student', 'researcher'] as const).map((kind): PaletteRow => ({ id: `desk:${kind}`, group: 'Commands', label: `${kind[0].toUpperCase()}${kind.slice(1)} workspace`, hint: 'Workspace', run: () => chooseDesk(kind) })),
    { id: 'theme', group: 'Commands', label: theme === 'dark' ? 'Switch to Light' : 'Switch to Dark', hint: 'Theme', run: () => chooseTheme(theme === 'dark' ? 'light' : 'dark') },
    ...(projects ? [
      { id: 'addproject', group: 'Commands', label: 'Add project', hint: 'Project', run: () => setOverlay('addproject') } as PaletteRow,
      ...projects.list.filter((p) => p.id !== projects.current).map((p): PaletteRow => ({ id: `project:${p.id}`, group: 'Commands', label: `Switch to ${p.name}`, hint: 'Project', run: () => projects.pick(p.id) })),
    ] : []),
    { id: 'settings', group: 'Settings', label: 'Settings', keys: 'Ctrl ,', run: () => setOverlay('settings') },
    ...PANELS.map((p): PaletteRow => ({ id: `panel:${p.key}`, group: 'Panels', label: `Show ${p.label}`, run: () => { chooseDesk('developer'); showPanel(p.key); } })),
  ], [workspace.tasks, theme, chooseTheme, chooseDesk, team, projects, hasProject, client, routes.onStartChat]);
  // Files come from the project's own name search (the route the Code view's quick open uses), once typing pauses for
  // 200 ms; a newer query aborts the older one. With no project open there is nothing to search.
  const [paletteFiles, setPaletteFiles] = useState<{ paths: string[]; error: string | null }>({ paths: [], error: null });
  useEffect(() => {
    const text = query.trim();
    setPaletteFiles({ paths: [], error: null });
    if (overlay !== 'palette' || !text || !projectId) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void request<{ paths: string[] }>(`projects/${encodeURIComponent(projectId)}/find-files?${new URLSearchParams({ query: text })}`, undefined, undefined, controller.signal)
        .then((r) => { if (!controller.signal.aborted) setPaletteFiles({ paths: r.paths.slice(0, PALETTE_FILES), error: null }); })
        .catch((e: unknown) => { if (!controller.signal.aborted) setPaletteFiles({ paths: [], error: e instanceof Error ? e.message : String(e) }); });
    }, 200);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [overlay, query, projectId]);
  const { shown, paletteGroups } = (() => {
    const text = query.trim().toLowerCase();
    // As in the prototype, a row matches on its name, its group or its hint.
    const rows = commands.filter((c) => `${c.label} ${c.group} ${c.hint ?? ''}`.toLowerCase().includes(text));
    const files = paletteFiles.paths.map((path): PaletteRow => {
      const cut = path.lastIndexOf('/');
      return { id: `file:${path}`, group: 'Files', label: path.slice(cut + 1), hint: cut > 0 ? path.slice(0, cut) : undefined, run: () => openEditor(path) };
    });
    // The prototype order, except that a command named by what was typed comes before the file matches: "settings"
    // offers Settings first, not eight files above it (preview 3245ba7).
    const named = text !== '' && rows.some((r) => r.group !== 'Tasks' && r.label.toLowerCase().startsWith(text));
    const order = named ? [...PALETTE_GROUPS.filter((g) => g !== 'Files'), 'Files' as const] : [...PALETTE_GROUPS];
    return { shown: order.flatMap((g) => (g === 'Files' ? files : rows.filter((r) => r.group === g))), paletteGroups: order };
  })();
  const [cursor, setCursor] = useState(0);
  useEffect(() => { setCursor(0); }, [query, overlay]);

  const onBoard = mainMode === 'board' && team !== null;
  // The chats home opens without the default Changes panel, which has nothing to show there (sweep H5); a panel picked
  // from the rail or the status bar still opens.
  const [panelPicked, setPanelPicked] = useState(false);
  const homeQuiet = mainMode === 'home' && !current && panel === 'changes' && !panelPicked;
  const panelShown = onBoard ? boardPanel : taskPanel && !homeQuiet;
  const pickPanel = (key: PanelKey) => {
    chooseDesk('developer');
    setPanelPicked(true);
    if (key === 'pa' && panel !== 'pa') beforePa.current = panel;
    if (!onBoard) { if (panelShown && panel === key) { setTaskPanel(false); leavePa(); return; } setPanel(key); setTaskPanel(true); return; }
    if (boardPanel && panel === key && !laneId) { setBoardPanel(false); leavePa(); return; }
    setPanel(key); setBoardPanel(true); setLaneId(null);
  };
  const panelLabel = panel === 'pa' ? 'PA' : PANELS.find((p) => p.key === panel)?.label ?? '';
  // Open a panel in the side, also on the board (a status-bar item or the command menu).
  // Opens the panel where you are: on a task its pick does not carry onto the board, which starts without a side panel.
  const showPanel = (key: PanelKey) => { setPanelPicked(true); if (key === 'pa' && panel !== 'pa') beforePa.current = panel; setPanel(key); if (onBoard) setBoardPanel(true); else setTaskPanel(true); setLaneId(null); };
  // Names beside the rail icons, remembered across restarts.
  const [railNames, setRailNames] = useLocalStorage<boolean>({ key: 'tiller.railNames', defaultValue: false, getInitialValueInEffect: false });
  const lanePanelShown = mainMode === 'board' && !!team && !!shownTeam && !!laneId && shownTeam.lanes.some((l) => l.id === laneId);
  const sideOpen = lanePanelShown || panelShown;
  // Pane sizes are kept per arrangement (with or without the side panel) and survive a restart.
  const panes = useDefaultLayout({ id: 'tiller.panes', panelIds: narrow ? ['main'] : sideOpen ? ['side', 'main', 'right'] : ['side', 'main'] });
  // What the side panel shows: the lane panel on the board, else the picked panel.
  const sideContent = (<>
              {mainMode === 'board' && team && shownTeam && laneId && shownTeam.lanes.some((l) => l.id === laneId) ? (
                <LanePanel team={shownTeam} laneId={laneId} dispatch={sendTeam(shownTeam.id)} onClose={() => setLaneId(null)}
                  onMessage={(id) => { setLaneId(null); setMessageRequest((r) => ({ laneId: id, nonce: (r?.nonce ?? 0) + 1 })); }} models={team.models} />
              ) : (
              <div className={classes.panel}>
                <div className={classes.panelHead}><Title order={2} className={classes.panelTitle}>{panelLabel}</Title>
                  {panel === 'changes' && current && changesRead && changed > 0 && <span className={classes.panelMeta}>{counted(changed, 'file')}</span>}</div>
                {/* The terminal fills the panel and scrolls inside itself, so it sits outside the panel's scroll area. */}
                {panel === 'pa' ? <div className={classes.panelFill}>
                  <PaScreen placement="side" overview={pa} chat={paChat} recommendations={attention.filter((a) => a.key.startsWith('pa:'))} currentProject={projectId} onSwitchProject={projects ? (id) => projects.pick(id) : undefined}
                    onOpenTeam={(_, id) => { setTeamId(id); setLaneId(null); setMainMode('board'); }} /></div>
                : panel === 'term' && projectId ? <div className={classes.panelFill}><InteractiveTerminal key={projectId} project={projectId} /></div> : (
                <ScrollArea className={classes.panelBody} type="auto"><div className={classes.panelPad}>
              {panel === 'changes' && current && taskChanges.files.length > 0 ? (
                <>
                  <ul className="c-palette-list" aria-label={current?.chatId ? 'Changed files recorded for this chat' : 'Changed files in this task'}>
                    {taskChanges.files.map((f) => (
                      <li key={f.path}><button type="button" className="c-rf" onClick={() => { openFile(f.path); leaveDrawer(); }}>
                        <FileRow status={f.status} path={f.path} added={f.added} removed={f.removed} />
                      </button></li>
                    ))}
                  </ul>
                  {current?.chatId && <p className="c-meta">Includes confirmed file edits in this chat. Run diffs may not include later edits, and changes made by commands may not appear.</p>}
                  {applied && <p className="c-meta">{applied}</p>}
                  <div className="c-crow c-panel-acts">
                    <Button variant="default" type="button" onClick={() => { setView('changes'); setMainMode('task'); leaveDrawer(); }}>Open review</Button>
                  </div>
                </>
              ) : panel === 'changes' && current && applied
                ? <p className="c-meta">{applied}</p>
                : panel === 'changes' ? <p className="c-meta">{!current ? 'No task is open.' : !changesRead ? 'File changes have not been read yet.' : current.chatId ? 'No file changes were recorded for the original run. Later replies may change files.' : 'This task has not changed any files.'}</p>
                : panel === 'comments' ? (currentComments.length
                  ? <div className="c-comments">{currentComments.map((c) => <CommentBox key={c.id} comment={c} where />)}</div>
                  : <p className="c-meta">No review comments yet. Click a line in Changes to add one.</p>)
                : panel === 'preview' ? <PreviewPanel />
                : panel === 'usage' ? <UsagePanel />
                : panel === 'records' ? (projectId ? <RecordsPanel key={projectId} project={projectId} projectName={projectName} teams={team?.teams ?? []} titles={recordTitles} /> : <p className="c-meta">Records are kept per project. Open a project to read them.</p>)
                : panel === 'history' ? (current && chats[current.id]?.historyChatId ? <PiHistory key={chats[current.id].historyChatId!} chat={chats[current.id].historyChatId!} project={projectId ?? undefined} requireNativeFork onFork={chats[current.id].nativeSession ? (id) => { const project = chats[current.id].nativeSession!.projectId; setSessionOpen((previous) => ({ id, project, title: "Forked session", nonce: (previous?.nonce ?? 0) + 1 })); setSessionVisited(true); setMainMode("sessions"); } : undefined} /> : current && chats[current.id]?.nativeSession ? <PiHistory key={chats[current.id].nativeSession!.sessionId} nativeSession={chats[current.id].nativeSession!} project={chats[current.id].nativeSession!.projectId} /> : <p className="c-meta">Pi history is unavailable for this task in this view.</p>)
                : panel === 'context' ? (current && chats[current.id]?.nativeSession ? <PiContextPanel key={`${chats[current.id].nativeSession!.projectId}:${chats[current.id].nativeSession!.sessionId}`} project={chats[current.id].nativeSession!.projectId} session={chats[current.id].nativeSession!.sessionId} chat={chats[current.id].historyChatId} blockedReason={chats[current.id].unknownRecovery ? 'Resolve the previous reply before compacting.' : undefined} /> : <p className="c-meta">This task has no Pi session reported for context inspection.</p>)
                : !projectId ? <p className="c-meta">Add a project first.</p>
                : panel === 'files' ? <ProjectFileTree key={projectId} project={projectId} onOpen={(path) => { openEditor(path); leaveDrawer(); }} beforeRename={(source) => (openEditorFiles[projectId] ?? []).some((path) => path === source || path.startsWith(`${source}/`)) ? 'Close open files in this item before changing it. Save or discard any changes first.' : null} />
                : panel === 'search' ? <SearchPanel key={projectId} project={projectId} onOpen={(path, line) => { openEditor(path, line); leaveDrawer(); }} />
                : null}
                </div></ScrollArea>)}
              </div>
              )}
  </>);
  // The drawer closes on Esc (focus back to its rail button), on a click outside it and the rail, or on its rail button.
  const sideRef = useRef<HTMLElement>(null);
  const closeSide = useCallback(() => { setLaneId(null); setBoardPanel(false); setTaskPanel(false); setPanel((p) => (p === 'pa' ? beforePa.current : p)); }, []);
  // Below 1000px PA shares the width as a column (sweep N2): the task list has folded away there (N1), so the page beside
  // it keeps about 490px instead of being covered. The other panels stay drawers that get out of the way once used.
  const sideColumn = sideOpen && (!narrow || panel === 'pa');
  const drawerOpen = narrow && sideOpen && !sideColumn;
  // A drawer that opened something in the task pane gets out of its way (run 6, 202/206 at 900); a wide column stays.
  function leaveDrawer() { if (narrow) closeSide(); }
  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('[role="dialog"]')) return;
      e.preventDefault(); closeSide();
      sideRef.current?.querySelector<HTMLElement>(`[data-panel="${panel}"]`)?.focus();
    };
    // A press on a button that toggles the side panel from outside it (PA in the title bar) is left to that button's click,
    // which closes what it opened; closing here first made the click open it again (tour 299-300 at 900).
    const onDown = (e: MouseEvent) => {
      if ((e.target as Element | null)?.closest?.('[data-side-toggle]')) return;
      if (sideRef.current && !sideRef.current.contains(e.target as Node)) closeSide();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onDown); };
  }, [drawerOpen, closeSide, panel]);
  // The task list: a column of the panes, or below 1000px a drawer the title bar opens (sweep N1).
  const sideNav = (
        <nav className={classes.side} aria-label="Tasks">
          <div className={classes.sideHead}>
          <Button variant="light" className={classes.newTask} fullWidth justify="flex-start" disabled={!hasProject && !routes.onStartChat} aria-describedby={hasProject || routes.onStartChat ? undefined : 'c-newtask-why'} onClick={() => { setTasksDrawer(false); openNewChat(); }}
            leftSection={<Plus size={15} aria-hidden="true" />} rightSection={<Kbd>Ctrl N</Kbd>}>New chat</Button>
          {!hasProject && !routes.onStartChat && <Text id="c-newtask-why" size="xs" c="dimmed">Add a project first.</Text>}
          <Segmented label="Group tasks by" value={grouping} onChange={setGrouping}
            options={[{ value: 'status', label: 'Status' }, { value: 'project', label: 'Project' }, { value: 'lane', label: 'Lane' }]} />
          </div>
          <ScrollArea className={classes.sideList} type="scroll" scrollbars="y" scrollbarSize={6} viewportRef={sideViewport}>
            {/* The team block comes first, above the task groups (prototype renderSide: teamSide() then the groups). */}
            {/* The team block is the Developer desk's: Student and Researcher have no lanes (sweep D4, D5). */}
            {team && desk === 'developer' && (
              <SideTeam team={shownTeam} decisions={shownTeam ? teamDecisions(shownTeam, team.pendingEdits ?? []).length : 0}
                addingLane={sideLaneAdding} addLaneError={sideLaneError}
                onBoard={mainMode === 'board'} selectedLaneId={laneId}
                onToggleBoard={() => { chooseDesk('developer'); setMainMode((m) => (m === 'board' ? 'task' : 'board')); setLaneId(null); }}
                onOpenNeeds={() => setOverlay('needs')}
                onOpenLane={(id) => { chooseDesk('developer'); setMainMode('board'); setLaneId(id); }}
                onAddLane={() => {
                  if (!shownTeam || sideLanePending.current) return;
                  const selectedProject = projects?.current;
                  const selectedTeam = shownTeam;
                  sideLanePending.current = true;
                  setSideLaneAdding(true); setSideLaneError(null);
                  void (async () => {
                    let available = false;
                    try { if (selectedProject && client?.worktreeCapability) available = (await client.worktreeCapability(selectedProject)).available === true; } catch { /* Use the open folder if the check fails. */ }
                    if (frameAlive.current && currentProjectRef.current === selectedProject && shownTeamRef.current === selectedTeam.id)
                      await sendTeam(selectedTeam.id)({ kind: 'add_lane', spec: nextLaneSpec(selectedTeam, available) });
                  })().catch((error: unknown) => {
                    if (frameAlive.current && currentProjectRef.current === selectedProject && shownTeamRef.current === selectedTeam.id)
                      setSideLaneError(error instanceof Error ? error.message : String(error));
                  }).finally(() => {
                    sideLanePending.current = false;
                    if (frameAlive.current) setSideLaneAdding(false);
                  });
                }}
                onNewTeam={() => { chooseDesk('developer'); setMainMode('board'); setOverlay('newteam'); }} />
            )}
            {groups.map((g) => (
              <section key={g.key} className={classes.group}>
                <Title order={2} className={classes.groupLabel} data-name={grouping !== 'status' || undefined}><span>{g.label}</span> <span>{g.tasks.length}</span></Title>
                {g.tasks.map((t) => (
                  <UnstyledButton key={t.id} data-task={t.id} className={classes.task} aria-current={t.id === current?.id ? 'true' : undefined}
                    onClick={() => openTask(t.id)}>
                    <span className={classes.taskTitle}><StateSymbol state={t.state} />{t.title}</span>
                    <span className={classes.taskNote}>
                      <span data-state-word className="c-sr">{STATE_WORD[t.state]}</span>
                      <span className={classes.taskNoteText}>{grouping === 'status' ? withoutWord(t.note, g.label) : t.note}</span>
                      {(t.added || t.removed) ? <span className={classes.pm}><span>+{t.added ?? 0}</span> <span>−{t.removed ?? 0}</span></span> : null}
                    </span>
                  </UnstyledButton>
                ))}
              </section>
            ))}
          </ScrollArea>
          <div className={classes.sideFoot} role="note" aria-label="Task totals">
            {/* Running work is counted once, in the status bar (sweep H7). */}
            <span>{workspace.tasks.length} {workspace.tasks.length === 1 ? 'task' : 'tasks'}</span>
            {piVersion && <span>Pi {piVersion}</span>}
          </div>
        </nav>
  );
  // What Needs you lists, under the bell.
  const needsBody = (<>
          {needs > 0 ? (
            <ul className="c-palette-list" aria-label="Waiting on you">
              {cards.map((q) => (
                <li key={q.key} className="c-needs-card"><DecisionCard item={q.item} who={q.who} team={q.teamName}
                  onAnswer={q.answer} onOpen={q.open} pending={q.pending} /></li>
              ))}
              {decisions.filter((d) => !questions.some((q) => d.key === `inbox:${q.item.id}`) && !cards.some((card) => card.key === d.key)).map((d) => (
                <li key={d.key}><button type="button" className="c-palette-item" onClick={() => openDecision(d)}>
                  <span>{d.title}</span><span className="c-meta">{workspace.tasks.find((t) => t.id === d.taskId)?.title ?? (team?.teams.find((t) => t.id === d.teamId)?.name ?? 'Team')}</span></button></li>
              ))}
              {waitingTasks.map((t) => (
                <li key={t.id}><button type="button" className="c-palette-item" onClick={() => { setOverlay(null); openTask(t.id); }}>
                  <span>{t.title}</span><span className="c-meta">{t.note}</span></button></li>
              ))}
            </ul>
          ) : <p className="c-meta">Nothing needs you right now.</p>}
  </>);
  // The icon rail; each hint is drawn in the page by Mantine, never as a native tooltip window.
  const rail = (
    <div className={classes.strip} role="toolbar" aria-label="Panels" aria-orientation="vertical" data-names={railNames ? 'true' : 'false'}>
      {PANELS.map((p) => (
        <Fragment key={p.key}>
          {p.key === 'context' && <div className={classes.railSep} role="separator" aria-orientation="horizontal" />}
          {railNames ? (
            <Button variant="subtle" color="gray" size="compact-sm" justify="flex-start" className={classes.railNamed} data-panel={p.key} aria-label={p.label}
              aria-pressed={panelShown && panel === p.key} onClick={() => pickPanel(p.key)} leftSection={<p.icon size={16} aria-hidden="true" />}>{p.label}</Button>
          ) : (
            <Tooltip key={p.key} label={p.label} position="left">
              <ActionIcon variant="subtle" color="gray" size={32} className={classes.railButton} data-panel={p.key} aria-label={p.label}
                aria-pressed={panelShown && panel === p.key} onClick={() => pickPanel(p.key)}>
                <p.icon size={16} aria-hidden="true" />
              </ActionIcon>
            </Tooltip>
          )}
        </Fragment>
      ))}
      <ActionIcon variant="subtle" color="gray" size={32} className={`${classes.railButton} ${classes.railToggle}`} aria-label={railNames ? 'Hide panel names' : 'Show panel names'}
        onClick={() => setRailNames(!railNames)}>
        {railNames ? <PanelRightClose size={16} aria-hidden="true" /> : <PanelRightOpen size={16} aria-hidden="true" />}
      </ActionIcon>
    </div>
  );

  return (
    <Box className={`calm ${classes.frame}`} data-calm-root>
      <header className={classes.titlebar} role="banner">
        <div className={classes.tbLeft}>
        {narrow && <ActionIcon variant="subtle" color="gray" className={classes.quiet} aria-label="Task list" aria-expanded={tasksDrawer}
          onClick={() => setTasksDrawer((o) => !o)}><PanelLeft size={16} aria-hidden="true" /></ActionIcon>}
        <Group gap={8} wrap="nowrap" className={classes.brand}><TillerMark size={20} />Tiller</Group>
        <Button ref={chip} variant="subtle" color="gray" size="compact-sm" className={`${classes.quiet} ${classes.projectChip}`} aria-haspopup={projects ? 'menu' : undefined} disabled={!projects}
          onClick={() => setOverlay('projects')} aria-label={hasProject ? `Project ${projectName}` : 'Choose project'}
          leftSection={<Folder size={15} aria-hidden="true" />} rightSection={<ChevronDown size={14} aria-hidden="true" />}>{hasProject ? projectName : 'Choose project'}</Button>
        </div>
        <UnstyledButton className={classes.search} aria-label="Search files, tasks and commands" onClick={() => { setQuery(''); setOverlay('palette'); }}>
          <Search size={15} aria-hidden="true" /><span className={classes.searchLabel}>Search files, tasks and commands</span><span className={classes.searchShort} aria-hidden="true">Search</span><Kbd>Ctrl K</Kbd>
        </UnstyledButton>
        <div className={classes.tbRight}>
        <WorkspaceSwitcher value={desk} onChange={chooseDesk} />
        <Group gap={4} wrap="nowrap">
          <Button variant="subtle" color="gray" size="compact-sm" className={classes.quiet} aria-label="Sessions" aria-pressed={mainMode === 'sessions'} onClick={() => { chooseDesk('developer'); setSessionVisited(true); if (mainMode !== 'sessions') setSessionsHome((n) => n + 1); setMainMode((mode) => mode === 'sessions' ? 'task' : 'sessions'); }} leftSection={<MessageSquare size={15} aria-hidden="true" />}><span className={classes.tbLabel}>Sessions</span></Button>
          <Button variant="subtle" color="gray" size="compact-sm" className={classes.quiet} aria-label="Board: manager and lanes" aria-pressed={mainMode === 'board'} disabled={!team}
            aria-describedby={team ? undefined : 'c-board-why'} onClick={() => { chooseDesk('developer'); setMainMode((m) => (m === 'board' ? 'task' : 'board')); setLaneId(null); }}
            leftSection={<Kanban size={15} aria-hidden="true" />}><span className={classes.tbLabel}>Board</span></Button>
          {!team && <Text id="c-board-why" size="xs" c="dimmed">No team yet</Text>}
          {/* Sessions and Board switch the main pane, PA opens in the side panel: both can be lit at once, so a divider keeps
              the two kinds apart (sweep SE5). */}
          {client && <span role="separator" aria-orientation="vertical" className={classes.tbSep} />}
          {client && <Button variant="subtle" color="gray" size="compact-sm" className={classes.quiet} aria-label="PA: oversight of every team" aria-pressed={paOpen} data-side-toggle onClick={() => pickPanel('pa')} leftSection={<Sparkles size={15} aria-hidden="true" />}><span className={classes.tbLabel}>PA</span></Button>}
          {/* The day's team budget has one global place, the status bar (Manager, frame 120). */}
          {/* Needs you opens under the bell like the project chip's menu, not as a centred dialog (sweep M4); the bare icons
              name themselves in an in-page hint (sweep H6). */}
          <Popover opened={overlay === 'needs'} onChange={(open) => { if (!open) setOverlay(null); }} onClose={() => setOverlay((o) => (o === 'needs' ? null : o))}
            position="bottom-end" width={420} shadow="md" trapFocus returnFocus>
            <Popover.Target>
              <ActionIcon variant="subtle" color="gray" className={classes.quiet} aria-label={`${needs} need you`} data-tip="Needs you" aria-haspopup="dialog" aria-expanded={overlay === 'needs'}
                onClick={() => setOverlay((o) => (o === 'needs' ? null : 'needs'))} w={needs > 0 ? 'auto' : undefined} px={needs > 0 ? 6 : undefined}>
                <Bell size={15} aria-hidden="true" />{needs > 0 && <Text span size="xs" fw={600} className={classes.needsCount}>{needs}</Text>}
              </ActionIcon>
            </Popover.Target>
            <Popover.Dropdown role="dialog" aria-labelledby="c-needs-title" className="c-needs-pop">
              <h2 id="c-needs-title" className="c-title">Needs you</h2>
              {needsBody}
            </Popover.Dropdown>
          </Popover>
          <Tooltip label={theme === 'dark' ? 'Switch to Light' : 'Switch to Dark'} position="bottom">
            <ActionIcon variant="subtle" color="gray" className={classes.quiet} aria-label={theme === 'dark' ? 'Switch to Light' : 'Switch to Dark'} onClick={() => chooseTheme(theme === 'dark' ? 'light' : 'dark')}>
              {theme === 'dark' ? <Sun size={15} aria-hidden="true" /> : <Moon size={15} aria-hidden="true" />}
            </ActionIcon>
          </Tooltip>
          <Tooltip label="Settings · Ctrl ," position="bottom">
            <ActionIcon variant="subtle" color="gray" className={classes.quiet} aria-label="Settings (Ctrl ,)" onClick={() => openSettings()}><SlidersHorizontal size={15} aria-hidden="true" /></ActionIcon>
          </Tooltip>
        </Group>
        </div>
      </header>

      <div className={classes.workspace}>
        {narrow && tasksDrawer && <>
          <div className={classes.leftScrim} aria-hidden="true" onMouseDown={() => setTasksDrawer(false)} />
          <div className={classes.leftDrawer} data-tasks-drawer="true"
            onClickCapture={(e) => { if ((e.target as HTMLElement).closest('[data-task]')) setTasksDrawer(false); }}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setTasksDrawer(false); } }}>{sideNav}</div>
        </>}
        <PanelGroup orientation="horizontal" className={classes.panes} defaultLayout={panes.defaultLayout} onLayoutChanged={panes.onLayoutChanged}>
        {/* Below 1000px the task list folds away so the task keeps the room; the title bar's Task list button lays it over
            the window as a drawer (sweep N1). */}
        {!narrow && <>
        <Panel id="side" defaultSize="268px" minSize="200px" maxSize="480px" groupResizeBehavior="preserve-pixel-size">
        {sideNav}
        </Panel>
        <Separator className={`${classes.divider} ${classes.dividerSide}`} aria-label="Resize the task list" />
        </>}
        <Panel id="main" minSize="360px">
          <main className={classes.main}>
            {/* The narrow drawer's scrim covers the task pane alone; a press on it, like any press outside the drawer, closes it. */}
            {drawerOpen && <div className={classes.scrim} data-scrim="true" aria-hidden="true" />}
            {desk !== 'developer' || mainMode === 'sessions' ? null : mainMode === 'board' && team ? (
              <TeamBoard team={shownTeam} teams={team.teams} worktreeAvailable={client?.worktreeCapability && projects?.current ? worktreeCheckedProject === projects.current ? worktreeAvailable ?? null : null : false} onCheckWorktree={() => { setWorktreeCheckedProject(null); setWorktreeRefresh((value) => value + 1); }} onSelectTeam={(id) => { setTeamId(id); setLaneId(null); }}
                dispatch={sendTeam(shownTeam?.id ?? null)} selectedLaneId={laneId} onSelectLane={setLaneId}
                onOpenTask={openTask} onOpenChat={(id, title, project) => { setSessionOpen((previous) => ({ id, project, title, nonce: (previous?.nonce ?? 0) + 1 })); setSessionVisited(true); setMainMode('sessions'); }}
                onNewTeam={() => setOverlay('newteam')} onTeamSettings={() => setOverlay('teamsettings')}
                pendingEdits={team.pendingEdits ?? []} messageRequest={messageRequest}
                onAnswerEdit={(id, answer) => { if (routes.onAnswerEdit) { setLocalNotice(null); quiet(routes.onAnswerEdit(id, answer)); } else setLocalNotice('Sample data: nothing was sent.'); }} />
            ) : (<>
            {!current && !empty && view !== 'code' && (
              <div className={classes.body}>
                <ChatsHome ref={homeComposer} folder={hasProject ? projectName : ''}
                  where={chatWhere} onWhere={routes.onStartChat ? setChatWhere : undefined} text={taskText} onText={setTaskText}
                  onStartTwo={routes.onStartTask ? () => void startTwo() : undefined} twoProviders={subscriptionsOf(piModels)} sample={!routes.onStartTask && !routes.onStartChat} models={piModels} modelNames={team?.modelNames} modelsProblem={team?.modelsProblem} pick={pick} onPick={setTaskPick} mode={chatMode} onMode={setChatMode} modeAvailable={!!routes.chatModes} busy={taskBusy} error={overlay === 'newtask' ? null : taskError}
                  onStart={() => void startChat()} chats={workspace.tasks.filter((t) => t.lane === null && !t.team)} onOpen={openTask}
                  onAddProject={projects ? () => setOverlay('addproject') : undefined} onOpenFiles={projectId ? () => setView('code') : undefined} />
              </div>
            )}
            {!current && empty && view !== 'code' && (
              <div className={classes.body}>
                <div className={classes.empty}>
                  <Title order={1} className={classes.headline}>{empty.title}</Title>
                  {empty.detail && <p>{empty.detail}</p>}
                  {empty.onRetry && <Button onClick={empty.onRetry}>Retry</Button>}
                  {empty.addProject && projects && (
                    <Button onClick={() => setOverlay('addproject')}>Add project</Button>
                  )}
                </div>
              </div>
            )}
            {current && (
              <>
                <div className={classes.mainHead}>
                  <ChatTitle key={current.id} title={current.title} className={classes.headline}
                    onRename={routes.onRenameChat && routes.chatPick?.(current.id) ? (title) => routes.onRenameChat!(current.id, title) : undefined} />
                  <Group gap={6} mb={10} wrap="nowrap" role="group" aria-label="Task details" className={classes.taskDetails}>
                    <Badge {...CHIP}><StateSymbol state={current.state} />{STATE_WORD[current.state]}</Badge>
                    {laneModel && <Badge {...CHIP}>{laneModel}</Badge>}
                    {/* A lane branch is tiller/lane-<uuid>: the chip is held to a width (frame.module.css .chipBranch) so the
                        details stay one row (tour 144), and the full name is on hover. */}
                    {(current.where || current.branch) && (() => {
                      const where = [current.where, current.branch].filter(Boolean).join(' · ');
                      // A lane branch shows the uuid's first block whole (sweep T3); the full name is on hover.
                      const short = [current.where, current.branch?.replace(/^(tiller\/lane-[0-9a-f]{8})-[0-9a-f-]+$/, '$1')].filter(Boolean).join(' · ');
                      return <Tooltip label={where} openDelay={300}><Badge {...CHIP} className={`${classes.chip} ${classes.chipBranch} c-branch-chip`} leftSection={<GitBranch size={13} aria-hidden="true" />}>{short}</Badge></Tooltip>;
                    })()}
                    {/* Sweep T7: the permission mode is shown once, on the composer chip you click to change it. */}
                    {lineCounts && <Badge {...CHIP} ff="monospace">+{lineCounts.added} −{lineCounts.removed}</Badge>}
                  </Group>
                  <Tabs id="task-views" value={view} onChange={(v) => v && setView(v as View)} variant="default" classNames={{ list: classes.tabs, tab: classes.tab }}>
                    <Tabs.List aria-label="Task views">
                      <Tabs.Tab value="chat" leftSection={<MessageSquare size={16} aria-hidden="true" />}>Conversation</Tabs.Tab>
                      <Tabs.Tab value="changes" leftSection={<FileStack size={16} aria-hidden="true" />}
                        rightSection={changesRead || proposed > 0 || currentComments.some((comment) => !comment.sent) ? <span className={classes.counts} data-counts="true">{changesRead && <span className={classes.n}>{changed}</span>}{proposed > 0 && <span className={classes.n} data-tone="warn" data-tip={`${counted(proposed, 'edit')} waiting for you in the conversation`}>{proposed} proposed</span>}{currentComments.some((comment) => !comment.sent) && <span className={classes.n} data-tone="warn">{currentComments.filter((comment) => !comment.sent).length} draft</span>}</span> : undefined}>Changes</Tabs.Tab>
                      {projectId && <Tabs.Tab value="code" leftSection={<Code2 size={16} aria-hidden="true" />} rightSection={<Kbd>Ctrl \</Kbd>}>Code</Tabs.Tab>}
                    </Tabs.List>
                  </Tabs>
                </div>
                {taskTeam && teamTask && taskRetry && <div className="c-main-head" role="status">
                  <p className="c-meta">{retryTaskReason(teamTask)}</p>
                  <Button type="button" variant="default" onClick={() => quiet(sendTeam(taskTeam.id)(taskRetry))}>{retryTaskLabel(teamTask)}</Button>
                </div>}
                <div className={classes.body} role="tabpanel" hidden={view === 'code'} style={view === 'code' ? { display: 'none' } : undefined} id={`task-views-panel-${view}`} aria-label={view === 'chat' ? 'Conversation' : 'Changes'}>
                  {view === 'chat' && chats[current.id] ? (
                    <ChatView key={current.id} conversation={chats[current.id]} hasChanges={changesRead && changed > 0}
                      premiumModels={piModels.filter((model) => model.provider === 'openai-codex' || model.provider === 'claude-code-cli')}
                      onRetryWithModel={routes.onRetryWithModel && !current.team && !current.id.startsWith('chat:')
                        ? (model, identity) => routes.onRetryWithModel!(current.id, identity, model) : undefined}
                      onOpenHistory={chats[current.id].nativeSession ? () => showPanel('history') : undefined}
                      onOpenContext={chats[current.id].nativeSession ? () => showPanel('context') : undefined}
                      onOpenSeparateChat={openNewChat}
                      draft={{
                        text: chatDrafts[current.id] ?? '',
                        setText: (text) => setChatDrafts((drafts) => ({ ...drafts, [current.id]: text })),
                        send: chatSends[current.id],
                        uncertain: !!uncertainDrafts[current.id],
                        confirmUncertain: () => confirmUncertain(current.id),
                        // The model note goes once a message is accepted, sent or queued: a refused or failed send keeps it (Reviewer, 18 Dec).
                        beginSend: (kind, text) => {
                          const done = beginSend(current.id, kind, text);
                          return done && ((error?: string) => { if (error === undefined) setModelStatus((all) => all[current.id] === MODEL_NOTE ? { ...all, [current.id]: '' } : all); done(error); });
                        },
                      }}
                      modePending={modeAsked[current.id] && modeAsked[current.id] !== chats[current.id].policy?.mode ? modeAsked[current.id] : null}
                      onModeChange={(next) => {
                        const policy = chats[current.id].policy;
                        if (!policy) return;
                        const task = current.id;
                        if (policy.chatId) {
                          if (!routes.onChatMode) { setLocalNotice('Sample data: nothing was sent.'); return; }
                          setModeAsked((all) => ({ ...all, [task]: next }));
                          setLocalNotice(null);
                          void Promise.resolve(routes.onChatMode(task, next as ChatMode))
                            .catch(() => setModeAsked((all) => { const { [task]: _gone, ...rest } = all; return rest; }));
                          return;
                        }
                        if (!policy.teamId || !policy.laneId) return;
                        if (!routes.onTeamCommand) { setLocalNotice('Sample data: nothing was sent.'); return; }
                        setModeAsked((all) => ({ ...all, [task]: next }));
                        setLocalNotice(null);
                        // A refused change clears the pending label; the live source keeps the error in the status line.
                        void Promise.resolve(routes.onTeamCommand(policy.teamId, { kind: 'edit_lane', laneId: policy.laneId, changes: { mode: next } }))
                          .catch(() => setModeAsked((all) => { const { [task]: _gone, ...rest } = all; return rest; }));
                      }}
                      onAnswer={answerEntry}
                      modelControl={(() => {
                        const chosen = routes.chatPick?.(current.id);
                        if (!chosen || !routes.onChatModel) return undefined;
                        const task = current.id;
                        // The chat's own model, also when Pi does not list it now: never a fallback the chat is not using (Reviewer, 18 Dec).
                        const listed = pickIn(piModels, chosen);
                        const unlisted = !listed || listed.provider !== chosen.provider || listed.id !== chosen.id;
                        return <ModelPicker chip models={piModels} names={team?.modelNames} problem={team?.modelsProblem} pick={chosen} unlisted={unlisted} disabled={!!modelChanging[task]}
                          onPick={(next) => {
                            if (modelSaves.current.has(task)) return;
                            modelSaves.current.add(task);
                            setLocalNotice(null); setModelChanging((all) => ({ ...all, [task]: true })); setModelStatus((all) => ({ ...all, [task]: 'Changing model…' }));
                            void Promise.resolve().then(() => routes.onChatModel!(task, next)).then(
                              () => setModelStatus((all) => ({ ...all, [task]: MODEL_NOTE })),
                              (problem: unknown) => setModelStatus((all) => ({ ...all, [task]: `Could not change model: ${problem instanceof Error ? problem.message : String(problem)}` })),
                            ).finally(() => { modelSaves.current.delete(task); setModelChanging((all) => ({ ...all, [task]: false })); });
                          }} />;
                      })()}
                      {...chatRoutes} sendBlocked={draftsBlocked ? 'Saved drafts are unavailable. Retry draft storage below before sending.' : sendBlocked} />
                  ) : view === 'changes' ? (
                  <ChangesView key={`${current.id}:${pickedPath ?? ''}`} changes={taskChanges} branch={current.branch ?? null} applied={applied}
                    reviewing={current.state === 'review'} onReview={onReview}
                    initialPath={pickedPath} comments={currentComments} sendingComments={sendingComments}
                    onAddComment={(comment) => { const task = current.id; const id = `${Date.now()}-${++commentSerial.current}`; setReviewComments((all) => ({ ...all, [task]: [...(all[task] ?? []), { ...comment, id, sent: false }] })); }}
                    onDeleteComment={(id) => { const task = current.id; setReviewComments((all) => ({ ...all, [task]: (all[task] ?? []).filter((comment) => comment.id !== id || comment.sent) })); }}
                    onSendComments={routes.onSend ? sendReviewComments : undefined} />
                  ) : view === 'code' ? null : (
                    <EmptyState {...emptyReason(current)} />
                  )}
                </div>
              </>
            )}
            </>)}
          {sessionVisited && <div className={classes.body} hidden={desk !== 'developer' || mainMode !== 'sessions'}>
            <SessionNavigator open={sessionOpen} directory={sessionsHome} ownerStates={sessionStates} active={desk === 'developer' && mainMode === 'sessions'} parkedManagers={team?.teams.flatMap((t) =>
              t.manager && teamManagerState(t) === 'plan_stopped' ? [{ id: t.manager.id, project: t.manager.projectId ?? t.projectId }] : [])} />
          </div>}
          {codeVisited && (projectId || lastCodeProject) && <div className={classes.body} role="tabpanel" aria-label="Code" hidden={desk !== 'developer' || view !== 'code' || !projectId || mainMode === 'sessions' || (mainMode === 'board' && !!team)}>
            {/* Code phase 2: the agent's waiting edits above the editor, the bottom pane below it. */}
            {current && chatNow && <CodeAgentEdits entries={chatNow.entries} onAnswer={answerEntry}
              onAsk={(path, text, from, to) => sendSelection('Ask', path, text, from, to)} />}
            <CodeWorkspace project={(current?.codeProject || projectId || lastCodeProject)!} initialPath={editorRequest?.path ?? (current ? taskChanges.files.find((file) => file.status !== 'deleted')?.path ?? null : null)} initialLine={editorRequest?.line} navigationKey={editorRequest?.nonce} onSelection={current && chats[current.id] && routes.onSend && !selectionSending ? sendSelection : undefined} onOpenFilesChange={(project, paths) => setOpenEditorFiles((current) => ({ ...current, [project]: paths }))} onBack={current ? undefined : () => setView('chat')} />
            <CodeBottomPane project={(current?.codeProject || projectId || lastCodeProject)!} entries={chatNow?.entries ?? []} />
          </div>}
          {desk !== 'developer' && !projectId && <div className={classes.body}><p className={classes.empty}>Open a project to use this workspace.</p></div>}
          {visitedDesks.map((item) => <div className={classes.body} key={`${item.kind}:${item.project}`} hidden={desk !== item.kind || projectId !== item.project}>
            {item.kind === 'student' ? <StudentDesk project={item.project} /> : <ResearchDesk project={item.project} />}
          </div>)}
          </main>
        </Panel>
        {sideColumn && <>
        <Separator className={`${classes.divider} ${classes.dividerRail}`} aria-label="Resize the side panel" />
        <Panel id="right" defaultSize="365px" minSize="300px" maxSize="640px" groupResizeBehavior="preserve-pixel-size">
          <aside ref={sideRef} className={classes.right} aria-label="Side panel">
              {sideContent}
            {rail}
          </aside>
        </Panel>
        </>}
        </PanelGroup>
        {!sideColumn && <aside ref={sideRef} className={classes.right} aria-label="Side panel">
          {sideOpen && <div className={classes.drawer} data-drawer="true">{sideContent}</div>}
          {rail}
        </aside>}
      </div>

      {notice && <div className={classes.actionNotice} role="alert">{notice}</div>}
      <footer className={classes.status} role="contentinfo">
        {demo && <Badge size="xs" variant="light" color="yellow" radius="sm">Demo data</Badge>}
        {workspace.sample && <span>Sample data</span>}
        {(localNotice || draftNotice || (current && modelStatus[current.id])) && <Text span size="xs" fw={600} className={classes.needs} role="status">{localNotice ?? draftNotice ?? (current && modelStatus[current.id])}</Text>}
        {draftsBlocked && <Button type="button" size="compact-sm" variant="default" onClick={retryDrafts}>Retry draft storage</Button>}
        {desk === 'developer' && current?.branch && <UnstyledButton className={`${classes.statusItem} ${classes.statusBranch}`} aria-label={`Branch ${current.branch}`} onClick={() => showPanel('history')}>
          <GitBranch size={13} aria-hidden="true" /> <span className={classes.branchName}>{current.branch}</span></UnstyledButton>}
        {current?.where && <span aria-label={`Runs in ${current.where}`}>{current.where}</span>}
        {lineCounts && <UnstyledButton className={classes.statusItem} aria-label={`${counted(lineCounts.added + lineCounts.removed, 'line')} changed`} onClick={() => { setView('changes'); setMainMode('task'); }}>
          {counted(lineCounts.added + lineCounts.removed, 'line')} changed</UnstyledButton>}
        <span className={classes.statusR}>
          {needs > 0 && <span className={classes.needs}><Bell size={13} aria-hidden="true" /> {needs} needs you</span>}
          <span>{running} running</span>
          {chatNow?.contextPercent != null && <UnstyledButton className={classes.statusItem} aria-label={`Context ${chatNow.contextPercent}%`} onClick={() => showPanel('context')}>Context {chatNow.contextPercent}%</UnstyledButton>}
          {workspace.spendToday && <UnstyledButton className={classes.statusItem} aria-label={`Spend today ${workspace.spendToday}`} onClick={() => showPanel('usage')}>Today {workspace.spendToday}</UnstyledButton>}
        </span>
      </footer>
      {popups.length > 0 && overlay === null && !(onBoard && sideOpen) && (
        <div className="c-popup" role="dialog" aria-modal="false" aria-label="A decision for you">
          <DecisionCard key={popups[0].key} item={popups[0].item} who={popups[0].who} team={popups[0].teamName} headingLevel={2}
            position={popups.length > 1 ? `1 of ${popups.length}` : undefined}
            onAnswer={popups[0].answer} pending={popups[0].pending}
            onLater={() => setLater((s) => new Set(s).add(popups[0].key))} />
        </div>
      )}
      {toasts.length > 0 && overlay === null && !onBoard && (
        <div className="c-toasts" role="region" aria-label="Notifications">
          {toasts.map((x) => (
            <div key={x.id} className="c-toast" role="status">
              <span className="c-toast-icon" aria-hidden="true"><Bell size={15} /></span>
              <div className="c-toast-body">
                <b>{x.title} needs you</b>
                {x.note && <p>{x.note}</p>}
                <div className="c-toast-acts">
                  <Button variant="filled" type="button" onClick={() => { dropToast(x.id); openTask(x.id); }}>Open</Button>
                  <Button variant="default" type="button" onClick={() => dropToast(x.id)}>Later</Button>
                </div>
              </div>
              <button type="button" className="c-ib c-toast-x" aria-label="Dismiss" onClick={() => dropToast(x.id)}><X size={14} aria-hidden="true" /></button>
            </div>
          ))}
        </div>
      )}

      {overlay === 'palette' && (
        <Dialog label="Command menu" onClose={() => setOverlay(null)} bare>
          <input className="c-field c-palette-input" aria-label="Search files, tasks and commands" value={query} placeholder="Type a task, file, command or setting…"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setCursor((c) => Math.min(c + 1, shown.length - 1)); }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setCursor((c) => Math.max(c - 1, 0)); }
              else if (e.key === 'Enter' && shown[cursor]) { e.preventDefault(); setOverlay(null); shown[cursor].run(); }
            }} />
          <ul className="c-palette-list c-palette-results" role="listbox" aria-label="Results">
            {paletteGroups.map((g) => {
              const rows = shown.filter((c) => c.group === g);
              const failed = g === 'Files' && paletteFiles.error;
              if (!rows.length && !failed) return null;
              return (
                <li key={g} role="group" aria-label={g}>
                  <span className="c-palette-group">{g}</span>
                  <ul role="none" className="c-palette-list">
                    {rows.map((c) => {
                      const i = shown.indexOf(c);
                      return (
                        <li key={c.id} role="option" aria-selected={i === cursor} className="c-palette-item" onMouseDown={(e) => { e.preventDefault(); setOverlay(null); c.run(); }}>
                          <span className="c-palette-label">{c.label}{c.hint && <small className="c-meta">{c.hint}</small>}</span>
                          {c.keys && <Kbd>{c.keys}</Kbd>}
                        </li>
                      );
                    })}
                    {failed && <li role="none" className="c-meta c-palette-none">Files could not be searched: {paletteFiles.error}</li>}
                  </ul>
                </li>
              );
            })}
            {shown.length === 0 && !paletteFiles.error && <li role="none" className="c-meta c-palette-none">No match</li>}
          </ul>
          <div className="c-palette-foot">
            <span><Kbd>↑↓</Kbd> move</span><span><Kbd>↵</Kbd> open</span><span><Kbd>Esc</Kbd> close</span>
            <span className="c-palette-count">{shown.length} {shown.length === 1 ? 'item' : 'items'}</span>
          </div>
        </Dialog>
      )}

      {overlay === 'newtask' && (
        // Plan 3.10 is split (Manager decision, 7 Dec; the spec overrides the plan): spec [1]/[22] make the chats home the
        // place a solo chat starts, so the solo run choices (where it runs, when it finishes, two models) are the home's
        // Run options row. This sheet, Ctrl K → Add a task to a team, keeps the prototype newTask() frame only: the prompt
        // on the left, Run on the right with Model and Permissions for On its own, Start task (Ctrl Enter) at the foot. The
        // team path sends add_task {title, sourceRef} and nothing more: the manager assigns lane, model and permissions.
        <Dialog label="New task" nt onClose={() => setOverlay(null)}>
          <div className="c-nt">
            <div className="c-nt-l">
              <label className="c-label" htmlFor="c-newtask-text">What should the agent do?</label>
              <textarea id="c-newtask-text" className="c-field c-newtask-text" value={taskText} onChange={(e) => setTaskText(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && taskText.trim() && !taskBusy) { e.preventDefault(); void startTask(); } }} />
            </div>
            <div className="c-nt-r">
              {/* On its own it is a solo project run; in a team it joins the team's backlog for the manager to assign. */}
              {shownTeam && <Segmented label="Run" value={taskWhere} onChange={setTaskWhere}
                options={[{ value: 'solo', label: 'On its own' }, { value: 'team', label: `In ${shownTeam.name}` }]} />}
              {(taskWhere === 'solo' || !shownTeam) && <>
                <ModelPicker models={piModels} names={team?.modelNames} problem={team?.modelsProblem} pick={pick} onPick={setTaskPick} />
                {pick && team?.modelsProblem && <p className="c-meta" role="note">{modelProblemForPick(team.modelsProblem, pick)}</p>}
                <Segmented label="Permissions" value={chatMode} onChange={setChatMode} options={CHAT_MODES} disabled={!routes.chatModes}
                  describedBy={routes.chatModes ? undefined : 'c-nt-mode-why'} />
                {!routes.chatModes && <p id="c-nt-mode-why" className="c-meta">The engine does not take a task&apos;s mode yet, so it runs as your project is set up.</p>}
              </>}
            </div>
          </div>
          <div className="c-sheet-foot">
            {taskError && <p className="c-meta" role="alert">{taskError}</p>}
            <Button variant="default" type="button" onClick={() => { setTaskText(''); setTaskError(null); setTaskWhere('solo'); setOverlay(null); }}>Discard</Button>
            <Button variant="filled" type="button" disabled={!taskText.trim() || taskBusy} aria-keyshortcuts="Control+Enter" onClick={() => void startTask()}>
              {taskBusy ? 'Starting…' : <>Start task <span aria-hidden="true"><Kbd>Ctrl ↵</Kbd></span></>}</Button>
          </div>
        </Dialog>
      )}


      {(overlay === 'newteam' || overlay === 'teamsettings') && team && (
        <TeamWizard mode={overlay === 'newteam' ? 'create' : 'edit'} team={overlay === 'teamsettings' ? shownTeam ?? undefined : undefined}
          templates={team.templates} models={team.models} modelNames={team.modelNames} modelsProblem={team.modelsProblem} worktreeAvailable={client?.worktreeCapability && projects?.current ? worktreeCheckedProject === projects.current ? worktreeAvailable ?? null : null : undefined} worktreeNested={worktreeNested} onClose={() => setOverlay(null)}
          dispatch={overlay === 'newteam' ? async (command) => {
            const made = await sendTeam(null)(command);
            if (made) { setTeamId(made); setLaneId(null); }
          } : sendTeam(shownTeam?.id ?? null)} />
      )}

      {overlay === 'addproject' && projects && (
        <Dialog label="Add project" onClose={() => setOverlay(null)}>
          <AddProjectForm onCancel={() => setOverlay(null)} onAdded={(id) => { setOverlay(null); projects.added(id); }} />
        </Dialog>
      )}

      {overlay === 'projects' && projects && (
        <TeamMenu label="Projects" anchor={chip.current} onClose={() => setOverlay(null)} items={[
          ...projects.list.map((p) => ({ label: p.name, sub: p.id === projects.current ? '✓ Open' : undefined, onSelect: () => { if (p.id !== projects.current) projects.pick(p.id); } })),
          ...(projects.list.length ? ['-' as const] : []),
          { label: 'Add project…', onSelect: () => setOverlay('addproject') },
        ]} />
      )}

      {overlay === 'settings' && (
        <Dialog label="Settings" onClose={() => setOverlay(null)} wide>
          <CalmSettings theme={theme} onTheme={chooseTheme} initialProject={projectId} initial={settingsSection} onClose={() => setOverlay(null)} />
        </Dialog>
      )}
    </Box>
  );
}

// Shown after a model change in an open chat; gone once that next message is sent or another chat opens.
const MODEL_NOTE = 'The new model answers from the next message.';
const PICK_KEY = 'tiller.model-pick.v1';
/** The model saved by the last choice, or null when there is none or it cannot be read. */
function readPick(): RunPick | null {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(PICK_KEY) ?? 'null');
    if (!saved || typeof saved !== 'object') return null;
    const { provider, id } = saved as { provider?: unknown; id?: unknown };
    return typeof provider === 'string' && provider && (id === null || typeof id === 'string') ? { provider, id } : null;
  } catch { return null; }
}

/** An open chat's name. A chat of its own can be renamed in place: Enter saves, Escape keeps the name. */
function ChatTitle({ title, className, onRename }: { title: string; className?: string; onRename?: (title: string) => Done }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    const next = (draft ?? '').trim();
    if (!next || next === title) { setDraft(null); setProblem(null); return; }
    if (next.length > 100) { setProblem('Use at most 100 characters.'); return; }
    setBusy(true); setProblem(null);
    try { await onRename!(next); setDraft(null); }
    catch (err) { setProblem(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); }
  };
  if (draft !== null) {
    return <div className={className}>
      <TextInput aria-label="Chat name" value={draft} autoFocus disabled={busy} maxLength={100} error={problem}
        onChange={(event) => setDraft(event.currentTarget.value)} onBlur={() => { if (!busy) void save(); }}
        onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void save(); } else if (event.key === 'Escape') { setDraft(null); setProblem(null); } }} />
    </div>;
  }
  return <Group gap={6} wrap="nowrap" className={classes.titleRow}>
    <Title order={1} className={className}>{title}</Title>
    {onRename && <Tooltip label="Rename chat" openDelay={300}><ActionIcon variant="subtle" color="gray" aria-label="Rename chat" onClick={() => setDraft(title)}><Pencil size={16} aria-hidden="true" /></ActionIcon></Tooltip>}
  </Group>;
}
