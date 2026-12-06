'use client';

import {roleFor,workspaceDefinitions,workspaceRoles} from './workbench-appearance/workspace-definitions';
import {WorkspaceRolePicker} from './workbench-appearance';
import {DeveloperChecks} from './developer-checks';
import {ProjectNotebook} from './project-notebook';
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { Avatar, Badge, Box, Button, Callout, Code, DropdownMenu, Flex, Grid, Heading, IconButton, Kbd, ScrollArea, Separator, Switch, Tabs, Text, TextArea, TextField, Theme, VisuallyHidden } from '@radix-ui/themes';
import { Activity, CalendarClock, AlertCircle, Archive, ArrowLeft, ArrowUp, Bookmark, Boxes, Cable, ChevronDown, ChevronRight, Circle, Command as CommandIcon, Files, FolderCog, Folders, GitBranch, GitFork, HardDrive, LibraryBig, History, ListCollapse, MessageSquare, Palette as PaletteIcon, PanelLeft, PanelRight, Paperclip, Pause, Pin, Play, Plug, Plus, RefreshCw, Search, Settings, Terminal, Trash2, Users, X } from 'lucide-react';
import { Group, Panel, Separator as PanelSeparator, usePanelRef } from 'react-resizable-panels';
import { FormattedMarkdown, PreviewImage } from './markdown';
import { IntegrationRecordPreview, IntegrationsHub } from './integrations';
import { SettingsWorkspace } from './settings-workspace';
import { PiResourcePicker, usePiCommandOptions } from './pi-runtime-settings';
import { PiSessionHistory } from './pi-session-history';
import { PiRetryNotice, RunPiRetry, type PiRetry } from './pi-retry';
import { Connectors, ConnectorApprovals, ConnectorHistory } from './connectors';
import { FileTree } from './file-tree';
import { FileSource } from './file-source';
import { repeatedReports } from './scheduled-reports';
import { WorkspaceOperations } from './workspace-operations';
import {SessionOriginContext} from './session-origin';
import {CommandCenter} from './command-center';
import { classicEntry } from './calm/home';
import { DecisionQueue } from './decision-queue';
import { BackgroundTasks } from './background-tasks';
import { ListChecks } from 'lucide-react';
import { SessionSchedules } from './session-schedules';
import {NativeEntries,NativeControls,useNativeSessions} from './native-sessions';
import { SessionDirectory, SessionExchangeCard, SessionOverview } from './session-directory';
import { WorkspaceTabs, tabId, tabPanelId, type WorkspaceTabKind } from './workspace-tabs';
import { attentionRuns, RunQueue } from './run-queue';
import { RunEvidencePanel } from './run-evidence';
import { ReferencePreview, attachableImage, type ReferenceTarget } from './reference-preview';
import { FileEditor, type EditorFile, type EditorTab } from './file-editor';
import { ChatActions, RenameChat, type ChatAction } from './chat-actions';
import { PlanApproval, SavedReplies, proposalFor } from './plan-approval';
import { ProjectRunDialog, type ProjectRunInput } from './project-run';
import { ProjectManager } from './project-manager';
import { WorkspaceBackup } from './workspace-backup';
import { RunActivity } from './run-activity';
import { RunChanges } from './run-changes';
import { RunHandoff } from './run-handoff';
import { ManageCheckoutButton } from './checkout-storage';
import { TerminalSessions } from './terminal-sessions';
import { ChatContextMeter, RunContextMeter } from './context-meter';
import { ChatInputPreview } from './chat-input-preview';
import { RunPreparedInputs } from './run-prepared-inputs';
import { PiContextInspector } from './pi-context-inspector';
import { applyWorkspaceFeed, workspaceResponseIsCurrent, type WorkspaceCursor, type WorkspaceFeed } from './workspace-sync';
import { ChatSearch, FileSearch } from './workspace-search';
import {
  Appearance, Choice, CloseControl, Connections, Dialog, Empty, Glyph, Palette, ProjectSettings, ProviderPicker, RunStatus,
  defaults, deliveryChoices, isIntegrationReference, isProjectReference, referenceLabel, referencePath, request, resumable, running, type Chat, type ConnectionStatus, type IntegrationReference, type Login, type Mode,
  type PaletteEntry, type Preferences, type ProjectReference, type ReviewedReference, type Provider, type DeliveryMode, type Run, type View, type Workspace,
} from './workspace';

function movePaneFocus(event:KeyboardEvent) {
  if(event.key!=='F6'||event.defaultPrevented||event.altKey||event.ctrlKey||event.metaKey||event.isComposing)return;
  const overlays=document.querySelectorAll<HTMLElement>('[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]');
  if(Array.from(overlays).some(overlay=>overlay.getClientRects().length>0))return;
  const panes=Array.from(document.querySelectorAll<HTMLElement>('[data-tiller-pane]'))
    .filter(pane=>pane.getClientRects().length>0&&pane.clientHeight>0&&pane.clientWidth>0);
  if(!panes.length)return;
  const focused=document.activeElement?.closest<HTMLElement>('[data-tiller-pane]');
  const current=focused?panes.indexOf(focused):-1;
  const direction=event.shiftKey?-1:1;
  const next=current<0?(event.shiftKey?panes.at(-1):panes[0]):panes[(current+direction+panes.length)%panes.length];
  event.preventDefault();
  event.stopPropagation();
  next?.focus({preventScroll:true});
}

type Sidebar = 'Chats' | 'Runs' | 'Files';
type SessionSection = 'command-center' | 'stop-all' | 'session-directory' | 'run-directory' | 'inbox' | 'continuity' | 'artifacts' | 'outbox';
type Modal = 'appearance' | 'connections' | 'project-new' | 'project-edit' | 'project-manager' | 'workspace-backup' | 'commands' | 'find' | 'reference' | 'saved' | 'project-run' | 'run-queue' | 'run-destination' | 'session-overview' | 'session-schedules' | 'background-tasks' | 'chat-search' | 'file-search';
type ChatInput = {text:string;chat_model:Provider;run_model:Provider;auto:boolean;manual:boolean;references:ProjectReference[];mode:Mode;review_model?:Provider;request_id?:string;delivery?:DeliveryMode};
type PiPendingInput = {steering:number;follow_up:number};
type ChatSubmissionIntent = {requestId:string;input:string};

function newChatRequestId(){
  return Array.from(crypto.getRandomValues(new Uint32Array(4)),word=>word.toString(16).padStart(8,'0')).join('');
}

type ChatSubmission = {runId?:string;needsProject?:boolean;task?:string};
type PendingProjectTask = {task:string;model:Provider;sourceChatId:string;sourceText:string};

const pdfFile=/\.pdf$/i;
const imageFile=/\.(png|jpe?g|gif|webp|avif|svg|bmp|ico)$/i;
const emptyReferences:ProjectReference[]=[];
function projectReference(document:string, link:string) {
  try {
    const origin='https://project.invalid';
    const base=origin+'/'+document.split('/').map(encodeURIComponent).join('/');
    const target=new URL(link,base);
    if(target.origin===origin)return {path:decodeURIComponent(target.pathname.slice(1)),hash:target.hash};
  } catch { /* An invalid reference is unavailable in the viewer. */ }
}

export default function Tiller() {
  const [state,setState]=useState<Workspace>({chats:[],runs:[],projects:[]});
  const workspaceFeed=useRef<{cursor:WorkspaceCursor;workspace:Workspace}|undefined>(undefined);
  const workspaceContact=useRef({issued:0,latestSuccess:0});
  const [prefs,setPrefs]=useState(defaults);
  const workspaceRole=roleFor(prefs.workspaceRole);
  const [chooseRole,setChooseRole]=useState(false);
  const [hydrated,setHydrated]=useState(false);
  const classicLink=useRef<ReturnType<typeof classicEntry>>({});
  const [remembered,setRemembered]=useState(false);
  const [projectId,setProjectId]=useState('');
  const [roleDesk,setRoleDesk]=useState(false);
  const [selected,setSelected]=useState<string>();
  const currentSelection=useRef(selected);
  useEffect(()=>{currentSelection.current=selected;},[selected]);
  const [tabs,setTabs]=useState<string[]>([]);
  const [closedTabs,setClosedTabs]=useState<string[]>([]);
  const [showArchived,setShowArchived]=useState(false);
  const archiveDisclosure=useRef<HTMLButtonElement>(null);
  const [archiveAnnouncement,setArchiveAnnouncement]=useState('');
  const [renameId,setRenameId]=useState<string>();
  const [approvalId,setApprovalId]=useState<string>();
  const [messageTarget,setMessageTarget]=useState<{id:string;index:number}>();
  const [replyAction,setReplyAction]=useState(false);
  const [runId,setRunId]=useState<string>();
  const [narrow,setNarrow]=useState(false);
  const [narrowPane,setNarrowPane]=useState<'sidebar'|'inspector'>();
  useEffect(()=>{const query=window.matchMedia('(max-width: 750px)');const apply=()=>{setNarrow(query.matches);if(!query.matches)setNarrowPane(undefined)};apply();query.addEventListener('change',apply);return()=>query.removeEventListener('change',apply)},[]);
  const [sidebar,setSidebar]=useState<Sidebar>('Chats');
  const [filter,setFilter]=useState('');
  const [runFilter,setRunFilter]=useState<'All runs'|'In progress'|'Ready to apply'>('All runs');
  const [decisionRequest,setDecisionRequest]=useState(0);
  const [modal,setModal]=useState<Modal>();
  const [queueView,setQueueView]=useState<'queue'|'attention'>('queue');
  const [toolPanel,setToolPanel]=useState<false|'integrations'|'connectors'|'settings'|SessionSection>(false);
  const [inspector,setInspector]=useState<View>('Run');
  const [status,setStatus]=useState<ConnectionStatus>();
  const [login,setLogin]=useState<{provider:Provider;progress:Login}>();
  const [problem,setProblem]=useState('');
  const [pendingProjectTask,setPendingProjectTask]=useState<PendingProjectTask>();
  const [liveReply,setLiveReply]=useState<{chatId:string;text:string;activity?:string;retry?:PiRetry;steering:boolean;pending?:PiPendingInput}>();
  const [drafts,setDrafts]=useState<Record<string,string>>({});
  const [piPicker,setPiPicker]=useState(false);
  const [piCommandIndex,setPiCommandIndex]=useState(-1);
  const [dismissedCommand,setDismissedCommand]=useState('');
  const [piHistory,setPiHistory]=useState(false);
  const [attachments,setAttachments]=useState<Record<string,ProjectReference[]>>({});
  const [runRecords,setRunRecords]=useState<Record<string,IntegrationReference[]>>({});
  const [inspectedRecord,setInspectedRecord]=useState<IntegrationReference>();
  const [referenceTarget,setReferenceTarget]=useState<ReferenceTarget>();
  const [sentExcerpt,setSentExcerpt]=useState<string>();
  const [sentImage,setSentImage]=useState<{path:string;version:string;url?:string;error?:string}>();
  const [contextPreviewId,setContextPreviewId]=useState<string>();
  const [approvalHistoryChat,setApprovalHistoryChat]=useState<string>();
  const [queued,setQueued]=useState<Record<string,ChatInput>>({});
  const [queueErrors,setQueueErrors]=useState<Record<string,string>>({});
  const [releasedQueue,setReleasedQueue]=useState<Record<string,boolean>>({});
  const [chatModels,setChatModels]=useState<Record<string,Provider>>({});
  const [runModels,setRunModels]=useState<Record<string,Provider>>({});
  const [modes,setModes]=useState<Record<string,Mode>>({});
  const [auto,setAuto]=useState<Record<string,boolean>>({});
  const [resumeChoice,setResumeChoice]=useState<{id:string;current:Provider;selected:Provider}>();
  const [submitting,setSubmitting]=useState(false);
  const [files,setFiles]=useState<string[]>([]);
  const [fileListRevision,setFileListRevision]=useState(0);
  const [loadingFiles,setLoadingFiles]=useState(false);
  const fileNavigation=useRef(0);
  const [expandedFolders,setExpandedFolders]=useState<Record<string,ReadonlySet<string>>>({});
  const [preview,setPreview]=useState<{path:string;text:string;runId?:string;line?:number}>();
  const [editorTabs,setEditorTabs]=useState<EditorTab[]>([]);
  const [editorId,setEditorId]=useState<string>();
  const [discardEditor,setDiscardEditor]=useState<EditorTab>();
  const [openingEditor,setOpeningEditor]=useState(false);
  const [viewSource,setViewSource]=useState(false);
  const [previewWrap,setPreviewWrap]=useState<boolean>();
  const [cmd,setCmd]=useState('');
  const [runDraft,setRunDraft]=useState<Record<string,string>>({});
  const [commandBusy,setCommandBusy]=useState(false);
  const [terminal,setTerminal]=useState<Record<string,string>>({});
  const [terminalScope,setTerminalScope]=useState<'Project'|'Run checkout'>('Project');
  const [dockTab,setDockTab]=useState<'Terminal'|'Shell'|'Output'>('Shell');
  const terminalSelection=useRef(new Map<string,string>());
  const [layoutRevision,setLayoutRevision]=useState(0);
  const [handoffRevision,setHandoffRevision]=useState(0);
  const bottom=useRef<HTMLDivElement>(null);
  const composer=useRef<HTMLTextAreaElement>(null);
  const previewMatch=useRef<HTMLElement>(null);
  const stickToLatest=useRef(true);
  const submittingQueued=useRef(new Set<string>());
  const chatSubmissions=useRef(new Map<string,ChatSubmissionIntent>());
  const connectorAnnouncementNonces=useRef(new Set<string>());
  const sidebarRef=usePanelRef();
  const inspectorRef=usePanelRef();
  const terminalRef=usePanelRef();

  const nativeApp=remembered&&window.location.protocol==='tiller:';
  const project=state.projects.find((entry)=>entry.id===projectId);
  const projectEditors=editorTabs.filter(tab=>tab.projectId===projectId);
  const activeEditor=projectEditors.find(tab=>tab.id===editorId);
  const scopedChats=state.chats.filter((entry)=>(entry.project_id||'')===projectId);
  const chat=scopedChats.find((entry)=>entry.id===selected);
  const managed=useNativeSessions(nativeApp?(project?.id||"no-project"):undefined,chat?.id);
  const terminalOwns=managed.view?.owner?.surface==='terminal';
  const liveInputReady=!!chat&&liveReply?.chatId===chat.id&&liveReply.steering;
  const usePiBusyInput=nativeApp||liveInputReady;
  const liveSubmission=useRef(false);
  const [expandedSchedules,setExpandedSchedules]=useState('');
  const scheduleGroups=repeatedReports(chat?.messages||[]);
  const piCommandDraft=chat?drafts[chat.id]||'':'';
  const piCommandOptions=usePiCommandOptions(nativeApp&&chat&&!chat.archived&&project&&!project.archived?project.id:undefined,piCommandDraft);
  const piCommandsVisible=!!piCommandOptions.length&&dismissedCommand!==piCommandDraft;
  function choosePiCommand(command:string){
    if(!chat)return;
    setDrafts(current=>({...current,[chat.id]:`${command} `}));
    setPiCommandIndex(-1);
    requestAnimationFrame(()=>composer.current?.focus());
  }

  const renameTarget=state.chats.find((entry)=>entry.id===renameId);
  const activeChats=scopedChats.filter((entry)=>!entry.archived);
  const archivedChats=scopedChats.filter((entry)=>entry.archived);
  const lastClosed=closedTabs.map((id)=>state.chats.find((entry)=>entry.id===id&&!entry.archived&&!tabs.includes(id))).find((entry)=>entry!==undefined);
  const scopedRuns=state.runs.filter((entry)=>(entry.project_id||'')===projectId);
  const run=scopedRuns.find((entry)=>entry.id===runId);
  const runChat=run&&state.chats.find(entry=>entry.id===run.chat_id);
  const resumeModel=run&&resumeChoice?.id===run.id&&resumeChoice.current===run.model?resumeChoice.selected:run?.model;
  const historicalRun=run?.status==='Imported';
  const inspectorPlan=run&&(run.source_plan||historicalRun?run.plan:proposalFor(run));
  const approval=scopedRuns.find((entry)=>entry.id===approvalId);
  const linkedBuilds=new Map(scopedRuns.filter((entry)=>entry.source_plan).map((entry)=>[entry.source_plan,entry]));
  const model=chat?(chatModels[chat.id]||chat.model):prefs.model;
  const check=project?project.check:'node --test calendar.test.mjs';
  const defaultRunProvider=prefs.runProvider==='Chat'?model:prefs.runProvider;
  const defaultRunMode=chat?modes[chat.id]||prefs.runMode:prefs.runMode;
  const recordedTest=run?.verification_plan?.test??run?.test_command;
  const markdownFile=preview && /\.(md|markdown|mdown|mkd)$/i.test(preview.path);

  const updatePrefs=useCallback((next:Partial<Preferences>)=>setPrefs((old)=>({...old,...next})),[]);
  const showProblem=(error:unknown)=>setProblem(error instanceof Error?error.message:String(error));
  const refresh=useCallback(async(wait_ms=0,signal?:AbortSignal)=>{
    const base=workspaceFeed.current;
    const contact=workspaceContact.current;
    const attempt=++contact.issued;
    try {
      const result=await request<WorkspaceFeed>('workspace/changes',{cursor:base?.cursor,wait_ms},undefined,signal);
      if(signal?.aborted)return false;
      const displayed=workspaceFeed.current;
      if(workspaceResponseIsCurrent(base?.cursor,displayed?.cursor,result.cursor)){
        let next;
        try{next=applyWorkspaceFeed(base?.workspace,result);}
        catch(error){workspaceFeed.current=undefined;throw error;}
        workspaceFeed.current={cursor:result.cursor,workspace:next};
        if(next!==displayed?.workspace)setState(next);
      }
      contact.latestSuccess=Math.max(contact.latestSuccess,attempt);
      setProblem((old)=>old==='Local runner is unavailable.'?'':old);
      return true;
    } catch {
      if(!signal?.aborted&&attempt>contact.latestSuccess)setProblem('Local runner is unavailable.');
      return false;
    }
  },[]);
  const refreshConnections=useCallback(async()=>{
    try {setStatus(await request<ConnectionStatus>('connections'));}
    catch {setProblem('Could not check subscription connections.');}
  },[]);

  useEffect(()=>{
    try {
      const saved=JSON.parse(localStorage.getItem('tiller.layout')||'null');
      if(!saved&&!localStorage.getItem('tiller.selection'))setChooseRole(true);
      if(saved)setPrefs({...defaults,...saved,accent:['grass','bronze','brown','blue'].includes(saved.accent)?saved.accent:defaults.accent});
      const selection=JSON.parse(localStorage.getItem('tiller.selection')||'null');
      if(selection){
        setProjectId(selection.project||'');setSelected(selection.chat);setTabs(selection.tabs||[]);setClosedTabs(selection.closedTabs||[]);
        setRunId(selection.run);setChatModels(selection.chatModels||{});setRunModels(selection.runModels||{});
        setModes(selection.modes||{});setAuto(selection.auto||{});
      }
    } catch { /* Default layout remains usable when browser storage is unavailable. */ }
    // A link from Calm (/classic?panel=…, ?role=…, ?add=project) opens that surface.
    classicLink.current=classicEntry(window.location.search);
    if(classicLink.current.panel)setToolPanel(classicLink.current.panel);
    if(classicLink.current.addProject){setChooseRole(false);setModal('project-new');}
    setHydrated(true);
    try {
      const saved=JSON.parse(localStorage.getItem('tiller.drafts')||'{}');
      setDrafts(Object.fromEntries(Object.entries(saved.text||{}).filter((entry):entry is [string,string]=>typeof entry[1]==='string')));
      setAttachments(Object.fromEntries(Object.entries(saved.files||{}).filter((entry):entry is [string,ProjectReference[]]=>Array.isArray(entry[1])&&entry[1].every(isProjectReference))));
      setRunRecords(Object.fromEntries(Object.entries(saved.runRecords||{}).filter((entry):entry is [string,IntegrationReference[]]=>Array.isArray(entry[1])&&entry[1].every(isIntegrationReference))));
      setQueued(Object.fromEntries(Object.entries(saved.queue||{}).filter((entry):entry is [string,ChatInput]=>
        !!entry[1]&&typeof entry[1]==='object'&&'text' in entry[1]&&typeof entry[1].text==='string')));
    } catch { /* Invalid stored drafts are ignored. */ }
    setRemembered(true);
    const controller=new AbortController();
    let timer:number|undefined;
    async function watchWorkspace(){
      const ready=await refresh(12000,controller.signal);
      if(!controller.signal.aborted)timer=window.setTimeout(()=>void watchWorkspace(),ready?0:1200);
    }
    void watchWorkspace();void refreshConnections();
    return ()=>{controller.abort();if(timer!==undefined)window.clearTimeout(timer);};
  },[refresh,refreshConnections]);

  useEffect(()=>{
    if(!remembered)return;
    document.documentElement.dataset.tillerMenuSpacing=prefs.menuSpacing;
    try {
      localStorage.setItem('tiller.layout',JSON.stringify(prefs));
      localStorage.setItem('tiller.selection',JSON.stringify({project:projectId,chat:selected,tabs,closedTabs,run:runId,chatModels,runModels,modes,auto}));
    } catch { /* Storage is optional for the interface. */ }
  },[prefs,projectId,selected,tabs,closedTabs,runId,chatModels,runModels,modes,auto,remembered]);

  useEffect(()=>{
    if(!remembered)return;
    try {
      localStorage.setItem('tiller.drafts',JSON.stringify({
        text:Object.fromEntries(Object.entries(drafts).filter(([,text])=>text)),
        files:Object.fromEntries(Object.entries(attachments).filter(([,paths])=>paths.length)),
        runRecords:Object.fromEntries(Object.entries(runRecords).filter(([,records])=>records.length)),
        queue:queued,
      }));
    } catch { /* Keep the current drafts usable when browser storage is full. */ }
  },[drafts,attachments,runRecords,queued,remembered]);

  function removeQueued(id:string,requestId:string|undefined){
    setQueued(previous=>previous[id]?.request_id===requestId
      ?Object.fromEntries(Object.entries(previous).filter(([chatId])=>chatId!==id))
      :previous);
    setReleasedQueue(previous=>({...previous,[id]:false}));
    setQueueErrors(previous=>({...previous,[id]:''}));
  }

  function editQueued(id:string,input:ChatInput){
    if(submittingQueued.current.has(id)||drafts[id]?.trim()||attachments[id]?.length)return;
    setDrafts(previous=>({...previous,[id]:input.text}));
    setAttachments(previous=>({...previous,[id]:input.references||[]}));
    setChatModels(previous=>({...previous,[id]:input.chat_model}));
    setRunModels(previous=>({...previous,[id]:input.run_model}));
    setModes(previous=>({...previous,[id]:input.mode}));
    setAuto(previous=>({...previous,[id]:input.auto}));
    removeQueued(id,input.request_id);
    requestAnimationFrame(()=>composer.current?.focus());
  }

  const drainQueued=useEffectEvent(()=>{
    for(const [id,input] of Object.entries(queued)){
      const entry=state.chats.find(chat=>chat.id===id);
      if(!entry)continue;
      if(input.request_id&&entry.messages.some(message=>message.request_id===input.request_id)){
        removeQueued(id,input.request_id);
        continue;
      }
      if(entry.busy||entry.archived||queueErrors[id]||submittingQueued.current.has(id))continue;
      if(entry.retry_message!==undefined&&!releasedQueue[id])continue;
      submittingQueued.current.add(id);
      void request<ChatSubmission>(`chats/${id}/messages`,input).then(reply=>{
        if(reply.needsProject)throw Error('Choose or add a project before starting this task. Edit the queued message to continue.');
        removeQueued(id,input.request_id);
        return refresh();
      }).catch(error=>setQueueErrors(previous=>({...previous,[id]:(error as Error).message})))
        .finally(()=>submittingQueued.current.delete(id));
    }
  });
  useEffect(()=>{drainQueued();},[queued,state.chats,queueErrors,releasedQueue]);

  useEffect(()=>{
    if(!login?.progress.pending)return;
    const provider=login.provider;
    const interval=setInterval(async()=>{
      try {
        const progress=await request<Login>('connect/'+provider);
        setLogin({provider,progress});
        if(progress.connected)void refreshConnections();
      } catch {setProblem('Could not read sign-in status.');}
    },700);
    return ()=>clearInterval(interval);
  },[login?.provider,login?.progress.pending,refreshConnections]);

  useEffect(()=>{
    if(!chat?.id||!chat.busy){setLiveReply(undefined);return;}
    const chatId=chat.id;
    let timer:number;
    let current=true;
    async function poll(){
      try {
        const reply=await request<{text:string|null;activity?:string;retry?:PiRetry|null;steering?:boolean;pending?:PiPendingInput|null}>(`chats/${chatId}/live`);
        const {text,activity,retry,steering,pending}=reply;
        if(current&&text!==null)setLiveReply(previous=>
          previous?.chatId===chatId&&previous.text===text&&previous.activity===activity&&previous.retry?.id===retry?.id&&previous.steering===!!steering
            &&previous.pending?.steering===pending?.steering&&previous.pending?.follow_up===pending?.follow_up
            ?previous:{chatId,text,activity,retry:retry??undefined,steering:!!steering,pending:pending??undefined});
      } catch { /* The ordinary workspace poll still delivers the final reply. */ }
      if(current)timer=window.setTimeout(poll,200);
    }
    void poll();
    return ()=>{current=false;window.clearTimeout(timer);};
  },[chat?.id,chat?.busy]);

  useEffect(()=>{
    stickToLatest.current=true;
    bottom.current?.scrollIntoView({block:'end'});
  },[chat?.id]);
  useEffect(()=>{
    if(stickToLatest.current)bottom.current?.scrollIntoView({block:'end'});
  },[chat?.messages.length,chat?.busy,liveReply]);
  useEffect(()=>{
    if(messageTarget?.id!==chat?.id||!messageTarget)return;
    document.getElementById('reply-'+messageTarget.id+'-'+messageTarget.index)?.scrollIntoView({block:'center'});
    setMessageTarget(undefined);
  },[chat?.id,messageTarget]);
  useEffect(()=>{
    if(preview?.line)previewMatch.current?.scrollIntoView({block:'center'});
  },[preview,viewSource]);


  useEffect(()=>{
    if(!projectId||(sidebar!=='Files'&&modal!=='find'&&modal!=='reference'))return;
    let current=true;
    setLoadingFiles(true);
    void request<{paths:string[]}>(`projects/${projectId}/files`)
      .then((result)=>{if(current)setFiles(result.paths);})
      .catch((error)=>{if(current)setProblem((error as Error).message);})
      .finally(()=>{if(current)setLoadingFiles(false);});
    return ()=>{current=false;};
  },[sidebar,modal,projectId,fileListRevision]);

  useEffect(()=>{
    function key(event:KeyboardEvent){
      if(event.defaultPrevented||(event.target instanceof Element&&event.target.closest('.tiller-shell-surface')))return;
      if(projectId&&(event.ctrlKey||event.metaKey)&&event.shiftKey&&event.key.toLowerCase()==='f'){
        event.preventDefault();
        setModal(previous=>previous??'file-search');
        return;
      }
      if((event.ctrlKey||event.metaKey)&&['k','p'].includes(event.key.toLowerCase())){
        event.preventDefault();
        setModal((old)=>old?undefined:event.key.toLowerCase()==='k'?'commands':'find');
      }
    }
    window.addEventListener('keydown',key);
    return ()=>window.removeEventListener('keydown',key);
  },[projectId]);

  function openSection(section:SessionSection){
    setModal(undefined);
    setNarrowPane(undefined);
    setToolPanel(section);
  }
  const inCenter=toolPanel==='command-center'||toolPanel==='stop-all';
  const inDirectory=toolPanel==='session-directory'||toolPanel==='run-directory'||toolPanel==='inbox'
    ||toolPanel==='continuity'||toolPanel==='artifacts'||toolPanel==='outbox';
  function openChat(entry:Chat){
    setNarrowPane(undefined);
    fileNavigation.current++;
    setEditorId(undefined);
    setToolPanel(false);
    if((entry.project_id||'')!==projectId){setProjectId(entry.project_id||'');setRunId(undefined);setFiles([]);}
    if(!entry.archived)setTabs((old)=>old.includes(entry.id)?old:[...old,entry.id]);
    setSelected(entry.id);setSidebar('Chats');if(entry.archived)setShowArchived(true);setPreview(undefined);
  }

  function switchRole(role:Preferences['workspaceRole']){
    const key='tiller.role.'+(projectId||'home')+'.';
    try{
      localStorage.setItem(key+prefs.workspaceRole,JSON.stringify({filter,sidebar,inspector:prefs.inspector,console:prefs.console,navWidth:prefs.navWidth,inspectWidth:prefs.inspectWidth,theme:prefs.theme,density:prefs.density,menuSpacing:prefs.menuSpacing}));
      localStorage.setItem(key+'default',role);
      const old=JSON.parse(localStorage.getItem(key+role)||'null');
      if(old){setFilter(old.filter||'');setSidebar(old.sidebar||'Chats');updatePrefs({workspaceRole:role,inspector:old.inspector,console:old.console,navWidth:old.navWidth,inspectWidth:old.inspectWidth,theme:old.theme,density:old.density,menuSpacing:old.menuSpacing});}
      else{setFilter('');updatePrefs({workspaceRole:role,inspector:roleFor(role).layout==='development',console:false,theme:roleFor(role).layout==='development'?'graphite':'light'});}
    }catch{updatePrefs({workspaceRole:role});}
    setRoleDesk(role!=='Developer');setChooseRole(false);
  }
  useEffect(()=>{function changeRole(e:KeyboardEvent){if(e.altKey&&e.shiftKey&&e.code==='KeyW'){e.preventDefault();const roles=workspaceRoles.map(r=>r.label);switchRole(roles[(roles.indexOf(prefs.workspaceRole)+1)%roles.length]);}}window.addEventListener('keydown',changeRole);return()=>window.removeEventListener('keydown',changeRole)});
  // The desk asked for by a Calm link switches only once the saved layout has loaded, so it is saved correctly.
  useEffect(()=>{const role=classicLink.current.role;if(hydrated&&role){classicLink.current={...classicLink.current,role:undefined};if(role!==prefs.workspaceRole||chooseRole)switchRole(role);}},[hydrated]);// eslint-disable-line react-hooks/exhaustive-deps
  function chooseProject(id:string){
    try{const role=localStorage.getItem('tiller.role.'+(id||'home')+'.default');if(role&&workspaceRoles.some(r=>r.label===role))updatePrefs({workspaceRole:role})}catch{}
    fileNavigation.current++;
    setEditorId(undefined);
    setToolPanel(false);setShowArchived(false);
    setProjectId(id);setSelected(undefined);setRunId(undefined);setPreview(undefined);setFilter('');setFiles([]);
    setSidebar('Chats');
  }

  async function newChat(initialDraft?:string,native_session?:string){
    const navigation=++fileNavigation.current;
    setPreview(undefined);
    setRoleDesk(false);
    setEditorId(undefined);
    setToolPanel(false);
    setProblem('');
    try {
      const {id}=await request<{id:string}>('chats',{project_id:projectId||undefined,model:prefs.model,native_session});
      if(initialDraft)setDrafts(old=>({...old,[id]:initialDraft}));
      setChatModels((old)=>({...old,[id]:prefs.model}));
      setTabs((old)=>old.includes(id)?old:[...old,id]);
      if(navigation===fileNavigation.current){setSelected(id);setSidebar('Chats');}
      await refresh();
    } catch(error){showProblem(error);}
  }

  function adjacentTab<T extends {id:string}>(items:T[],id:string){
    const position=items.findIndex(item=>item.id===id);
    return position<0?items[0]:items[position+1]??items[position-1];
  }

  function focusTab(kind:WorkspaceTabKind,id?:string){
    requestAnimationFrame(()=>{
      const tab=id?document.getElementById(tabId(kind,id)):null;
      (tab??document.querySelector<HTMLElement>('[aria-label="Open chats"] [aria-selected="true"]')
        ??document.querySelector<HTMLElement>('button[aria-label="Open new chat tab"]'))?.focus();
    });
  }

  function closeTab(id:string,remember=true){
    if(tabs.includes(id)&&remember)setClosedTabs((old)=>[id,...old.filter((entry)=>entry!==id)].slice(0,20));
    const neighbour=adjacentTab(openTabs,id);
    setTabs(old=>old.filter(tab=>tab!==id));
    setSelected(current=>current===id?neighbour?.id:current);
    if(currentSelection.current===id)setPreview(undefined);
    if(remember)focusTab('chat',neighbour?.id);
  }

  const [savingProvider,setSavingProvider]=useState(false);
  async function chooseChatProvider(id:string,provider:Provider){
    setSavingProvider(true);
    try {
      await request('chats/'+id,{action:'provider',provider});
      setChatModels(previous=>({...previous,[id]:provider}));
      await refresh();
    }catch(error){showProblem(error);}
    finally{setSavingProvider(false);}
  }

  function reopenChat(){
    if(!lastClosed)return;
    setClosedTabs((old)=>old.filter((id)=>id!==lastClosed.id));
    openChat(lastClosed);
  }

  async function updateChat(entry:Chat,action:ChatAction){
    const origin=document.activeElement;
    await request('chats/'+entry.id,action);
    await refresh();
    if(action.action==='archive'){
      const selectedChat=currentSelection.current===entry.id;
      if(action.archived)closeTab(entry.id,false);
      else if(selectedChat)setTabs((old)=>old.includes(entry.id)?old:[...old,entry.id]);
      const announce=()=>setArchiveAnnouncement(`${action.archived?'Archived':'Restored'} ${entry.title}.`);
      if(nativeApp)void fetch('/api/desktop/announce-chat-archive',{
        method:'POST',headers:{'x-tiller-desktop':'announce-chat-archive'},body:action.archived?'archive':'restore',
      }).then(response=>{if(!response.ok)announce();}).catch(announce);
      else announce();
      requestAnimationFrame(()=>{
        const focus=document.activeElement;
        if(focus&&focus!==document.body&&focus!==origin&&focus.getAttribute('data-chat-actions')!==entry.id)return;
        const target=action.archived?archiveDisclosure.current:
          document.getElementById(selectedChat?tabId('chat',entry.id):`tiller-chat-row-${encodeURIComponent(entry.id)}`);
        if(target)target.focus();
        else focusTab('chat');
      });
    }
  }

  function showChatActions(entry:Chat){
    return <ChatActions chat={entry} rename={()=>setRenameId(entry.id)} change={(action)=>{
      setProblem('');
      void updateChat(entry,action).catch(showProblem);
    }}/>;
  }

  function previewAttachment(path:string,start?:number,end?:number,replace?:number){
    if(!projectId||!chat||chat.archived)return;
    if(replace===undefined&&(attachments[chat.id]?.length||0)>=5)return;
    setReferenceTarget({projectId,chatId:chat.id,path,start,end,replace});
  }

  function attachFile(reference:ReviewedReference){
    if(!referenceTarget)return;
    const {chatId,replace}=referenceTarget;
    setAttachments(old=>{
      const current=old[chatId]||[];
      if(replace!==undefined)return {...old,[chatId]:current.map((item,index)=>index===replace?reference:item)};
      const duplicate=current.some(item=>!isIntegrationReference(item)&&referencePath(item)===reference.path
        &&(typeof item==='string'?reference.start_line===null:item.start_line===reference.start_line&&item.end_line===reference.end_line));
      return current.length===5||duplicate?old:{...old,[chatId]:[...current,reference]};
    });
    setReferenceTarget(undefined);
    setPreview(undefined);
    setEditorId(undefined);
    requestAnimationFrame(()=>composer.current?.focus());
  }

  function attachRecordToChat(id:string,reference:IntegrationReference){
    setAttachments(old=>{
      const current=old[id]||[];
      if(current.length>=5||current.some(item=>isIntegrationReference(item)&&item.version===reference.version))return old;
      return {...old,[id]:[...current,reference]};
    });
    setToolPanel(false);setEditorId(undefined);setPreview(undefined);
    requestAnimationFrame(()=>composer.current?.focus());
  }

  function attachRecordToRun(id:string,reference:IntegrationReference){
    setRunRecords(old=>{
      const current=old[id]||[];
      if(current.length>=5||current.some(item=>item.version===reference.version))return old;
      return {...old,[id]:[...current,reference]};
    });
    setModal('project-run');
  }

  async function openSentImage(chatId:string,reference:ReviewedReference){
    const {path,version}=reference;
    setSentImage({path,version});
    try{
      const asset=await request<{image_url:string}>('chats/'+encodeURIComponent(chatId)+'/image-reference?'+new URLSearchParams({version}));
      setSentImage(current=>current?.version===version?{path,version,url:asset.image_url}:current);
    }catch(error){
      setSentImage(current=>current?.version===version?{path,version,error:(error as Error).message}:current);
    }
  }

  function detachFile(index:number){
    if(chat)setAttachments(old=>({...old,[chat.id]:(old[chat.id]||[]).filter((_,item)=>item!==index)}));
  }

  async function connect(provider:Provider){
    setProblem('');
    try {const progress=await request<Login>('connect/'+provider,{});setLogin({provider,progress});if(progress.connected)void refreshConnections();}
    catch(error){showProblem(error);}
  }

  async function saveProject(path:string,check:string,setup:string,runtimes:Record<string,string>){
    const {id}=await request<{id:string}>('projects',{path,check:modal==='project-edit'?check:check.trim()||undefined,verification_setup:modal==='project-edit'?setup:setup.trim()||undefined,
      verification_runtimes:modal==='project-edit'||Object.keys(runtimes).length?runtimes:undefined});
    await refresh();
    if(id!==projectId)chooseProject(id);
    setModal(pendingProjectTask&&modal==='project-new'?'project-run':undefined);
  }

  function refreshHandoff(){
    setHandoffRevision(previous=>previous+1);
    void refresh();
  }

  function openRun(entry:Run,tab:View=proposalFor(entry)?'Plan':'Run'){
    if(narrow)setNarrowPane('inspector');
    setRunId(entry.id);setInspector(tab);updatePrefs({inspector:true});
  }

  async function handleReply(entry:Chat,index:number,action:'save'|'branch'){
    if(replyAction)return;
    setReplyAction(true);setProblem('');
    try {
      const result=await request<{chat?:Chat;saved?:boolean}>(`chats/${entry.id}/messages/${index}`,
        action==='branch'?{action}:{action,saved:!entry.messages[index].saved});
      await refresh();
      if(result.chat){
        const branch=result.chat;
        setRunId(undefined);
        openChat(branch);
      }
    } catch(error){showProblem(error);}
    finally{setReplyAction(false);}
  }

  const [nativeTarget,setNativeTarget]=useState<{session:string;entry:string}>();
  type OriginalEntry={entry:string;kind:string;role?:string;model?:string;tool?:string;calls:{name:string;path?:string}[];text:string};
  const [originalEntry,setOriginalEntry]=useState<OriginalEntry>();
  const [lookup,setLookup]=useState<{session:string;entry:string;project:string}>();
  useEffect(()=>{
    if(!lookup)return;
    const abort=new AbortController();
    request<OriginalEntry>('v1/projects/'+lookup.project+'/sessions/'+lookup.session+'?entry='+encodeURIComponent(lookup.entry),undefined,undefined,abort.signal)
      .then(row=>{if(!abort.signal.aborted)setOriginalEntry(row);})
      .catch(e=>{if(!abort.signal.aborted)showProblem(e);});
    return ()=>abort.abort();
  },[lookup]);
  useEffect(()=>{
    if(!nativeTarget || managed.view?.session!==nativeTarget.session)return;
    const element=document.getElementById('pi-entry-'+nativeTarget.entry);
    if(element){element.scrollIntoView({block:'center'});element.focus({preventScroll:true});}
    else setLookup({...nativeTarget,project:chat?.project_id||'no-project'});
    setNativeTarget(undefined);
  },[nativeTarget,managed.view]);
  function openOrigin(id:string,entry?:string){
    const source=state.chats.find(chat=>chat.id===id);
    if(source){setOriginalEntry(undefined);setLookup(undefined);openChat(source);if(entry)setNativeTarget({session:id,entry});}
  }
  function openReply(id:string,index:number){
    const entry=state.chats.find(chat=>chat.id===id);
    if(entry){openChat(entry);setMessageTarget({id,index});}
  }

  async function approvePlan(entry:Run,plan:string,provider:Provider){
    const {runId:newRun}=await request<{runId:string}>(`runs/${entry.id}/approve`,{
      plan,model:provider,review_model:prefs.review==='Off'?undefined:prefs.review,delivery:prefs.delivery,
    });
    setRunId(newRun);setInspector('Run');updatePrefs({inspector:true});
    await refresh();
  }

  async function startProjectRun(input:ProjectRunInput){
    const {runId:newRun,chatId}=await request<{runId:string;chatId:string}>(`projects/${projectId}/runs`,input);
    setRunRecords(previous=>({...previous,[projectId]:[]}));
    await refresh();
    setEditorId(undefined);setToolPanel(false);setPreview(undefined);
    setTabs(old=>old.includes(chatId)?old:[...old,chatId]);
    setSelected(chatId);setRunId(newRun);setInspector('Run');setSidebar('Runs');
    updatePrefs({sidebar:true,inspector:true});
    if(pendingProjectTask){
      const {sourceChatId,sourceText}=pendingProjectTask;
      setDrafts(old=>old[sourceChatId]?.trim()===sourceText?{...old,[sourceChatId]:''}:old);
      setPendingProjectTask(undefined);
    }
  }

  async function send(manual=false){
    if(!chat||terminalOwns||chat.archived||submitting||queued[chat.id]||manual&&chat.busy)return;
    const text=drafts[chat.id]?.trim();
    if(!text)return;
    const draft=drafts[chat.id];
    if(chat.busy&&usePiBusyInput){
      if(!liveInputReady){setProblem('Pi is not accepting live input yet. Your draft is still here.');return;}
      if(attachments[chat.id]?.length){setProblem('Remove attachments to steer this turn, or keep the draft for the next turn.');return;}
      await steerChat('steer');
      return;
    }
    if(!manual&&(!nativeApp||managed.items&&!managed.items.some(item=>item.id===chat.id))&&/^\/loop(?:\s|$)/.test(text)){
      const match=text.match(/^\/loop\s+(?:(dynamic)\s+)?(\d+)([smhd])\s+([\s\S]+)$/i);
      if(!match){setProblem('Use /loop 5m prompt or /loop dynamic 5m prompt.');return;}
      if(attachments[chat.id]?.length){setProblem('Remove attachments before creating a scheduled loop.');return;}
      const seconds=Number(match[2])*({s:1,m:60,h:3600,d:86400}[match[3].toLowerCase()]??0);
      setSubmitting(true);setProblem('');
      try{
        await request('chats/'+chat.id+'/schedules',{action:'create',cron:'@'+(match[1]?'dynamic':'every')+' '+seconds+'s',timezone:'UTC',recurring:true,expires_after_days:7,prompt:match[4].trim()});
        setDrafts(old=>({...old,[chat.id]:''}));setModal('session-schedules');
      }catch(e){showProblem(e);}finally{setSubmitting(false);}
      return;
    }
    const input:ChatInput={
      text,chat_model:model,run_model:runModels[chat.id]||defaultRunProvider,auto:auto[chat.id]??prefs.autoRun,manual,
      references:attachments[chat.id]||[],mode:defaultRunMode,review_model:prefs.review==='Off'?undefined:prefs.review,delivery:prefs.delivery,
    };
    if(chat.busy){
      const request_id=newChatRequestId();
      setQueued(previous=>({...previous,[chat.id]:{...input,request_id}}));
      setDrafts(previous=>({...previous,[chat.id]:''}));
      setAttachments(previous=>({...previous,[chat.id]:[]}));
      return;
    }
    const submissionKey='tiller.send.'+chat.id;
    if(nativeApp&&project&&!manual){
      input.request_id=rememberChatSubmission(submissionKey,input);
    }
    setSubmitting(true);setProblem('');
    try {
      const reply=await request<ChatSubmission>(`chats/${chat.id}/messages`,input);
      if(reply.needsProject&&reply.task){
        setPendingProjectTask({task:reply.task,model:input.run_model,sourceChatId:chat.id,sourceText:text});
        setModal('run-destination');
        return;
      }
      if(input.request_id) forgetChatSubmission(submissionKey);
      setDrafts(old=>old[chat.id]===draft?{...old,[chat.id]:''}:old);
      setAttachments(old=>old[chat.id]===input.references?{...old,[chat.id]:[]}:old);
      if(reply.runId){setRunId(reply.runId);setInspector('Run');updatePrefs({inspector:true});}
      await refresh();
    } catch(error){showProblem(error);}
    finally{setSubmitting(false);}
  }

  async function control(entry:Run,action:string,modelOverride?:Provider){
    setProblem('');
    try {
      const resuming=action==='resume'||action==='resume_direct';
      await request('runs/'+entry.id,{action,model:resuming?modelOverride||resumeModel||entry.model:undefined});
      if(resuming)setResumeChoice(previous=>previous?.id===entry.id?undefined:previous);
      await refresh();
    }
    catch(error){showProblem(error);}
  }

  async function chatReply(action:'stop'|'retry'){
    if(!chat||submitting)return;
    setSubmitting(true);setProblem('');
    try{
      await request(`chats/${chat.id}/reply`,{action,model:action==='retry'?model:undefined});
      await refresh();
    }catch(error){showProblem(error);}
    finally{setSubmitting(false);}
  }

  function rememberChatSubmission(key:string,input:object){
    const encoded=JSON.stringify(input);
    let intent=chatSubmissions.current.get(key);
    if(!intent){
      try {intent=JSON.parse(localStorage.getItem(key)||'null')??undefined;} catch {}
    }
    if(intent?.input!==encoded||!/^[0-9a-f]{32}$/.test(intent.requestId)){
      intent={requestId:newChatRequestId(),input:encoded};
    }
    chatSubmissions.current.set(key,intent);
    try {localStorage.setItem(key,JSON.stringify(intent));} catch {}
    return intent.requestId;
  }

  function forgetChatSubmission(key:string){
    chatSubmissions.current.delete(key);
    try {localStorage.removeItem(key);} catch {}
  }

  async function recoverChatInput(input:{id:string;text:string}){
    if(!chat||chat.archived||chat.busy||terminalOwns||submitting)return;
    setSubmitting(true);setProblem('');
    try{
      await request(`chats/${chat.id}/messages`,{
        text:input.text,request_id:input.id,resume_live_input:true,chat_model:model,
        run_model:runModels[chat.id]||defaultRunProvider,mode:defaultRunMode,
        auto:auto[chat.id]??prefs.autoRun,manual:false,delivery:prefs.delivery,
        review_model:prefs.review==='Off'?undefined:prefs.review,
      });
      await refresh();
    }catch(error){showProblem(error);}
    finally{setSubmitting(false);}
  }

  async function steerChat(action:'steer'|'follow_up'|'abort_retry', retryId?:string) {
    if(!chat||submitting||liveSubmission.current)return;
    const draft=drafts[chat.id]||'';
    const text=draft.trim();
    if(action!=='abort_retry'&&(!text||attachments[chat.id]?.length))return;
    liveSubmission.current=true;
    setSubmitting(true);setProblem('');
    try{
      const key='tiller.live.'+chat.id+'.'+action;
      const payload=action==='abort_retry'?{action,retry_id:retryId}:{action,text,
        request_id:nativeApp&&project?rememberChatSubmission(key,{text}):undefined};
      const reply=await request<{status?:string}>(`chats/${chat.id}/live-input`,payload);
      if(action!=='abort_retry'){
        forgetChatSubmission(key);
        if(reply.status==='interrupted'){
          setProblem('Pi was interrupted before it recorded this instruction. Your draft is ready to resend.');
        }else{
          setDrafts(current=>current[chat.id]===draft?{...current,[chat.id]:''}:current);
        }
      }
      await refresh();
    }catch(error){showProblem(error);}
    finally{liveSubmission.current=false;setSubmitting(false);}
  }

  async function steer(entry:Run,delivery:'next_turn'|'steer'|'follow_up'='next_turn') {
    const draft=runDraft[entry.id];
    const text=draft?.trim();
    if(!text)return;
    try {
      await request(`runs/${entry.id}/instructions`,{text,delivery});
      setRunDraft((old)=>old[entry.id]===draft?{...old,[entry.id]:''}:old);
      await refresh();
    } catch(error){showProblem(error);}
  }

  async function readFile(path:string,runId?:string,line?:number){
    setNarrowPane(undefined);
    if(!projectId)return;
    const navigation=++fileNavigation.current;
    setToolPanel(false);
    try {
      const q=new URLSearchParams({path});
      if(runId)q.set('run_id',runId);
      const endpoint=!runId&&pdfFile.test(path)?'reference':'files';
      const text=imageFile.test(path)?'':(await request<{text:string}>(`projects/${projectId}/${endpoint}?${q}`)).text;
      if(navigation!==fileNavigation.current)return;
      setEditorId(undefined);
      setPreview({path,text,runId,line});
      setViewSource(line!==undefined);
    } catch(error){if(navigation===fileNavigation.current)showProblem(error);}
  }

  function activateEditor(id:string){
    fileNavigation.current++;
    setToolPanel(false);setPreview(undefined);setEditorId(id);
  }

  const canEditFile = (path:string) => !!project&&!project.archived&&!project.backup_folder&&!imageFile.test(path)&&!pdfFile.test(path);

  async function openEditor(path:string,line?:number){
    if(!project||!canEditFile(path))return;
    const id=JSON.stringify([project.id,path]);
    const location=line===undefined?undefined:{line};
    if(editorTabs.some(tab=>tab.id===id)){
      if(location)setEditorTabs(previous=>previous.map(tab=>tab.id===id?{...tab,location}:tab));
      activateEditor(id);
      return;
    }
    if(openingEditor)return;
    if(editorTabs.length>=12){setProblem('Close an editor tab before opening another file.');return;}
    const navigation=++fileNavigation.current;
    setOpeningEditor(true);
    try {
      const file=await request<EditorFile>('projects/'+project.id+'/editor?'+new URLSearchParams({path}));
      setEditorTabs(previous=>previous.some(tab=>tab.id===id)?previous:[...previous,{id,projectId:project.id,path,session:{file,draft:file.text},location,dirty:false,saving:false}]);
      if(navigation===fileNavigation.current)activateEditor(id);
    } catch(error){if(navigation===fileNavigation.current)showProblem(error);}
    finally{setOpeningEditor(false);}
  }

  function openFromExplorer(path:string,line?:number){
    if(canEditFile(path)&&projectEditors.some(tab=>tab.path===path))void openEditor(path,line);
    else void readFile(path,undefined,line);
  }

  function updateEditor(id:string,change:{dirty?:boolean;saving?:boolean}){
    setEditorTabs(previous=>{
      const tab=previous.find(entry=>entry.id===id);
      if(!tab||(change.dirty===undefined||change.dirty===tab.dirty)&&(change.saving===undefined||change.saving===tab.saving))return previous;
      return previous.map(entry=>entry.id===id?{...entry,...change}:entry);
    });
  }

  function closeEditor(tab:EditorTab,confirmed=false){
    const current=editorTabs.find(entry=>entry.id===tab.id);
    if(!current||current.saving)return;
    if(current.dirty&&!confirmed){setDiscardEditor(current);return;}
    const neighbour=adjacentTab(projectEditors,current.id);
    setEditorTabs(previous=>previous.filter(entry=>entry.id!==current.id));
    if(editorId===current.id)setEditorId(neighbour?.id);
    setDiscardEditor(undefined);
    focusTab('file',neighbour?.id);
  }

  function followFileLink(link:string){
    if(!preview)return;
    const target=projectReference(preview.path,link);
    if(target?.path)void readFile(target.path,preview.runId);
  }

  function localImage(document:string, link:string, runId?:string){
    if(!projectId)return;
    const target=projectReference(document,link);
    if(!target?.path)return;
    const query=new URLSearchParams({path:target.path});
    if(runId)query.set('run_id',runId);
    return `/api/projects/${projectId}/image?${query}${target.hash}`;
  }

  const terminalTarget=!run?.workspace_root&&(terminalScope==='Run checkout'||!project)?run:undefined;
  const commandKey=terminalTarget?.id||(projectId?'project:'+projectId:'');
  const commandDisabled=commandBusy||!!terminalTarget&&(running(terminalTarget)||terminalTarget.status==='Delivering');

  async function openSystemTerminal(runId?:string){
    if(location.protocol!=='tiller:'){
      setProblem('Open Tiller Desktop to launch a system terminal.');
      return;
    }
    setProblem('');
    try {
      await request('desktop/open-terminal',{project_id:projectId||undefined,run_id:runId},
        {'x-tiller-desktop':'open-terminal'});
    } catch(error){showProblem(error);}
  }

  async function command(value:string,target=terminalTarget,verification=false){
    const key=target&&!target.workspace_root?target.id:(projectId?'project:'+projectId:'');
    if(!key||!value.trim()||commandBusy)return;
    updatePrefs({console:true});setCommandBusy(true);
    setTerminal(old=>({...old,[key]:((old[key]||'')+'$ '+value+'\n').slice(-20000)}));
    setCmd('');
    try {
      const path=target?'runs/'+target.id+'/terminal':'projects/'+projectId+'/terminal';
      const result=await request<{success:boolean;output:string}>(path,verification?{verification:true}:{command:value});
      setTerminal(old=>({...old,[key]:(old[key]+result.output+'\n'+(result.success?'':'Command failed.\n')).slice(-20000)}));
    } catch(error){
      setTerminal(old=>({...old,[key]:(old[key]+(error as Error).message+'\n').slice(-20000)}));
    } finally{setCommandBusy(false);}
  }

  const attentionCount=attentionRuns(state).length;
  const chatRuns=chat?scopedRuns.filter((entry)=>entry.chat_id===chat.id).toReversed():[];
  const workspaceActions=workspaceRole.composerActions;
  const WorkspacePanel=workspaceRole.panel??(workspaceRole.layout==='study'||workspaceRole.layout==='research'?ProjectNotebook:undefined);
  const lastRunMessage=new Map(chat?.messages.flatMap((message,index)=>message.run_id?[[message.run_id,index] as const]:[])||[]);
  const previousChatCaptures=new Map<number,string>();
  const captureChoices:{id:string;label:string}[]=[];
  let lastChatCapture:string|undefined;
  chat?.messages.forEach((message,index)=>{
    const capture=message.context_usage?.capture_id;
    if(!capture||(message.speaker!=='GPT'&&message.speaker!=='Claude'))return;
    if(lastChatCapture)previousChatCaptures.set(index,lastChatCapture);
    captureChoices.push({id:capture,label:`Reply ${captureChoices.length+1} · ${message.context_usage?.model||message.speaker}`});
    lastChatCapture=capture;
  });
  const matches=(value:string)=>value.toLowerCase().includes(filter.toLowerCase());
  const openTabs=tabs.map((id)=>activeChats.find((entry)=>entry.id===id)).filter((entry)=>entry!==undefined);
  const currentChatTab=!preview&&!toolPanel&&!activeEditor&&openTabs.some(entry=>entry.id===chat?.id)?chat?.id:undefined;
  const currentEditorTab=toolPanel?undefined:activeEditor?.id;

  function chatRows(entries:Chat[]){
    return entries.toReversed()
      .sort((left,right)=>Number(Boolean(right.pinned))-Number(Boolean(left.pinned)))
      .filter((entry)=>matches(entry.title)||entry.messages.some((message)=>matches(message.text)))
      .map((entry)=><Flex key={entry.id} className="tiller-chat-row" align="center" minWidth="0" gap="1">
        <Button id={`tiller-chat-row-${encodeURIComponent(entry.id)}`} variant={entry.id===selected?'soft':'ghost'} color="gray" size="2"
          style={{justifyContent:'start',minWidth:0,flex:1,margin:0}} title={entry.title} onClick={()=>openChat(entry)}>
          {entry.pinned?<Pin size={13}/>:entry.busy?<Circle size={9} fill="var(--accent-9)" color="var(--accent-9)" aria-label="Replying"/>:<MessageSquare size={13}/>}<Text truncate>{entry.title}</Text>
        </Button>
        {showChatActions(entry)}
      </Flex>);
  }

  useEffect(()=>{
    window.addEventListener('keydown',movePaneFocus,true);
    return ()=>window.removeEventListener('keydown',movePaneFocus,true);
  },[]);

  function openTerminalDock(){
    setDockTab('Shell');
    updatePrefs({console:true});
    requestAnimationFrame(()=>{
      const dock=document.querySelector<HTMLElement>('[data-tiller-pane="terminal"]');
      (dock?.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')??dock)?.focus({preventScroll:true});
    });
  }

  function toggleTerminalDock(){
    if(prefs.console&&dockTab==='Shell')updatePrefs({console:false});
    else openTerminalDock();
  }

  const chatShortcut=useEffectEvent((event:KeyboardEvent)=>{
    if(event.defaultPrevented||modal||renameTarget||approval)return;
    if(event.ctrlKey&&!event.altKey&&!event.shiftKey&&event.code==='Backquote'&&!event.isComposing){
      event.preventDefault();
      toggleTerminalDock();
      return;
    }
    if(event.target instanceof Element&&event.target.closest('.tiller-shell-surface'))return;
    if(event.key==='F2'&&chat&&!preview&&!toolPanel&&!activeEditor){event.preventDefault();setRenameId(chat.id);}
    else if(event.shiftKey&&(event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='t'&&lastClosed){
      event.preventDefault();reopenChat();
    }
  });
  useEffect(()=>{
    function handle(event:KeyboardEvent){if(event.code!=='Backquote')chatShortcut(event);}
    function handleTerminal(event:KeyboardEvent){if(event.code==='Backquote')chatShortcut(event);}
    window.addEventListener('keydown',handle);
    window.addEventListener('keydown',handleTerminal,true);
    return ()=>{
      window.removeEventListener('keydown',handle);
      window.removeEventListener('keydown',handleTerminal,true);
    };
  },[]);

  const commands:PaletteEntry[]=[
    ...workspaceRoles.map(r=>r.label).map(role=>({label:role+' workspace',hint:'Alt+Shift+W cycles layouts',action:()=>switchRole(role)})),
    {label:'New chat',hint:'Chat',action:()=>void newChat()},
    ...(project?[{label:'New project run',hint:'Project',action:()=>setModal('project-run')}]:[]),
    {label:'Saved replies',hint:'Chat',action:()=>setModal('saved')},
    {label:'Search chats',hint:'Workspace',action:()=>setModal('chat-search')},
    ...(chat&&!chat.archived?[{label:'Scheduled prompts',hint:'Chat',action:()=>setModal('session-schedules')}]:[]),
    ...(nativeApp?[{label:'Command center',hint:'Workspace',action:()=>openSection('command-center')}]:[]),
    {label:'Session directory',hint:'Workspace',action:()=>openSection('session-directory')},
    ...(nativeApp?[
      {label:'Answer a decision',hint:'Decisions queue',action:()=>{setModal(undefined);setDecisionRequest(n=>n+1)}},
      {label:'Stop all sessions…',hint:'Review before stopping',action:()=>openSection('stop-all')},
      {label:'Open session inbox',hint:'Questions and replies',action:()=>openSection('inbox')},
    ]:[]),
    ...(nativeApp&&chat?.project_id&&!chat.archived?[
      {label:'Send a session message',hint:'Choose a recipient',action:()=>openSection('session-directory')},
      {label:'Create a scheduled prompt',hint:chat.title,action:()=>setModal('session-schedules')},
      {label:'Background tasks and watchers',hint:chat.title,action:()=>setModal('background-tasks')},
      {label:'Memory and handovers',hint:chat.title,action:()=>openSection('continuity')},
      {label:'Project artifacts',hint:chat.title,action:()=>openSection('artifacts')},
      {label:'Review outbound approvals',hint:chat.title,action:()=>openSection('outbox')},
    ]:[]),
    ...(chat?[{label:'Session overview',hint:'Chat',action:()=>setModal('session-overview')}]:[]),
    ...(project?[{label:'Search in files',hint:'Project',action:()=>setModal('file-search')}]:[]),
    ...(chat?[{label:'Rename chat',hint:'F2',action:()=>setRenameId(chat.id)}]:[]),
    ...(lastClosed?[{label:'Reopen closed chat',hint:'Ctrl+Shift+T',action:reopenChat}]:[]),
    {label:'Add project',hint:'Workspace',action:()=>setModal('project-new')},
    {label:'Manage projects',hint:'Workspace',action:()=>setModal('project-manager')},
    ...(nativeApp?[{label:'Workspace backups',hint:'Workspace',action:()=>setModal('workspace-backup')}]:[]),
    {label:'Settings',hint:'Tiller and Pi',action:()=>setToolPanel('settings')},
    {label:'Appearance',hint:'Settings',action:()=>setModal('appearance')},
    {label:'Subscription connections',hint:'Settings',action:()=>{setModal('connections');void refreshConnections();}},
    {label:'Open connectors',hint:'MCP servers and project tools',action:()=>setToolPanel('connectors')},
    {label:'Open integrations',hint:'GitHub, Slack, Jira and more',action:()=>setToolPanel('integrations')},
    {label:'Toggle sidebar',hint:'Layout',action:()=>updatePrefs({sidebar:!prefs.sidebar})},
    {label:'Toggle inspector',hint:'Layout',action:()=>updatePrefs({inspector:!prefs.inspector})},
    {label:'Toggle terminal dock',hint:'Ctrl+`',action:toggleTerminalDock},
    ...(project?[{label:'Open project terminal',hint:project.name,action:openTerminalDock},
      {label:'Open project in system terminal',hint:project.name,action:()=>void openSystemTerminal()}]:[]),
    {label:'Open run queue',hint:'All projects',action:()=>{setQueueView('queue');setModal('run-queue');}},
    {label:'Runs needing attention',hint:'All projects',action:()=>{setQueueView('attention');setModal('run-queue');}},
    {label:'Show runs',hint:'Workspace',action:()=>{setSidebar('Runs');updatePrefs({sidebar:true});}},
    {label:'Show project files',hint:'Workspace',action:()=>{setSidebar('Files');updatePrefs({sidebar:true});}},
    ...activeChats.toReversed().map((entry)=>({label:entry.title,hint:'Chat · '+entry.model,action:()=>openChat(entry)})),
  ];
  const top={background:'var(--color-panel-solid)',borderBottom:'1px solid var(--gray-a5)',flexShrink:0};
  const panel={height:'100%',minHeight:0,background:'var(--color-panel-solid)'};
  // WebKit can coalesce the last drag move. Commit the captured release position
  // through the panel library, which applies the same min/max constraints.
  function finishDivider(key:'navWidth'|'inspectWidth'|'consoleHeight',direction:1|-1) {
    return (start:React.PointerEvent<HTMLDivElement>)=>{
      if(start.button!==0)return;
      const current=key==='navWidth'?sidebarRef:key==='inspectWidth'?inspectorRef:terminalRef;
      const handle=current.current;
      if(!handle)return;
      const horizontal=key!=='consoleHeight';
      const origin=horizontal?start.clientX:start.clientY;
      const initial=handle.getSize().inPixels;
      const pointer=start.pointerId;
      const listeners=new AbortController();
      const cancel=()=>listeners.abort();
      window.addEventListener('pointercancel',cancel,{once:true,signal:listeners.signal});
      window.addEventListener('blur',cancel,{once:true,signal:listeners.signal});
      window.addEventListener('pointerup',event=>{
        if(event.pointerId!==pointer)return;
        cancel();
        const target=initial+direction*((horizontal?event.clientX:event.clientY)-origin);
        requestAnimationFrame(()=>{
          if(current.current!==handle)return;
          handle.resize(Math.max(0,target)+'px');
          requestAnimationFrame(()=>{
            if(current.current===handle)updatePrefs({[key]:Math.round(handle.getSize().inPixels)});
          });
        });
      },{capture:true,signal:listeners.signal});
    };
  }
  const divider={background:'var(--gray-a5)',width:1};
  const code={margin:0,font:'12px/1.65 var(--code-font-family)',whiteSpace:'pre-wrap' as const,overflowWrap:'anywhere' as const};

  function runRow(entry:Run,inline=false){
    return <Flex key={entry.id} align="center" gap="2" px="2" py="1" style={{borderBottom:'1px solid var(--gray-a4)'}}>
      <Button size="2" variant={entry.id===runId?'soft':'ghost'} color={entry.id===runId?undefined:'gray'} onClick={()=>openRun(entry)}
        style={{justifyContent:'start',flex:1,minWidth:0}}><Text truncate>{entry.goal}</Text></Button>
      {inline&&<Text size="1" color="gray">{entry.model}</Text>}<RunStatus run={entry}/>
      {proposalFor(entry)&&!linkedBuilds.has(entry.id)&&<Button size="1" variant="soft" onClick={()=>openRun(entry,'Plan')}>Review plan</Button>}
      {inline&&running(entry)&&<Glyph label="Pause run" onClick={()=>void control(entry,'pause')}><Pause size={13}/></Glyph>}
      {inline&&resumable(entry)&&<Glyph label="Resume with model" onClick={()=>openRun(entry)}><Play size={13}/></Glyph>}
    </Flex>;
  }

  const sidebarPanel=(prefs.sidebar||narrow)&&<Panel id="projects" panelRef={sidebarRef} defaultSize={prefs.navWidth+'px'} minSize="140px" maxSize="380px" groupResizeBehavior="preserve-pixel-size">
    <Flex direction="column" style={panel} role="complementary" aria-label={sidebar + ' sidebar'} data-tiller-pane="sidebar" tabIndex={-1}>
      <Flex align="center" justify="between" px="3" height="42px" style={top}><Flex gap="2" align="center"><Text size="3" weight="bold">{sidebar==='Chats'?'Sessions':sidebar}</Text>
        {sidebar==='Chats'&&<Badge color="gray" size="1">{activeChats.length}</Badge>}</Flex>
        {sidebar==='Chats'&&<Flex gap="1">
          <Glyph size="2" label="Saved replies" onClick={()=>setModal('saved')}><Bookmark size={14}/></Glyph>
          <Glyph size="2" label="New chat" onClick={()=>void newChat()}><Plus size={15}/></Glyph>
        </Flex>}
        {sidebar==='Runs'&&<Flex gap="1">
          <Glyph size="2" label="Open run queue" onClick={()=>{setQueueView('queue');setModal('run-queue');}}><Activity size={15}/></Glyph>
          {project&&<Glyph size="2" label="New project run" onClick={()=>setModal('project-run')}><Plus size={15}/></Glyph>}
        </Flex>}
        {sidebar==='Chats'&&<Glyph size="2" label="Search chats across projects" onClick={()=>setModal('chat-search')}><Search size={14}/></Glyph>}
        {sidebar==='Files'&&project&&<Flex gap="1">
          <Glyph label="Search in files" onClick={()=>setModal('file-search')}><Search size={14}/></Glyph>
          <Glyph label="Refresh file tree" disabled={loadingFiles} onClick={()=>setFileListRevision(value=>value+1)}><RefreshCw size={14}/></Glyph>
          <Glyph label="Collapse folders" disabled={!!filter.trim()||!expandedFolders[projectId]?.size}
            onClick={()=>setExpandedFolders(previous=>({...previous,[projectId]:new Set<string>()}))}><ListCollapse size={14}/></Glyph>
        </Flex>}
      </Flex>
      <Box px="2" py={sidebar==='Files'?'1':'2'}><TextField.Root size={sidebar==='Files'?'1':'2'} variant="soft"
        aria-label={'Filter '+sidebar.toLowerCase()} placeholder={'Filter '+sidebar.toLowerCase()} value={filter}
        title={sidebar==='Files'?'Filter by path or extension, such as ext:ts':undefined}
        onChange={e=>setFilter(e.target.value)} onKeyDown={event=>{
          if(event.key==='Escape'&&filter){event.stopPropagation();setFilter('');}
        }}>
        <TextField.Slot><Search size={13}/></TextField.Slot>
        {filter&&<TextField.Slot side="right"><Glyph label="Clear filter" onClick={()=>setFilter('')}><X size={12}/></Glyph></TextField.Slot>}
      </TextField.Root></Box>
      {sidebar==='Runs'&&<Box px="2" pb="1"><Choice label="Run status filter" value={runFilter} onChange={setRunFilter}
        items={[['All runs','All runs'],['In progress','In progress'],['Ready to apply','Ready to apply']]}/></Box>}
      <Box overflowY="auto" overflowX="hidden" role={sidebar==='Files'?'region':undefined} aria-label={sidebar==='Files'?'Scrollable project files':undefined}
        tabIndex={sidebar==='Files'?0:undefined} style={{flex:'1 1 0%',minHeight:0,minWidth:0}}>
        <Flex direction="column" gap="1" p={sidebar==='Files'?'0':'2'} minWidth="0">
          {sidebar==='Chats'&&<>
            {chatRows(activeChats)}
            {managed.items?.filter(s=>!scopedChats.some(c=>c.id===s.id)).map(s=><Button key={s.id} variant="ghost" color="gray" size="2" onClick={()=>void newChat(undefined,s.id)}>Open Pi session {s.id.slice(0,8)}</Button>)}
            <Separator size="4" mt="2"/>
            <Button ref={archiveDisclosure} size="2" variant="ghost" color="gray" type="button" aria-expanded={showArchived}
              aria-label={showArchived?'Hide archived chats':'Show archived chats'} aria-controls="archived-chats"
              style={{justifyContent:'start',margin:0}} onClick={()=>setShowArchived(!showArchived)}>
              {showArchived?<ChevronDown size={13}/>:<ChevronRight size={13}/>}
              <Archive size={13}/><Text>Archived</Text><Badge size="1" color="gray">{archivedChats.length}</Badge>
            </Button>
            <Flex id="archived-chats" direction="column" gap="1" pl="2" hidden={!showArchived} style={{display:showArchived?undefined:'none'}}>
              {archivedChats.length>0?chatRows(archivedChats):<Empty>No archived chats.</Empty>}
            </Flex>
          </>}
          {sidebar==='Runs'&&scopedRuns.toReversed().filter(entry=>matches(entry.goal)&&
            (runFilter==='All runs'||(runFilter==='In progress'?running(entry)||entry.status==='Delivering':entry.status==='Ready to apply'))).map(entry=>runRow(entry))}
          {sidebar==='Files'&&(projectId?<FileTree key={projectId} paths={files} filter={filter} selected={preview?.path||activeEditor?.path}
            expanded={expandedFolders[projectId]} open={openFromExplorer} edit={path=>void openEditor(path)} canEdit={canEditFile} toggle={(path)=>{
              setExpandedFolders((previous)=>{
                const folders=new Set(previous[projectId]);
                if(folders.has(path))folders.delete(path);
                else folders.add(path);
                return {...previous,[projectId]:folders};
              });
            }}/>:<Empty>Add a Git project to browse its files.</Empty>)}
        </Flex>
      </Box>
      <Separator size="4"/>
      <Flex p="2" align="center" justify="between"><Text size="1" color="gray" truncate>{project?.name||'Calendar fixture'}</Text><Glyph size="2" label={project?'Project settings':'Add a Git project'} onClick={()=>setModal(project?'project-edit':'project-new')}>{project?<FolderCog size={14}/>:<Plus size={14}/>}</Glyph></Flex>
    </Flex>
  </Panel>;

  const inspectPanel=run&&(prefs.inspector||narrow)&&<Panel id="inspector" panelRef={inspectorRef} defaultSize={prefs.inspectWidth+'px'} minSize="235px" maxSize="720px" groupResizeBehavior="preserve-pixel-size">
    <Flex direction="column" style={panel} aria-label="Run details" role="complementary" data-tiller-pane="inspector" tabIndex={-1}>
      <Flex align="center" justify="between" px="2" gap="2" height="42px" style={top}>
        <Tabs.Root value={inspector} onValueChange={(value)=>setInspector(value as View)} style={{flex:1,minWidth:0}}>
          <Tabs.List size="2" highContrast style={{overflow:'auto',whiteSpace:'nowrap'}}>
            {(['Run','Plan','Changes','Checks','Context'] as const).map((view)=><Tabs.Trigger key={view} value={view} aria-label={view} data-tiller-tab="">{view}</Tabs.Trigger>)}
          </Tabs.List>
        </Tabs.Root>
        <CloseControl label="Close run details" onClick={()=>updatePrefs({inspector:false})}/>
      </Flex>
      <Box p="3"><Flex align="center" gap="2" mb="1"><RunStatus run={run}/><Text size="1" color="gray">{run.model} · {run.mode||'Build'}</Text></Flex><Heading size="2">{run.goal}</Heading></Box>
      <Separator size="4"/>
      <ScrollArea scrollbars="vertical" style={{flex:1,minHeight:0,minWidth:0}}>
        {inspector==='Run'&&<>
          {!historicalRun&&!run.workspace_root&&<Flex px="3" pt="2"><ManageCheckoutButton runId={run.id} onChanged={refreshHandoff}/></Flex>}
          <RunEvidencePanel key={run.id} run={run}/>
          {runChat&&!runChat.archived&&!historicalRun&&<Box px="2"><Button size="1" variant="soft" disabled={runChat.busy}
            onClick={()=>openSection('run-directory')}><Users size={14}/> Ask a session about this run</Button></Box>}
          <RunActivity source={runChat} onOpenPeer={id=>{const peer=state.chats.find(entry=>entry.id===id);if(peer)openChat(peer);}} run={run} font={prefs.font} verbose={prefs.verboseRun}
            onVerbose={verboseRun=>updatePrefs({verboseRun})} onOpenPath={project&&!historicalRun?path=>void readFile(path,run.id):undefined}/>
        </>}
        {inspector==='Changes'&&<RunChanges key={run.id} run={run} wrap={prefs.wrap} onApplied={()=>{
          refreshHandoff();
          if(preview&&!preview.runId)void readFile(preview.path,undefined,preview.line);
        }}/>}
        {inspector==='Checks'&&<Box p="2">
          {nativeApp&&workspaceRole.layout==='development'&&!historicalRun&&run.project_id&&run.mode==='Build'&&<DeveloperChecks key={run.id} run={run} onOpen={path=>void readFile(path,run.id)} onChanges={()=>setInspector('Changes')} onOpenChat={id=>{const owner=state.chats.find(c=>c.id===id);if(owner)openChat(owner)}}/>}
          {run.model_review&&<Text as="div" size="2" color={run.model_review==='Passed'?'green':'amber'} mb="2">Model review · {run.model_review}</Text>}
          {[...(run.review_receipt?[run.review_receipt]:[]),...(run.earlier_reviews??[]).toReversed()].map(receipt=><Box mb="2" key={receipt.session_id}><details>
            <Text asChild size="2"><summary>{receipt===run.review_receipt?'Independent review':'Earlier review'} · {receipt.provider} · {receipt.verdict}</summary></Text>
            <Flex mt="2" gap="1" direction="column">
              <Text size="1" color="gray">{new Date(receipt.finished_at_ms).toLocaleString()}</Text>
              {receipt.head&&<Text size="1">Reviewed HEAD <Code size="1" style={{overflowWrap:'anywhere'}}>{receipt.head}</Code></Text>}
              <Text size="1">Change SHA-256 <Code size="1" style={{overflowWrap:'anywhere'}}>{receipt.patch_sha256}</Code></Text>
              <Text size="1">Reviewer session <Code size="1" style={{overflowWrap:'anywhere'}}>{receipt.session_id}</Code></Text>
              {receipt.criteria&&<details><Text asChild size="1"><summary>Original acceptance criteria</summary></Text><FormattedMarkdown text={receipt.criteria} size={prefs.font}/></details>}
              <FormattedMarkdown text={receipt.findings} size={prefs.font}/>
            </Flex>
          </details></Box>)}
          {run.verification_plan?.runtimes&&<Flex gap="1" wrap="wrap" mb="2" aria-label="Pinned verification runtimes">
            {Object.entries(run.verification_plan.runtimes).map(([tool,version])=><Code size="1" key={tool}>{tool} {version}</Code>)}
          </Flex>}
          <pre style={code}>{run.checks||(historicalRun?'No recorded check output.':recordedTest?'No test output yet.':'No test command configured.')}</pre>{recordedTest&&!historicalRun&&<Button size="1" variant="soft" mt="2" disabled={running(run)||commandBusy} onClick={()=>{setDockTab('Terminal');setTerminalScope(run.workspace_root?'Project':'Run checkout');void command(recordedTest,run,true);}}><Play size={12}/> Re-run checks</Button>}</Box>}
        {inspector==='Plan'&&<Flex p="3" direction="column" gap="3">
          {inspectorPlan&&<Box>
            <Text as="div" size="1" color="gray">{historicalRun?'Historical plan':run.source_plan?'Approved plan':'Proposed plan'}</Text>
            <FormattedMarkdown text={inspectorPlan} size={prefs.font}/>
          </Box>}
          {!historicalRun&&<Box><Text as="div" size="1" color="gray">Verification</Text><Code size="1">{(recordedTest??check)||'No test command configured.'}</Code></Box>}
          {run.source_plan&&<Button size="1" variant="soft" onClick={()=>{const source=scopedRuns.find(entry=>entry.id===run.source_plan);if(source)openRun(source,'Plan');}}>Open source plan</Button>}
        </Flex>}
        {inspector==='Context'&&<Flex p="3" direction="column" gap="3"><Box><Text as="div" size="1" color="gray">Project</Text><Text size="2">{project?.name||'Calendar fixture'}</Text></Box>
          {(run.routing_tokens!==undefined||project?.routing?.token_budget!==undefined)&&
            <Text size="1" color="gray">{run.routing_tokens===undefined?'Pi has no token count yet':run.routing_tokens.toLocaleString()+' tokens metered by Pi'}
              {!historicalRun&&project?.routing?.token_budget!==undefined?' · '+project.routing.token_budget.toLocaleString()+' project budget':''}</Text>}
          <RunContextMeter samples={run.context_usage||[]}/>
          {!historicalRun&&<>
            <RunPreparedInputs key={run.id} id={run.id} status={run.status} count={run.context_usage?.length||0}/>
            <RunHandoff key={run.id} run={run} revision={handoffRevision} onFile={project?(path,working)=>void readFile(path,working?undefined:run.id):undefined} onChanges={()=>openRun(run,'Changes')} onApplied={refreshHandoff}/>
          </>}
          {run.base_revision&&<Box><Text as="div" size="1" color="gray">Base commit</Text><Code size="1" style={{overflowWrap:'anywhere'}}>{run.base_revision}</Code></Box>}
          <Box><Text as="div" size="1" color="gray">Run ID</Text><Code size="1">{run.id}</Code></Box><Box><Text as="div" size="1" color="gray">Provider</Text><Text size="2">{run.model==='GPT'?'ChatGPT plan':'Claude Code subscription'}</Text></Box></Flex>}
      </ScrollArea>
      <Separator size="4"/>
      {nativeApp&&!historicalRun&&running(run)&&<RunPiRetry key={run.id} id={run.id} onError={showProblem} onCancelled={()=>void refresh()}/>}
      {!run.review_pending&&(run.status==='Paused'||(running(run)&&run.accepting_input))&&<Box px="2" pt="2">
        <form onSubmit={(e)=>{e.preventDefault();void steer(run);}}><Flex gap="1" align="center">
          <TextField.Root size="1" variant="soft" style={{flex:1}} aria-label="Instruction for this run" placeholder="Steer at the next turn…" value={runDraft[run.id]||''} onChange={(e)=>setRunDraft((old)=>({...old,[run.id]:e.target.value}))}/>
          <Button size="1" variant="soft" disabled={!runDraft[run.id]?.trim()}>Queue</Button>
        </Flex></form>
        {nativeApp&&run.status==='Running'&&<Flex gap="2" mt="1" wrap="wrap">
          <Button type="button" size="1" variant="ghost" disabled={!runDraft[run.id]?.trim()} onClick={()=>void steer(run,'steer')}>Steer active turn</Button>
          <Button type="button" size="1" variant="ghost" disabled={!runDraft[run.id]?.trim()} onClick={()=>void steer(run,'follow_up')}>Follow up in Pi</Button>
        </Flex>}
      </Box>}
      <Flex p="2" gap="2" wrap="wrap" align="center">
        <Button size="1" variant="soft" color="gray" onClick={()=>{const parent=state.chats.find((entry)=>entry.id===run.chat_id);if(parent)openChat(parent);}}><ArrowLeft size={13}/> Parent chat</Button>
        {!!proposalFor(run)&&(linkedBuilds.has(run.id)
          ? <Button size="1" variant="soft" onClick={()=>openRun(linkedBuilds.get(run.id)!)}>Open linked build</Button>
          : <Button size="1" onClick={()=>setApprovalId(run.id)}>Review and approve</Button>)}
        {running(run)&&<Button size="1" variant="soft" color="gray" onClick={()=>void control(run,'pause')}><Pause size={13}/> Pause</Button>}
        {resumable(run)&&!(run.workspace_root&&run.checks.startsWith('Project checks failed.')&&run.verified_files?.length)&&<>
          {run.reviewed_input?<Badge color="gray" title="The first reply uses the model from the input preview">Reviewed for {run.model}</Badge>
            :run.review_pending?<Badge color="gray">Review with {run.model}</Badge>
            :<ProviderPicker label="Resume with model" value={resumeModel||run.model} onChange={selected=>setResumeChoice({id:run.id,current:run.model,selected})}/>}
          <Button size="1" onClick={()=>void control(run,'resume',run.reviewed_input||run.review_pending?run.model:undefined)}><Play size={13}/> Resume</Button>
          {run.workspace_root&&run.mode==='Build'&&run.delivery!=='direct'&&!run.reviewed_input&&!run.review_pending
            &&!run.patch&&!Object.keys(run.delivery_files||{}).length&&!run.verified_files?.length&&
            <Button size="1" variant="soft" title="Pi will edit files immediately in the working folder" onClick={()=>void control(run,'resume_direct')}>Resume with direct edits</Button>}
        </>}
        {(running(run)||resumable(run)||run.status==='Ready to apply')&&<Button size="1" variant="soft" color="red" onClick={()=>void control(run,'cancel')}>Cancel run</Button>}
      </Flex>
    </Flex>
  </Panel>;

  const consolePanel=prefs.console&&<Panel id="terminal" panelRef={terminalRef} defaultSize={prefs.consoleHeight+'px'} minSize="135px" maxSize="65%" groupResizeBehavior="preserve-pixel-size">
    <Flex direction="column" style={panel} aria-label="Terminal dock" role="region" data-tiller-pane="terminal" tabIndex={-1}>
      <Flex align="center" justify="between" gap="2" px="2" height="38px" style={top}>
        <Tabs.Root value={dockTab} onValueChange={(tab)=>setDockTab(tab as 'Terminal'|'Shell'|'Output')} style={{flex:1,minWidth:0}}>
          <Tabs.List size="2" className="tiller-tabstrip" style={{overflow:'auto'}}>
          <Tabs.Trigger value="Shell" aria-label="Interactive shell"><Terminal size={15}/> Terminal</Tabs.Trigger>
          <Tabs.Trigger value="Terminal" aria-label="Read-only commands">Read-only commands</Tabs.Trigger><Tabs.Trigger value="Output">Output</Tabs.Trigger>
        </Tabs.List></Tabs.Root>
        {dockTab==='Terminal'&&<Flex gap="2" align="center" minWidth="0" overflowX="auto" className="tiller-tabstrip">
            {project&&run&&!run.workspace_root&&<Choice label="Terminal folder" value={terminalScope} items={[[ 'Project','Working project' ],[ 'Run checkout','Run checkout' ]]} onChange={setTerminalScope}/>}
            <Glyph label="Clear command output" onClick={()=>{if(commandKey)setTerminal(old=>({...old,[commandKey]:''}));}}><Trash2 size={13}/></Glyph>
        </Flex>}
        <CloseControl label="Close terminal" onClick={()=>updatePrefs({console:false})}/>
      </Flex>
      {dockTab==='Shell'?<TerminalSessions key={projectId} project={project} run={run} nativeApp={nativeApp} dark={prefs.theme!=='light'}
        font={prefs.font} selection={terminalSelection} onSystemTerminal={runId=>void openSystemTerminal(runId)}/>:commandKey?<><ScrollArea style={{flex:1,minHeight:0}}><Box p="2">
        <Text as="div" size="1" color="gray">{terminalTarget?'Run checkout':project?.root} · Read-only commands</Text>
        <pre style={code}>{dockTab==='Output'?run?.checks||'No check output yet.':terminal[commandKey]||'No command output yet.'}</pre>
        {dockTab==='Terminal'&&<Button type="button" size="1" variant="soft" mt="2" onClick={openTerminalDock}><Terminal size={13}/> Open interactive terminal</Button>}
      </Box></ScrollArea>
      {dockTab==='Terminal'&&<Box p="2"><form onSubmit={event=>{event.preventDefault();void command(cmd);}}><Flex gap="2">
        <TextField.Root style={{flex:1}} size="1" variant="soft" aria-label="Shell command" autoComplete="off"
          placeholder={terminalTarget&&running(terminalTarget)?'Pause this run to use its checkout':'Run a command'} value={cmd} disabled={commandDisabled}
          onChange={event=>setCmd(event.target.value)}><TextField.Slot><Terminal size={13}/></TextField.Slot></TextField.Root>
        <Button size="1" disabled={commandDisabled}>Run</Button>
      </Flex></form></Box>}</>:<Empty>Select a project or run to open its terminal.</Empty>}
    </Flex>
  </Panel>;

  const lastNativeEntry=managed.view?.entries.at(-1)?.entry;
  const origin=chat&&lastNativeEntry?{session:chat.id,entry:lastNativeEntry}:undefined;
  return <SessionOriginContext.Provider value={{project:chat?.project_id??undefined,origin,open:openOrigin}}><Theme appearance={prefs.theme==='light'?'light':'dark'} grayColor="gray" accentColor="gray" data-tiller-tone={prefs.theme} data-tiller-accent={prefs.accent}
    scaling={prefs.density==='dense'?'90%':prefs.density==='compact'?'95%':'100%'} radius="medium" style={{height:'100dvh'}}>
    <VisuallyHidden role="status" aria-live="polite">{archiveAnnouncement}</VisuallyHidden>
    <Flex direction="column" height="100%" style={{background:'var(--color-background)',overflow:'hidden'}}>
      <Flex px="3" height="50px" gap="2" justify="between" align="center" style={top}
        role="region" aria-label="Workspace controls" data-tiller-pane="toolbar" tabIndex={-1}>
        <Flex align="center" gap="2" style={{minWidth:0}}>
          <Flex width="22px" height="22px" align="center" justify="center" aria-hidden="true" data-tiller-accent-fill="brand" style={{borderRadius:'var(--radius-2)',flexShrink:0}}><GitBranch size={14}/></Flex>
          <Heading size="3" weight="bold">Tiller</Heading>
          <Separator orientation="vertical" mx="1"/>
          <Choice size="2" label="Active project" value={projectId||'fixture'} onChange={(id)=>chooseProject(id==='fixture'?'':id)}
            items={[[ 'fixture','Calendar fixture' ],...state.projects.filter(entry=>!entry.archived||entry.id===projectId)
              .map((entry)=>[entry.id,entry.archived?entry.name+' · Archived':entry.name] as const)]}/>
          <WorkspaceRolePicker value={workspaceRole.kind}
            onChange={role=>switchRole(workspaceDefinitions[role].label)}/>
          <Glyph size="2" label="Add project" onClick={()=>setModal('project-new')}><Plus size={15}/></Glyph>
          <Glyph size="2" label="Manage projects" onClick={()=>setModal('project-manager')}><Folders size={15}/></Glyph>
          {nativeApp&&<Glyph size="2" label="Workspace backups" onClick={()=>setModal('workspace-backup')}><HardDrive size={15}/></Glyph>}
          {project&&<Button size="2" variant="soft" onClick={()=>setModal('project-run')}><Play size={13}/> New run</Button>}
        </Flex>
        <Button variant="soft" color="gray" size="2" onClick={()=>setModal('commands')}><Search size={14}/> Find a command <Kbd>Ctrl K</Kbd></Button>
        <Flex align="center" gap="1">
          {nativeApp&&<WorkspaceOperations projectId={project?.id} onEntry={(kind,id)=>{if(kind==="run"){const entry=state.runs.find(r=>r.id===id);if(entry)openRun(entry);}else{const entry=state.chats.find(c=>c.id===id);if(entry)openChat(entry);}}}/>}
          {nativeApp&&<DecisionQueue chats={state.chats} onOpen={openOrigin} requested={decisionRequest}/>}
          <Glyph size="2" label="Toggle sidebar" pressed={prefs.sidebar} onClick={()=>narrow?setNarrowPane('sidebar'):updatePrefs({sidebar:!prefs.sidebar})}><PanelLeft size={15}/></Glyph>
          <Glyph size="2" label="Toggle terminal dock" pressed={prefs.console} onClick={toggleTerminalDock}><Terminal size={15}/></Glyph>
          <Glyph size="2" label="Toggle inspector" pressed={prefs.inspector} onClick={()=>narrow?setNarrowPane('inspector'):updatePrefs({inspector:!prefs.inspector})}><PanelRight size={15}/></Glyph>
          <Separator orientation="vertical" mx="1"/>
          <Button color="gray" variant="ghost" size="2" onClick={()=>{setModal('connections');void refreshConnections();}}><Plug size={13}/> Connections</Button>
          <Glyph size="2" label="Appearance" onClick={()=>setModal('appearance')}><PaletteIcon size={15}/></Glyph>
        </Flex>
      </Flex>

      <Flex flexGrow="1" minHeight="0">
        <Flex direction="column" width="62px" px="1" py="3" gap="2" align="center" overflowY="auto" style={{background:'var(--color-panel-solid)',borderRight:'1px solid var(--gray-a5)',flexShrink:0}} role="navigation" aria-label="Workspace views" data-tiller-pane="navigation" tabIndex={-1} className="tiller-navigation">
          {([['Chats',MessageSquare],['Runs',Boxes],['Files',Files]] as const).map(([view,Icon])=><Glyph size="3" key={view} label={view} pressed={!toolPanel&&prefs.sidebar&&sidebar===view} indicator onClick={()=>{setToolPanel(false);setSidebar(view);if(narrow)setNarrowPane('sidebar');setFilter('');updatePrefs({sidebar:true});}}><Icon size={22}/></Glyph>)}
          {nativeApp&&<Glyph size="3" label="Command center" pressed={inCenter} indicator onClick={()=>openSection('command-center')}><Activity size={22}/></Glyph>}
          <Glyph size="3" label="Session directory" pressed={inDirectory} indicator onClick={()=>openSection('session-directory')}><Users size={22}/></Glyph>
          <Separator size="2" my="1"/>
          <Glyph size="3" label="Connectors" pressed={toolPanel==='connectors'} indicator onClick={()=>setToolPanel(toolPanel==='connectors'?false:'connectors')}><Cable size={22}/></Glyph>
          <Glyph size="3" label="Integrations" pressed={toolPanel==='integrations'} indicator onClick={()=>setToolPanel(toolPanel==='integrations'?false:'integrations')}><Plug size={22}/></Glyph>
          <Glyph size="3" label="Settings" pressed={toolPanel==='settings'} indicator onClick={()=>setToolPanel(toolPanel==='settings'?false:'settings')}><Settings size={22}/></Glyph>
          <Flex flexGrow="1"/><Glyph size="3" label="Open command palette" onClick={()=>setModal('commands')}><CommandIcon size={21}/></Glyph>
        </Flex>
        <Group key={`${remembered}-${prefs.dock}-${layoutRevision}`} orientation="horizontal" snapBehavior="on-release" style={{flex:1,minWidth:0}}
          onLayoutChanged={(_,meta)=>{
            if(!meta.isUserInteraction)return;
            requestAnimationFrame(()=>{
              const navWidth=sidebarRef.current?.getSize().inPixels;
              const inspectWidth=inspectorRef.current?.getSize().inPixels;
              const sizes:Partial<Preferences>={};
              if(navWidth) sizes.navWidth=Math.round(navWidth);
              if(inspectWidth) sizes.inspectWidth=Math.round(inspectWidth);
              updatePrefs(sizes);
            });
          }}>
          {!narrow&&sidebarPanel}{!narrow&&sidebarPanel&&<PanelSeparator onPointerDownCapture={finishDivider('navWidth',1)} aria-label="Resize sidebar" style={divider}/>}
          {!narrow&&prefs.dock==='left'&&inspectPanel}{!narrow&&prefs.dock==='left'&&inspectPanel&&<PanelSeparator onPointerDownCapture={finishDivider('inspectWidth',1)} aria-label="Resize inspector" style={divider}/>}
          <Panel id="conversation" minSize="230px">
            <Group orientation="vertical" snapBehavior="on-release" onLayoutChanged={(_,meta)=>{
              if(!meta.isUserInteraction)return;
              requestAnimationFrame(()=>{
                const consoleHeight=terminalRef.current?.getSize().inPixels;
                if(consoleHeight)updatePrefs({consoleHeight:Math.round(consoleHeight)});
              });
            }}>
              <Panel id="chat" minSize="230px">
                <Flex direction="column" height="100%" minHeight="0" role="main" data-tiller-pane="workspace"
                  tabIndex={-1} aria-keyshortcuts="F6 Shift+F6"
                  aria-label={inCenter?'Command center workspace':inDirectory?'Session directory workspace':toolPanel==='settings'?'Settings workspace':toolPanel==='connectors'?'Connectors workspace':toolPanel==='integrations'?'Integrations workspace':activeEditor?'File editor':preview?'File preview workspace':'Chat workspace'}>
                  <Flex align="center" justify="between" height="44px" px="2" style={top}>
                    <WorkspaceTabs kind="chat" label="Open chats" selected={currentChatTab} style={{flex:1,minWidth:0}}
                      tabs={openTabs.map(entry=>({id:entry.id,label:entry.title,title:entry.title,icon:<MessageSquare size={12}/>,closeLabel:'Close '+entry.title}))}
                      onActivate={id=>{const entry=openTabs.find(tab=>tab.id===id);if(entry)openChat(entry);}}
                      onClose={closeTab}/>
                    <Flex gap="2" align="center" flexShrink="0">
                      {workspaceRole.layout!=='development'&&<Glyph label="Open workspace home" onClick={()=>chooseProject(projectId)}><LibraryBig size={16}/></Glyph>}
                      {nativeApp&&project&&chat&&!chat.archived&&<Glyph label="Background tasks" onClick={()=>setModal('background-tasks')}><ListChecks size={16}/></Glyph>}
                      {chat&&!chat.archived&&<Glyph label="Scheduled prompts" onClick={()=>setModal('session-schedules')}><CalendarClock size={15}/></Glyph>}
                      {chat&&<Glyph label="Session overview" onClick={()=>setModal('session-overview')}><Activity size={15}/></Glyph>}
                      {openTabs.length>1&&<DropdownMenu.Root>
                        <DropdownMenu.Trigger><IconButton size="1" variant="ghost" color="gray" aria-label="Show open chat tabs"><ChevronDown size={15}/></IconButton></DropdownMenu.Trigger>
                        <DropdownMenu.Content align="end" size="1">{openTabs.map(entry=><DropdownMenu.Item key={entry.id} onSelect={()=>openChat(entry)}>{entry.title}</DropdownMenu.Item>)}</DropdownMenu.Content>
                      </DropdownMenu.Root>}
                      <Glyph size="2" label="Open new chat tab" onClick={()=>void newChat()}><Plus size={15}/></Glyph>
                    </Flex>
                  </Flex>
                  {problem&&<Callout.Root size="1" color="red" m="2" role="alert"><Callout.Icon><AlertCircle size={15}/></Callout.Icon><Callout.Text>{problem}</Callout.Text><Glyph label="Dismiss error" onClick={()=>setProblem('')}><X size={13}/></Glyph></Callout.Root>}
                  {projectEditors.length>0&&<WorkspaceTabs kind="file" label="Open files" selected={currentEditorTab}
                    style={{...top,padding:'var(--space-1) var(--space-2)'}}
                    tabs={projectEditors.map(tab=>({id:tab.id,title:tab.path,label:tab.path.split('/').at(-1)||tab.path,
                      accessibleLabel:tab.path+(tab.dirty?' (unsaved)':''),
                      icon:tab.dirty?<Circle size={8} fill="currentColor"/>:<Files size={12}/>,
                      closeLabel:'Close editor '+tab.path,closeDisabled:tab.saving}))}
                    onActivate={activateEditor}
                    onClose={id=>{const tab=projectEditors.find(entry=>entry.id===id);if(tab)closeEditor(tab);}}/>}
                  {openTabs.filter(entry=>entry.id!==currentChatTab).map(entry=><div key={entry.id} hidden
                    role="tabpanel" id={tabPanelId('chat',entry.id)} aria-labelledby={tabId('chat',entry.id)}/>)}
                  {editorTabs.map(tab=><FileEditor key={tab.id} tab={tab} visible={!toolPanel&&activeEditor?.id===tab.id} dark={prefs.theme!=='light'} font={prefs.font} onState={updateEditor} onAttach={chat&&!chat.archived&&tab.projectId===projectId&&(attachments[chat.id]?.length||0)<5?(start,end)=>previewAttachment(tab.path,start,end):undefined}/>)}
                  {inCenter?<CommandCenter key={toolPanel} confirmStop={toolPanel==='stop-all'}
                    workspace={state} project={projectId} source={chat} role={prefs.workspaceRole}
                    close={()=>setToolPanel(false)} open={id=>{setToolPanel(false);openOrigin(id)}}
                    decisions={()=>setDecisionRequest(n=>n+1)}/>
                  :inDirectory?<SessionDirectory key={JSON.stringify([toolPanel,projectId,chat?.id,toolPanel==='run-directory'?run?.id:undefined])}
                    initialView={toolPanel==='session-directory'||toolPanel==='run-directory'?'sessions':toolPanel}
                    workspace={state} run={toolPanel==='run-directory'?run:undefined}
                    source={toolPanel==='run-directory'?runChat:chat?.archived?undefined:chat}
                    onOpenRun={entry=>{
                      const lane=state.chats.find(item=>item.id===entry.chat_id);
                      if(lane)openChat(lane);else chooseProject(entry.project_id||'');
                      openRun(entry,'Run');
                    }}
                    onClose={()=>setToolPanel(false)} onOpen={openChat}
                    onSent={()=>{void refresh();openSection('inbox')}}/>
                  :toolPanel==='settings'?<SettingsWorkspace prefs={prefs} project={project} refresh={refresh}
                    onClose={()=>setToolPanel(false)}
                    openConnections={()=>{setModal('connections');void refreshConnections();}}
                    openBackups={nativeApp?()=>setModal('workspace-backup'):undefined}
                    manageProjects={()=>setModal('project-manager')} editProject={()=>setModal('project-edit')}
                    update={next=>{
                      updatePrefs(next);
                      if(next.navWidth!==undefined)sidebarRef.current?.resize(next.navWidth+'px');
                      if(next.inspectWidth!==undefined)inspectorRef.current?.resize(next.inspectWidth+'px');
                      if(next.consoleHeight!==undefined)terminalRef.current?.resize(next.consoleHeight+'px');
                    }}
                    reset={()=>{setPrefs(defaults);setPreviewWrap(undefined);setLayoutRevision(revision=>revision+1);}}/>:toolPanel==='connectors'?<Connectors project={project} onClose={()=>setToolPanel(false)}/>:toolPanel==='integrations'?<IntegrationsHub workspace={state} onRun={entry=>{setToolPanel(false);openRun(entry)}} project={project} onClose={()=>setToolPanel(false)} targets={{
                    chat:chat&&!chat.archived&&!project?.archived?{label:chat.title,full:(attachments[chat.id]?.length||0)>=5,attach:reference=>attachRecordToChat(chat.id,reference)}:undefined,
                    run:project&&!project.archived?{label:project.name,full:(runRecords[project.id]?.length||0)>=5,attach:reference=>attachRecordToRun(project.id,reference)}:undefined,
                  }}/>:activeEditor?null:preview?<Flex direction="column" flexGrow="1" minHeight="0">
                    <Grid columns="minmax(0, 1fr) auto" align="start" px="3" py="2" gap="2">
                      <Flex align="center" justify="between" wrap="wrap" gap="2" minHeight="var(--space-6)">
                        <Box minWidth="0" maxWidth="100%"><Text as="div" truncate title={preview.path}><Code>{preview.path}</Code></Text></Box>
                        <Flex align="center" wrap="wrap" gap="2" minWidth="0" maxWidth="100%">
                          {!imageFile.test(preview.path)&&(!markdownFile||viewSource)&&<Button size="1" variant="ghost" color="gray" aria-pressed={previewWrap??prefs.wrap} onClick={()=>setPreviewWrap(!(previewWrap??prefs.wrap))}>Wrap lines</Button>}
                          {!preview.runId&&canEditFile(preview.path)&&<Button size="1" variant="soft" onClick={()=>void openEditor(preview.path,preview.line)} disabled={openingEditor}>Edit file</Button>}
                          {markdownFile&&<Button size="1" variant="soft" onClick={()=>setViewSource(!viewSource)}>{viewSource?'Preview':'Source'}</Button>}
                          {chat&&!chat.archived&&!preview.runId&&(!imageFile.test(preview.path)||attachableImage.test(preview.path))&&<Button size="1" variant="soft" disabled={(attachments[chat.id]?.length||0)>=5} onClick={()=>previewAttachment(preview.path)}>Add reference</Button>}
                        </Flex>
                      </Flex>
                      <CloseControl label="Close file preview" onClick={()=>setPreview(undefined)}/>
                    </Grid><Separator size="4"/>
                    <Box key={preview.path} overflow="auto" role="region" aria-label="File preview" tabIndex={0} style={{flex:'1 1 0%',minHeight:0,minWidth:0}}><Box p="3">
                      {pdfFile.test(preview.path)&&<Text as="div" size="1" color="gray" mb="2">Extracted PDF text · Choose Add reference to review a line range.</Text>}
                      {imageFile.test(preview.path)
                        ? <PreviewImage key={preview.path} src={localImage('',preview.path.split('/').map(encodeURIComponent).join('/'),preview.runId)} alt={preview.path}/>
                        : markdownFile&&!viewSource
                        ? <FormattedMarkdown text={preview.text} size={prefs.font} onFileLink={followFileLink} resolveImage={(link)=>localImage(preview.path,link,preview.runId)}/>
                        : <FileSource path={preview.path} text={preview.text} line={preview.line} mark={previewMatch} wrap={previewWrap??prefs.wrap} font={prefs.font}/>}
                    </Box></Box>
                  </Flex>:chat?<Flex direction="column" flexGrow="1" minHeight="0"
                    role={currentChatTab?'tabpanel':undefined} tabIndex={currentChatTab?0:undefined}
                    id={currentChatTab?tabPanelId('chat',currentChatTab):undefined}
                    aria-labelledby={currentChatTab?tabId('chat',currentChatTab):undefined}>
                    <Flex align="center" justify="between" px="3" py="2" gap="2" style={top}><Box minWidth="0"><Heading size="2" truncate>{chat.title}</Heading><Text size="1" color="gray">{managed.items&&!managed.items.some(s=>s.id===chat.id)?'Legacy · ':''}{model==='GPT'?'Pi · ChatGPT plan':'Pi · Claude subscription'}</Text></Box><Flex align="center" gap="2"><ChatContextMeter samples={chat.context_seed?[]:chat.messages.flatMap(message=>message.context_usage?[message.context_usage]:[])} selection={model}/>{nativeApp&&<Glyph size="1" label="Pi session history" onClick={()=>setPiHistory(true)}><GitBranch size={14}/></Glyph>}{chat.context_seed&&<Badge variant="soft" color="green">Fresh context</Badge>}{chat.branch&&<Button size="1" variant="soft" aria-label="Open source reply" onClick={()=>{if(chat.branch)openReply(chat.branch.chat_id,chat.branch.message_count-1);}}><GitFork size={13}/> Source reply</Button>}{prefs.review!=='Off'&&<Badge variant="outline">Review with {prefs.review}</Badge>}{project&&<Glyph size="1" label="Connector approval history" onClick={()=>setApprovalHistoryChat(chat.id)}><History size={14}/></Glyph>}{showChatActions(chat)}</Flex></Flex>
                    {managed.view&&managed.base&&<NativeControls view={managed.view} base={managed.base} onError={showProblem}
                      onRecoverInput={!chat.archived&&!chat.busy&&!managed.view.owner?.busy&&!terminalOwns&&!submitting
                        ?input=>void recoverChatInput(input):undefined}/>}
                    {nativeApp&&project&&workspaceRole.layout!=='development'&&<Flex gap="2" px="3" py="1"><Button size="1" variant={roleDesk?'ghost':'soft'} onClick={()=>setRoleDesk(false)}>Conversation</Button><Button size="1" variant={roleDesk?'soft':'ghost'} onClick={()=>setRoleDesk(true)}>{workspaceRole.homeLabel}</Button></Flex>}
                    {roleDesk&&nativeApp&&project&&WorkspacePanel?<Box overflowY="auto" p="3" style={{flex:'1 1 0%',minHeight:0}}><WorkspacePanel manager={chat?.role==='Manager'} key={project.id} project={project.id} name={project.name} student={workspaceRole.layout==='study'} files={files} session={chat.id} provider={chat.model} onReply={()=>setRoleDesk(false)}/></Box>:<>
                    {chatRuns.length>0&&<Box role="region" aria-label="Runs in this chat" style={{maxHeight:'27%',overflow:'auto',borderBottom:'1px solid var(--gray-a5)'}}><Box px="3" pt="2"><Text size="1" weight="medium" color="gray">Runs in this chat</Text></Box>{chatRuns.map((entry)=>runRow(entry,true))}</Box>}
                    <Box overflowY="auto" overflowX="hidden" style={{flex:'1 1 0%',minHeight:0,minWidth:0}} onScroll={event=>{
                      const viewport=event.currentTarget;
                      stickToLatest.current=viewport.scrollHeight-viewport.clientHeight-viewport.scrollTop<48;
                    }}><Flex direction="column" gap="3" px="3" py="3" role="log" aria-label="Messages">
                      {managed.view&&<NativeEntries openOrigin={openOrigin} view={managed.view} font={prefs.font} image={url=>localImage('',url)}/>}
                      {chat.messages.map((message,index)=>{
                        if(managed.view&&['You','GPT','Claude'].includes(message.speaker)&&!message.exchange&&!message.run_id
                          &&(!message.request_id||/^[0-9a-f]{32}$/.test(message.request_id)))return null;
                        const repeats=scheduleGroups.get(index);
                        if(repeats===0 && expandedSchedules!==chat.id)return null;
                        if(repeats && expandedSchedules!==chat.id)return <Button key={index} id={'reply-'+chat.id+'-'+index} size="1" variant="ghost" onClick={()=>setExpandedSchedules(chat.id)}>Show {repeats} identical scheduled reports · {message.text.slice(0,70)}</Button>;
                        const entry=message.run_id?scopedRuns.find(item=>item.id===message.run_id):undefined;
                        const watchedQuestion=message.idle_for_exchange?chat.messages.findIndex(item=>item.exchange?.id===message.idle_for_exchange):-1;
                        const questionRun=message.exchange?.run_id?state.runs.find(item=>item.id===message.exchange?.run_id):undefined;
                        const runLink=questionRun?<Button size="1" variant="soft" onClick={()=>{
                          if((questionRun.project_id||'')!==projectId)chooseProject(questionRun.project_id||'');
                          openRun(questionRun,'Run');
                        }}><Activity size={14}/> Open linked run</Button>:entry&&<Button size="2" color="gray" variant="outline" onClick={()=>openRun(entry)}><Activity size={15}/> Open run</Button>;
                        if(message.request_id&&/^(background|watch|decision|assignment):/.test(message.request_id))return <Flex key={index} id={'reply-'+chat.id+'-'+index} gap="2" align="center" wrap="wrap">
                          <ListChecks size={16}/><Text size="2">{message.text}</Text>
                          {nativeApp&&<Button size="1" variant="ghost" onClick={()=>setModal('background-tasks')}>View tasks</Button>}
                        </Flex>;
                        if(message.speaker==='You')return <Flex key={index} id={'reply-'+chat.id+'-'+index} justify="end">
                          <Flex direction="column" gap="1" align="end" maxWidth="min(82%, 44rem)" minWidth="0">
                            <Text size="1" color="gray" weight="medium">{message.request_id?.startsWith('schedule:')?'Scheduled prompt':'You'}</Text>
                            <Box data-user-message="" px="3" py="2" maxWidth="100%">
                              <Text as="div" size="2" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',fontSize:prefs.font}}>{message.text}</Text>
                            </Box>
                            {message.references?.length ? <Flex gap="1" wrap="wrap" justify="end">{message.references.map((reference,index)=><Button key={index} size="1" variant="soft" color="gray"
                              aria-label={typeof reference!=='string'&&!isIntegrationReference(reference)&&reference.image?'Open approved image '+reference.path:undefined}
                              onClick={()=>{
                                if(isIntegrationReference(reference))setInspectedRecord(reference);
                                else if(typeof reference!=='string'&&reference.image)void openSentImage(chat.id,reference);
                                else void readFile(referencePath(reference),undefined,typeof reference==='string'?undefined:reference.start_line??undefined);
                              }}><Paperclip size={12}/>{referenceLabel(reference)}</Button>)}</Flex> : null}
                            {message.reference_context&&<Button size="1" variant="ghost" color="gray" onClick={()=>setSentExcerpt(message.reference_context)}>View sent text</Button>}
                            {entry?.assigned_by===chat.id&&<RunStatus run={entry}/>}
                            {runLink}
                          </Flex>
                        </Flex>;
                        const modelReply=message.speaker==='GPT'||message.speaker==='Claude';
                        const related=message.related_chat?state.chats.find(candidate=>candidate.id===message.related_chat):undefined;
                        const offer=message.task_offer;
                        return <Flex key={index} id={'reply-'+chat.id+'-'+index} gap="2" align="start">
                          <Avatar size="1" fallback={message.speaker==='GPT'?'G':message.speaker==='Claude'?'C':'T'} color="gray" variant="soft"/>
                          <Flex direction="column" gap="1" align="start" minWidth="0">
                            <Flex gap="2" align="center">
                              <Text size="2" weight="bold">{message.speaker==='Workbench'?'Tiller':message.speaker}</Text>
                              {modelReply&&<Flex gap="1">
                                <Glyph label={message.saved?'Remove saved reply':'Save reply'} pressed={Boolean(message.saved)} disabled={replyAction} onClick={()=>void handleReply(chat,index,'save')}><Bookmark size={13} fill={message.saved?'currentColor':'none'}/></Glyph>
                                <Glyph label="Branch from reply" disabled={replyAction} onClick={()=>void handleReply(chat,index,'branch')}><GitFork size={13}/></Glyph>
                                {message.context_usage?.capture_id&&<PiContextInspector id={message.context_usage.capture_id} model={message.context_usage.model} earlier={previousChatCaptures.get(index)} choices={captureChoices} compact/>}
                              </Flex>}
                            </Flex>
                            {entry?.mode==='Build'&&['Completed','Ready to apply','Blocked','Paused','Cancelled'].includes(entry.status)&&lastRunMessage.get(entry.id)===index&&
                              <RunHandoff run={entry} compact revision={handoffRevision} onFile={project?(path,working)=>void readFile(path,working?undefined:entry.id):undefined} onChanges={()=>openRun(entry,'Changes')} onApplied={refreshHandoff}/>}
                            {message.exchange?<SessionExchangeCard chatId={chat.id} exchange={message.exchange} font={prefs.font} onOpen={related?()=>openChat(related):undefined}/>
                              :<FormattedMarkdown text={message.text} size={prefs.font} resolveImage={(link)=>localImage('',link,message.run_id)}/>}
                            {watchedQuestion>=0&&<Button size="1" variant="soft" onClick={()=>openReply(chat.id,watchedQuestion)}>View original question</Button>}
                            {related&&!message.exchange&&<Button size="1" variant="soft" color="gray" onClick={()=>openChat(related)}>
                              <MessageSquare size={13}/> Open {related.title}
                            </Button>}
                            {offer&&!chat.archived&&<Flex align="start" direction="column" gap="2">
                              <Text size="2" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{offer.goal}</Text>
                              <Button size="2" onClick={()=>{
                                setPendingProjectTask({task:offer.goal,model:offer.model,sourceChatId:chat.id,sourceText:''});
                                setModal('run-destination');
                              }}>Choose project</Button>
                            </Flex>}
                            {entry?.assigned_by===chat.id&&<RunStatus run={entry}/>}
                            {runLink}
                          </Flex>
                        </Flex>;
                      })}
                      {chat.busy&&liveReply?.chatId===chat.id&&liveReply.retry&&<PiRetryNotice key={liveReply.retry.id}
                        retry={liveReply.retry} busy={submitting} onCancel={id=>void steerChat('abort_retry',id)}/>}
                      {chat.busy&&liveReply?.chatId===chat.id&&liveReply.pending&&
                        liveReply.pending.steering+liveReply.pending.follow_up>0&&<Flex gap="2" wrap="wrap" role="status">
                        {liveReply.pending.steering>0&&<Text size="2" color="gray">{liveReply.pending.steering} queued to steer</Text>}
                        {liveReply.pending.follow_up>0&&<Text size="2" color="gray">{liveReply.pending.follow_up} queued to follow up</Text>}
                      </Flex>}
                      {chat.busy&&liveReply?.chatId===chat.id&&liveReply.activity&&!managed.view?.owner?.active_tools?.length&&<Text size="2" color="gray">{liveReply.activity}</Text>}
                      {chat.busy&&(liveReply?.chatId===chat.id&&liveReply.text
                        ?<Flex direction="column" gap="1" aria-label="Reply in progress" aria-live="off">
                          <Text size="2" weight="bold">{chat.model}</Text>
                          <FormattedMarkdown text={liveReply.text} size={prefs.font}/>
                        </Flex>
                        :<Text role="status" size="2" color="gray">Waiting for {chat.model}…</Text>)}
                      <div ref={bottom}/>
                    </Flex></Box></>}
                    {project&&<ConnectorApprovals key={chat.id} chat={chat.id} busy={chat.busy}
                      runs={chatRuns.filter(running).map(entry=>entry.id)} nativeApp={nativeApp} announcementNonces={connectorAnnouncementNonces} composer={composer}/>}
                    {chat.archived?<Flex px="3" py="2" align="center" justify="between" gap="2">
                      <Text size="2" color="gray">Archived chat</Text>
                      <Button size="1" variant="soft" onClick={()=>void updateChat(chat,{action:'archive',archived:false}).catch(showProblem)}>Restore chat</Button>
                    </Flex>:<Box px="3" py="2"><form onSubmit={(e)=>{e.preventDefault();void send();}}>
                      {queued[chat.id]&&<Flex align="center" gap="2" mb="2">
                        <Badge size="1" color={queueErrors[chat.id]||!chat.busy&&chat.retry_message!==undefined?'amber':'gray'}>{queueErrors[chat.id]?'Queue paused':!chat.busy&&chat.retry_message!==undefined?'Queue held':'Queued'}</Badge>
                        <Text size="1" color="gray" truncate style={{flex:1}}>{queueErrors[chat.id]||queued[chat.id].text}</Text>
                        {queueErrors[chat.id]&&<>
                          <Button type="button" size="1" variant="soft" onClick={()=>setQueueErrors(previous=>({...previous,[chat.id]:''}))}>Try queued reply</Button>
                          <Button type="button" size="1" variant="soft" disabled={!!drafts[chat.id]?.trim()||!!attachments[chat.id]?.length} onClick={()=>editQueued(chat.id,queued[chat.id])}>Edit queued reply</Button>
                        </>}
                        {!chat.busy&&chat.retry_message!==undefined&&!releasedQueue[chat.id]&&<Button type="button" size="1" variant="soft" onClick={()=>setReleasedQueue(previous=>({...previous,[chat.id]:true}))}>Send queued instead</Button>}
                        <Glyph label="Remove queued message" disabled={submittingQueued.current.has(chat.id)} onClick={()=>{
                          if(submittingQueued.current.has(chat.id))return;
                          removeQueued(chat.id,queued[chat.id].request_id);
                        }}><X size={13}/></Glyph>
                      </Flex>}
                      {!!attachments[chat.id]?.length&&<Flex wrap="wrap" gap="2" mb="2">{attachments[chat.id].map((reference,index)=><Badge key={index} color="gray" variant="soft">
                        <Button type="button" size="1" variant="ghost" color="gray" onClick={()=>{
                          if(isIntegrationReference(reference))setInspectedRecord(reference);
                          else previewAttachment(referencePath(reference),typeof reference==='string'?undefined:reference.start_line??undefined,typeof reference==='string'?undefined:reference.end_line??undefined,index);
                        }}><Paperclip size={12}/><Text truncate title={referenceLabel(reference)}>{referenceLabel(reference)}</Text></Button><Glyph label={'Remove attachment '+referenceLabel(reference)} onClick={()=>detachFile(index)}><X size={12}/></Glyph>
                      </Badge>)}</Flex>}
                      {piCommandsVisible&&<Flex direction="column" gap="1" p="2" mb="2" role="listbox" id="tiller-pi-commands" aria-label="Pi command suggestions" className="tiller-exchange">
                        {piCommandOptions.map((item,index)=><Button key={item.command+index} id={`tiller-pi-command-${index}`} type="button" role="option"
                          aria-selected={index===piCommandIndex} tabIndex={-1} variant={index===piCommandIndex?'soft':'ghost'} color="gray" size="2"
                          style={{justifyContent:'flex-start'}} onMouseDown={event=>event.preventDefault()} onClick={()=>choosePiCommand(item.command)}>
                          <Code>{item.command}</Code>{item.description&&<Text truncate size="1" color="gray">{item.description}</Text>}
                        </Button>)}
                      </Flex>}
                      {workspaceActions.length>0&&!drafts[chat.id]&&!chat.busy&&!chat.archived&&<Flex gap="2" mb="2" wrap="wrap" aria-label={prefs.workspaceRole+' actions'}>
                        {workspaceActions.map(([label,prompt])=><Button key={label} type="button" variant="soft" color="gray" size="1" onClick={()=>{
                          setDrafts(previous=>({...previous,[chat.id]:prompt}));
                          composer.current?.focus();
                        }}>{label}</Button>)}
                      </Flex>}
                      <TextArea ref={composer} disabled={terminalOwns} size="2" variant="surface" resize="vertical" rows={2} aria-label="Chat message"
                        aria-controls={piCommandsVisible?'tiller-pi-commands':undefined} aria-autocomplete={piCommandsVisible?'list':undefined}
                        aria-activedescendant={piCommandsVisible&&piCommandIndex>=0?`tiller-pi-command-${piCommandIndex}`:undefined}
                        value={drafts[chat.id]||''} placeholder="Ask a question or describe a task…" onChange={(e)=>{
                          const value=e.target.value;
                          setDrafts((old)=>({...old,[chat.id]:value}));setPiCommandIndex(-1);setDismissedCommand('');
                        }} onKeyDown={(e)=>{
                        if(e.nativeEvent.isComposing||e.nativeEvent.keyCode===229)return;
                        if(piCommandsVisible){
                          if(e.key==='Escape'){e.preventDefault();setDismissedCommand(piCommandDraft);setPiCommandIndex(-1);return;}
                          if(e.key==='ArrowDown'||e.key==='ArrowUp'){
                            e.preventDefault();const direction=e.key==='ArrowDown'?1:-1;
                            setPiCommandIndex(index=>index<0?(direction>0?0:piCommandOptions.length-1)
                              :(index+direction+piCommandOptions.length)%piCommandOptions.length);
                            return;
                          }
                          const picked=piCommandOptions[piCommandIndex];
                          if(picked&&!e.shiftKey&&!e.metaKey&&!e.ctrlKey&&(e.key==='Enter'||e.key==='Tab')){
                            e.preventDefault();choosePiCommand(picked.command);return;
                          }
                        }
                        if(e.key==='Enter'&&!e.shiftKey&&(prefs.enterSends||e.ctrlKey||e.metaKey)){
                          e.preventDefault();
                          if(!submitting&&!queued[chat.id])e.currentTarget.form?.requestSubmit();
                        }
                        if(projectId&&e.key==='@'&&(attachments[chat.id]?.length||0)<5&&(!e.currentTarget.selectionStart||/\s/.test(e.currentTarget.value[e.currentTarget.selectionStart-1]))){e.preventDefault();setModal('reference');}}}/>
                      <Flex mt="2" align="center" wrap="wrap" gap="2">
                        {nativeApp&&project&&<Glyph size="2" label="Pi skills and prompts" onClick={()=>setPiPicker(true)}><LibraryBig size={14}/></Glyph>}
                        <Glyph size="2" label="Ask another session" onClick={()=>openSection('session-directory')}><Users size={14}/></Glyph>
                        <Glyph size="2" label="Attach project file" disabled={!projectId||(attachments[chat.id]?.length||0)>=5} onClick={()=>setModal('reference')}><Paperclip size={14}/></Glyph>
                        <Button type="button" size="2" variant="ghost" color="gray" disabled={submitting||chat.busy||!!queued[chat.id]}
                          onClick={()=>setContextPreviewId(chat.id)}>Preview chat input</Button>
                        <Flex align="center" gap="1"><Text size="1" color="gray">Chat</Text><ProviderPicker size="2" label="Chat model" value={model} disabled={savingProvider} onChange={value=>void chooseChatProvider(chat.id,value)}/></Flex>
                        <Flex align="center" gap="1"><Text size="1" color="gray">Run</Text><ProviderPicker size="2" label="Run model" value={runModels[chat.id]||defaultRunProvider} onChange={(value)=>setRunModels((old)=>({...old,[chat.id]:value}))}/></Flex>
                        <Choice size="2" label="Run mode" value={defaultRunMode} items={[[ 'Build','Build' ],[ 'Plan','Plan only' ],[ 'Review','Review' ]]} onChange={(mode)=>setModes((old)=>({...old,[chat.id]:mode}))}/>
                        {project&&defaultRunMode==='Build'&&<Choice size="2" label="Chat edit delivery" value={prefs.delivery} items={deliveryChoices} onChange={delivery=>updatePrefs({delivery})}/>}
                        <Flex gap="1" align="center"><Switch size="1" checked={auto[chat.id]??prefs.autoRun} aria-label="Auto-start" onCheckedChange={(value)=>setAuto((old)=>({...old,[chat.id]:value}))}/><Text size="1" color="gray">Agent tools</Text></Flex>
                        <Flex flexGrow="1"/>
                        {chat.busy&&liveInputReady&&<Flex gap="2">
                          <Button type="button" size="2" variant="ghost" disabled={submitting||!drafts[chat.id]?.trim()||!!attachments[chat.id]?.length} onClick={()=>void steerChat('follow_up')}>Follow up after this task</Button>
                        </Flex>}
                        {chat.busy&&<Button type="button" size="2" variant="soft" color="red" disabled={submitting} onClick={()=>void chatReply('stop')}>Stop reply</Button>}
                        {!chat.busy&&chat.retry_message!==undefined&&<Button type="button" size="2" variant="soft" title={`Retry the original request with ${model}`} disabled={submitting||releasedQueue[chat.id]} onClick={()=>void chatReply('retry')}>Retry reply</Button>}
                        <Button type="button" size="2" variant="soft" disabled={submitting||chat.busy} onClick={()=>void send(true)}><Play size={12}/> Start run</Button>
                        <Button size="2" title={(chat.busy?(usePiBusyInput?'Steer':'Queue'):'Send')+(prefs.enterSends?' (Enter)':' (Ctrl or Command + Enter)')} data-tiller-accent-fill="send" disabled={submitting||!!queued[chat.id]}>{chat.busy?(usePiBusyInput?'Steer':'Queue'):'Send'} <ArrowUp size={13}/></Button>
                      </Flex>
                    </form></Box>}
                  </Flex>:workspaceRole.layout!=='development'?<Box overflowY="auto" p="4">
                    <Flex direction="column" gap="4" maxWidth="42rem" mx="auto" aria-label={prefs.workspaceRole+' home'}>
                      <Box><Text size="2" color="gray">{project?.name||'Calendar fixture'}</Text>
                        <Heading size="5">{workspaceRole.homeTitle}</Heading></Box>
                      {nativeApp&&project&&WorkspacePanel&&<WorkspacePanel manager={activeChats.at(-1)?.role==='Manager'} key={project.id} project={project.id} name={project.name} student={workspaceRole.layout==='study'} files={files} session={activeChats.at(-1)?.id||''} provider={activeChats.at(-1)?.model||model} onReply={()=>{const owner=activeChats.at(-1);if(owner)openChat(owner);setRoleDesk(false)}}/>}
                      <Flex gap="2" wrap="wrap">{workspaceActions.map(([label,prompt])=><Button key={label} variant="soft"
                        onClick={()=>void newChat(prompt)}>{label}</Button>)}</Flex>
                      <Flex gap="2" wrap="wrap">
                        <Button variant="outline" onClick={()=>void newChat()}><Plus size={15}/> New chat</Button>
                        {project&&<Button variant="outline" onClick={()=>setModal('file-search')}><Search size={15}/>
                          {workspaceRole.searchLabel}</Button>}
                        <Button variant="outline" onClick={()=>setModal('saved')}><Bookmark size={15}/> Saved replies</Button>
                      </Flex>
                      {activeChats.length>0&&<Flex direction="column" align="start" gap="2"><Heading size="2">
                        {workspaceRole.chatHeading}</Heading>
                        {activeChats.slice(-6).reverse().map(entry=><Button key={entry.id} variant="ghost" color="gray"
                          onClick={()=>openChat(entry)}><MessageSquare size={14}/><Text truncate>{entry.title}</Text></Button>)}</Flex>}
                    </Flex>
                  </Box>:<Flex flexGrow="1" direction="column" align="center" justify="center" gap="2" p="3">
                    <Avatar size="3" fallback={<MessageSquare size={18}/>} color="gray" variant="soft"/>
                    <Heading size="4">{project?.name||'Calendar fixture'}</Heading>
                    <Flex gap="2" mt="1"><Button size="2" onClick={()=>void newChat()}><Plus size={15}/> New chat</Button>{activeChats.length>0&&<Button size="2" color="gray" variant="soft" onClick={()=>openChat(activeChats.at(-1)!)}>Resume latest chat</Button>}</Flex>
                  </Flex>}
                </Flex>
              </Panel>
              {consolePanel&&<PanelSeparator onPointerDownCapture={finishDivider('consoleHeight',-1)} aria-label="Resize terminal dock" style={{background:'var(--gray-a5)',height:1}}/>}{consolePanel}
            </Group>
          </Panel>
          {!narrow&&prefs.dock==='right'&&inspectPanel&&<PanelSeparator onPointerDownCapture={finishDivider('inspectWidth',-1)} aria-label="Resize inspector" style={divider}/>}
          {!narrow&&prefs.dock==='right'&&inspectPanel}
        </Group>
      </Flex>

      <Flex align="center" height="25px" px="2" gap="2" role="region" aria-label="Workspace status"
        data-tiller-pane="status" tabIndex={-1} style={{background:'var(--color-panel-solid)',borderTop:'1px solid var(--gray-a5)',flexShrink:0}}>
        <Text size="1" color="gray"><Circle size={8} fill="currentColor"/> Local</Text><Text size="1" color="gray">{scopedRuns.filter(run=>run.status!=='Queued'&&(running(run)||run.status==='Delivering')).length} active</Text>{!!attentionCount&&<Button type="button" size="1" variant="soft" color="amber" onClick={()=>{setQueueView('attention');setModal('run-queue');}}>{attentionCount} need attention</Button>}<Flex flexGrow="1"/>
        <Button color="gray" variant="ghost" size="1" onClick={()=>setModal('find')}><Kbd>Ctrl P</Kbd> Files</Button><Button color="gray" variant="ghost" size="1" onClick={()=>setModal('appearance')}>{prefs.density}</Button>
      </Flex>
      {narrow&&narrowPane==='sidebar'&&sidebarPanel&&<Dialog title={sidebar} onClose={()=>setNarrowPane(undefined)}><Box height="65vh">{sidebarPanel.props.children}</Box></Dialog>}
      {narrow&&narrowPane==='inspector'&&<Dialog title="Run details" onClose={()=>setNarrowPane(undefined)}>{inspectPanel?<Box height="65vh">{inspectPanel.props.children}</Box>:<Text>Select a run to inspect its evidence.</Text>}</Dialog>}
      {chooseRole&&<Dialog title="What are you here to do?" onClose={()=>switchRole('Developer')}><WorkspaceRolePicker firstRun value="developer" onChange={role=>switchRole(workspaceDefinitions[role].label)}/></Dialog>}
      {modal==='appearance'&&<Appearance prefs={prefs} update={(next)=>{
        updatePrefs(next);
        if(next.inspectWidth!==undefined)setLayoutRevision((revision)=>revision+1);
      }} reset={()=>{
        const {workspaceRole,theme,density,menuSpacing,accent,font,dock,wrap,sidebar,inspector,console,inspectWidth}=defaults;
        updatePrefs({workspaceRole,theme,density,menuSpacing,accent,font,dock,wrap,sidebar,inspector,console,inspectWidth});
        setPreviewWrap(undefined);setLayoutRevision(revision=>revision+1);
      }} onClose={()=>setModal(undefined)}/>}
      {approvalHistoryChat&&project&&<ConnectorHistory project={project} chat={approvalHistoryChat} onClose={()=>setApprovalHistoryChat(undefined)}/>}
      {chat&&contextPreviewId===chat.id&&<ChatInputPreview key={chat.id} chatId={chat.id} draft={drafts[chat.id]||''} model={model}
        references={attachments[chat.id]||emptyReferences} onTrimmed={()=>void refresh()} onClose={()=>setContextPreviewId(undefined)}
        onSent={()=>{setDrafts(old=>({...old,[chat.id]:''}));setAttachments(old=>({...old,[chat.id]:[]}));setContextPreviewId(undefined);void refresh();}}/>}
      {sentImage&&<Dialog title="Approved image" subtitle={sentImage.path} onClose={()=>setSentImage(undefined)} maxWidth="740px">
        {sentImage.error?<Callout.Root size="1" color="red" role="alert"><Callout.Text>{sentImage.error}</Callout.Text></Callout.Root>:
          sentImage.url?<img src={sentImage.url} alt={sentImage.path} style={{display:'block',maxWidth:'100%',maxHeight:'65vh',margin:'auto',objectFit:'contain'}}/>:
          <Text size="2" role="status">Loading approved image…</Text>}
      </Dialog>}
      {piHistory&&chat&&<PiSessionHistory key={chat.id} chat={chat} onClose={()=>setPiHistory(false)} onFork={fork=>{
        setPiHistory(false);openChat(fork);void refresh();
      }}/>}
      {piPicker&&chat&&project&&<PiResourcePicker project={project} onClose={()=>setPiPicker(false)} onPick={command=>{
        setDrafts(current=>({...current,[chat.id]:`${command} ${current[chat.id]||''}`}));
        setPiPicker(false);requestAnimationFrame(()=>composer.current?.focus());
      }}/>}
      {sentExcerpt&&<Dialog title="Sent references" onClose={()=>setSentExcerpt(undefined)} maxWidth="620px">
        <pre tabIndex={0} style={{margin:0,whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:'50vh',overflow:'auto'}}>{sentExcerpt}</pre>
      </Dialog>}
      {referenceTarget&&<ReferencePreview key={JSON.stringify(referenceTarget)} target={referenceTarget} onClose={()=>setReferenceTarget(undefined)} onAttach={attachFile}/>}
      {discardEditor&&<Dialog title="Discard edits" subtitle={'Close '+discardEditor.path+' and discard its unsaved changes?'} onClose={()=>setDiscardEditor(undefined)}
        onCloseAutoFocus={event=>{
          event.preventDefault();
          requestAnimationFrame(()=>document.getElementById(tabId('file',discardEditor.id))?.focus());
        }}>
        <Flex justify="end" gap="2"><Button color="gray" variant="soft" onClick={()=>setDiscardEditor(undefined)}>Keep editing</Button><Button color="red" onClick={()=>closeEditor(discardEditor,true)}>Discard changes</Button></Flex>
      </Dialog>}
      {originalEntry&&<Dialog title="Original Pi entry" onClose={()=>{setLookup(undefined);setOriginalEntry(undefined);}}>
        <Text size="2">{originalEntry.role||originalEntry.kind} · {originalEntry.entry}{originalEntry.model&&' · '+originalEntry.model}</Text>
        {originalEntry.calls.map((call,i)=><Text as="p" key={i}>{call.name}{call.path&&' · '+call.path}</Text>)}
        {originalEntry.tool&&<Text as="p">{originalEntry.tool}</Text>}
        {originalEntry.text&&<FormattedMarkdown text={originalEntry.text} size={prefs.font} resolveImage={url=>localImage('',url)}/>}
      </Dialog>}
      {modal==='background-tasks'&&chat&&<BackgroundTasks key={chat.id} chat={chat} onClose={()=>setModal(undefined)}/>}
      {modal==='session-schedules'&&chat&&!chat.archived&&<SessionSchedules key={chat.id} chat={chat} onClose={()=>setModal(undefined)}/>}
      {modal==='session-overview'&&chat&&<SessionOverview chat={chat} runs={chatRuns} workspace={state}
        onClose={()=>setModal(undefined)} onOpenChat={entry=>{openChat(entry);setModal(undefined);}}
        onOpenRun={(entry,view)=>{openRun(entry,view);setModal(undefined);}}/>}
      {modal==='run-queue'&&<RunQueue workspace={state} initialView={queueView} onClose={()=>setModal(undefined)} onOpen={(entry,action)=>{
        const parent=state.chats.find(chat=>chat.id===entry.chat_id);
        if(parent)openChat(parent);
        else chooseProject(entry.project_id||'');
        openRun(entry,action==='plan'?'Plan':action==='changes'?'Changes':action==='result'?'Context':action==='failure'&&(entry.test_command||entry.checks)?'Checks':'Run');
        if(action==='plan')setApprovalId(entry.id);
        setSidebar('Runs');setModal(undefined);
      }}/>}
      {modal==='connections'&&<Connections status={status} login={login} onConnect={(provider)=>void connect(provider)} onRefresh={()=>void refreshConnections()} onClose={()=>setModal(undefined)}/>}
      {(modal==='project-new'||modal==='project-edit')&&<ProjectSettings project={modal==='project-edit'?project:undefined} onSave={saveProject} onRootsChanged={()=>void refresh()} onClose={()=>{setModal(undefined);if(modal==='project-new')setPendingProjectTask(undefined);}}/>}
      {modal==='workspace-backup'&&<WorkspaceBackup onClose={()=>setModal(undefined)} onImport={()=>void refresh()} onManage={()=>setModal('project-manager')}/>}
      {modal==='project-manager'&&<ProjectManager projects={state.projects} active={projectId} onClose={()=>setModal(undefined)} onUpdate={projects=>{
        void refresh();
        if(projects.some(entry=>entry.id===projectId&&entry.archived))chooseProject('');
      }}/>}
      {modal==='run-destination'&&pendingProjectTask&&<Dialog title="Choose a project for this build" subtitle="Your task is ready. Choose the folder where the changes should go." onClose={()=>{setModal(undefined);setPendingProjectTask(undefined);}}>
        <Flex direction="column" gap="3">
          <Text size="2" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{pendingProjectTask.task}</Text>
          {state.projects.some(entry=>!entry.archived)&&<ScrollArea style={{maxHeight:240}}><Flex direction="column" gap="2" p="1">
            {state.projects.filter(entry=>!entry.archived).map(entry=><Button key={entry.id} type="button" variant="soft" color="gray" size="2"
              style={{justifyContent:'start'}} onClick={()=>{chooseProject(entry.id);setModal('project-run');}}>
              <Text truncate>{entry.name}</Text>
            </Button>)}
          </Flex></ScrollArea>}
          <Flex justify="end"><Button type="button" size="2" onClick={()=>setModal('project-new')}><Plus size={14}/> Add project</Button></Flex>
        </Flex>
      </Dialog>}
      {modal==='project-run'&&project&&<ProjectRunDialog key={project.id} project={project}
        model={pendingProjectTask?.model||(prefs.runProvider==='Chat'?prefs.model:prefs.runProvider)}
        defaultMode={pendingProjectTask?'Build':prefs.runMode} defaultTask={pendingProjectTask?.task}
        review={prefs.review} delivery={prefs.delivery}
        records={runRecords[project.id]||[]}
        onRemoveRecord={index=>setRunRecords(old=>({...old,[project.id]:(old[project.id]||[]).filter((_,item)=>item!==index)}))}
        onStart={startProjectRun} onClose={()=>{setModal(undefined);setPendingProjectTask(undefined);}}/>}
      {inspectedRecord&&<IntegrationRecordPreview reference={inspectedRecord} onClose={()=>setInspectedRecord(undefined)}/>}
      {modal==='saved'&&<SavedReplies chats={scopedChats} onOpen={openReply} onClose={()=>setModal(undefined)}/>}
      {modal==='chat-search'&&<ChatSearch chats={state.chats} projects={state.projects} onClose={()=>setModal(undefined)}
        onOpen={(entry,index)=>{openChat(entry);if(index!==undefined)setMessageTarget({id:entry.id,index});}}/>}
      {modal==='file-search'&&project&&<FileSearch key={project.id} project={project} onClose={()=>setModal(undefined)}
        onOpen={openFromExplorer} canEdit={canEditFile} onEdit={(path,line)=>void openEditor(path,line)}/>}
      {approval&&<PlanApproval key={approval.id} plan={proposalFor(approval)} model={runModels[approval.chat_id]||approval.model}
        onApprove={(plan,provider)=>approvePlan(approval,plan,provider)} onClose={()=>setApprovalId(undefined)}/>}
      {renameTarget&&<RenameChat key={renameTarget.id} chat={renameTarget} onClose={()=>setRenameId(undefined)} onSave={(title)=>updateChat(renameTarget,{action:'rename',title})}/>}
      {(modal==='commands'||modal==='find'||modal==='reference')&&<Palette key={modal} entries={modal==='commands'?commands:files
        .filter((path)=>modal!=='reference'||!imageFile.test(path)||attachableImage.test(path)).map((path)=>({label:path,hint:'File',action:()=>{if(modal==='reference')previewAttachment(path);else openFromExplorer(path);}}))}
        title={modal==='reference'?'Attach a project file':undefined} files={modal!=='commands'} onClose={()=>{
          setModal(undefined);
          if(modal==='reference')requestAnimationFrame(()=>composer.current?.focus());
        }}/>}
    </Flex>
  </Theme></SessionOriginContext.Provider>;
}
