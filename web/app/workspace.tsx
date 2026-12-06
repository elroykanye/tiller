'use client';

import {workspaceRoles,roleFor} from './workbench-appearance/workspace-definitions';
import type { Evidence } from './run-evidence';
import { VerificationPreflight, type VerificationReport } from './verification-preflight';

import { type CSSProperties, type FormEvent, type ReactNode, useEffect, useState } from 'react';
import { Badge, Box, Button, Callout, Code, Dialog as RadixDialog, Flex, Heading, IconButton, Kbd, ScrollArea, Select, Separator, Slider, Switch, Text, TextField, Tooltip } from '@radix-ui/themes';
import { AlertCircle, ArrowRight, Check, FolderOpen, X } from 'lucide-react';

export type Provider = 'GPT' | 'Claude';
export type Mode = 'Build' | 'Plan' | 'Review';
export type DeliveryMode = 'direct' | 'review' | 'automatic';
export type ProjectRouting = { switch_on_limit:boolean; token_budget?:number };
export type VersionReservation = {id:string;version:string;ticket:string;reserved_at_ms:number;released_at_ms?:number};
type ProjectRoot = {id:string;path:string;read:boolean;edit:boolean;command:boolean};
export type Project = { version_reservations?:VersionReservation[]; id: string; name: string; root: string; extra_roots?:ProjectRoot[]; check: string; verification_setup?:string; verification_runtimes?:Record<string,string>; backup_folder?:string; archived?: boolean; run_limit?:number; routing?:ProjectRouting };
export type TokenContext = {
  model:string;provider:string;context_window:number|null;context_tokens:number|null;resumed:boolean;compactions:number;
  stage?:Mode;
  worker_reused?:boolean;
  capture_id?:string;
  turn_usage?:{input:number;output:number;cacheRead:number;cacheWrite:number}|null;
};
export type ReviewedReference = {path:string;start_line:number|null;end_line:number|null;version:string;image?:boolean};
export type IntegrationReference = {integration:string;record_id:string;preview:string;version:string};
export type ProjectReference = string | ReviewedReference | IntegrationReference;
const integrationNames:Record<string,string>={github:'GitHub',slack:'Slack',jira:'Jira',gmail:'Gmail',calendar:'Calendar',linear:'Linear',figma:'Figma',confluence:'Confluence',bitbucket:'Bitbucket'};
export function isIntegrationReference(value:unknown):value is IntegrationReference {
  return !!value&&typeof value==='object'&&'integration' in value&&typeof value.integration==='string'
    &&Object.hasOwn(integrationNames,value.integration)&&'record_id' in value&&typeof value.record_id==='string'
    &&'preview' in value&&typeof value.preview==='string'&&'version' in value&&typeof value.version==='string';
}
export function referencePath(reference:ProjectReference){
  return typeof reference==='string'?reference:isIntegrationReference(reference)?reference.record_id:reference.path;
}
export function referenceLabel(reference:ProjectReference){
  if(isIntegrationReference(reference))return `${integrationNames[reference.integration]} · ${reference.record_id}`;
  const path=referencePath(reference);
  return typeof reference==='string'||reference.start_line===null?path:path+' · '+reference.start_line+'–'+reference.end_line;
}
export function isProjectReference(value:unknown):value is ProjectReference{
  return typeof value==='string'||isIntegrationReference(value)||(!!value&&typeof value==='object'
    &&'path' in value&&typeof value.path==='string'&&'version' in value&&typeof value.version==='string'
    &&(!('image' in value)||typeof value.image==='boolean')
    &&'start_line' in value&&(value.start_line===null||typeof value.start_line==='number')
    &&'end_line' in value&&(value.end_line===null||typeof value.end_line==='number'));
}
export type SessionExchange = {id:string;notify_when_idle?:boolean;idle_notice_at_ms?:number;run_id?:string;run_event?:number;incoming:boolean;status:'held'|'queued'|'pending'|'replied'|'failed';reply?:string|null;question:string;peer_title:string;peer_model:Provider;sent_at_ms?:number;answered_at_ms?:number};
export type Message = { idle_for_exchange?:string; speaker: string; text: string; run_id?: string; related_chat?:string; exchange?:SessionExchange; task_offer?:{goal:string;model:Provider}; references?: ProjectReference[]; reference_context?:string; saved?: boolean; request_id?:string;context_usage?:TokenContext };
export type SessionRole = 'Independent' | 'Manager' | 'Lane';
export type Chat = {agent_parent?:string;agent_kind?:string; role?:SessionRole;created_at_ms?:number; id: string; project_id?: string | null; title: string; model: Provider; busy: boolean; messages: Message[]; pinned?: boolean; archived?: boolean; retry_message?:number; context_seed?:boolean; branch?: {chat_id:string;message_count:number} };
export type RunToolActivity = {
  tool: string; model: Provider; path?: string | null; offset?: number | null; limit?: number | null;
  started_at_ms?: number | null; finished_at_ms?: number | null; duration_ms?: number | null; failed?: boolean | null;
};
export type ReviewReceipt = {criteria?:string;session_id:string;provider:string;head?:string|null;patch_sha256:string;finished_at_ms:number;verdict:string;findings:string};
export type Run = {assigned_by?:string; test_command?:string; verification_plan?:{setup:string;test:string;runtimes?:Record<string,string>}; routing_tokens?:number; fallback_from?:Provider; id: string; chat_id: string; project_id?: string | null; workspace_root?:string; goal: string; model: Provider; mode?: Mode; base_revision?: string; status: string; queue_order?:number; evidence?:Evidence; events: string[]; tool_activity?: Record<number,RunToolActivity>; checks: string; before: string; after: string; patch?: string; accepting_input?: boolean; review_pending?: boolean; instructions?: string[]; plan?: string; source_plan?: string; model_review?: string;review_receipt?:ReviewReceipt;earlier_reviews?:ReviewReceipt[];context_usage?:TokenContext[];reviewed_input?:string;delivery?:DeliveryMode;delivery_files?:Record<string,string>;verified_files?:string[] };
export type Workspace = { chats: Chat[]; runs: Run[]; projects: Project[] };
export type ConnectionStatus = { gpt: boolean; claude: boolean; problems?:Partial<Record<Provider,string|null>> };
export type Login = { pending?: boolean; connected?: boolean; url?: string; error?: string };
export type View = 'Run' | 'Plan' | 'Changes' | 'Checks' | 'Context';
export type Preferences = {
  workspaceRole: string;
  theme: 'graphite' | 'midnight' | 'light' | 'editor'; density: 'dense' | 'compact' | 'relaxed';
  accent: 'grass' | 'bronze' | 'brown' | 'blue'; font: number; navWidth: number; inspectWidth: number;
  consoleHeight: number; sidebar: boolean; inspector: boolean; console: boolean;
  menuSpacing: 'compact' | 'comfortable' | 'roomy';
  runMode: Mode; runProvider: Provider | 'Chat'; autoRun: boolean; enterSends: boolean;
  dock: 'left' | 'right'; wrap: boolean; verboseRun: boolean; review: Provider | 'Off'; model: Provider; delivery:DeliveryMode;
};

export const defaults: Preferences = {
  workspaceRole:'Developer',
  theme:'graphite', density:'compact', accent:'grass', font:14, navWidth:218, inspectWidth:395, consoleHeight:180,
  menuSpacing:'comfortable', runMode:'Build', runProvider:'Chat', autoRun:true, enterSends:true,
  sidebar:true, inspector:true, console:false, dock:'right', wrap:true, verboseRun:false, review:'Off', model:'Claude',delivery:'direct',
};

export async function request<T>(path: string, data?: object, headers?: Record<string,string>, signal?:AbortSignal): Promise<T> {
  const response = await fetch('/api/'+path, {
    cache:'no-store',
    signal,
    ...(data === undefined ? {} : {method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(data)}),
  });
  const result = await response.json().catch(()=>({}));
  if (!response.ok) throw new Error(result.error || `Local runner returned HTTP ${response.status}.`);
  return result as T;
}

export const running = (run: Run) => ['Queued','Running','Checking'].includes(run.status);
export const resumable = (run: Run) => ['Paused','Blocked'].includes(run.status);
export const deliveryChoices = [['direct','Edit files directly'],['review','Review patch before applying'],['automatic','Apply validated patch automatically']] as const;


export function Choice<T extends string>({ label, value, items, onChange, disabled, size='1' }: {
  label: string; value: T; items: readonly (readonly [T, string])[]; onChange: (value: T)=>void;disabled?:boolean;size?:'1'|'2';
}) {
  return <Select.Root disabled={disabled} size={size} value={value} onValueChange={(value)=>onChange(value as T)}>
    <Select.Trigger aria-label={label}/>
    <Select.Content>{items.map(([key,text])=><Select.Item key={key} value={key}>{text}</Select.Item>)}</Select.Content>
  </Select.Root>;
}

export function ProviderPicker({label,value,onChange,size,disabled}:{disabled?:boolean;label:string;value:Provider;onChange:(provider:Provider)=>void;size?:'1'|'2'}) {
  return <Choice disabled={disabled} size={size} label={label} value={value} items={[[ 'Claude','Claude' ],[ 'GPT','GPT' ]]} onChange={onChange}/>;
}

export function Glyph({label,children,onClick,pressed,disabled,indicator,size='1',tabIndex}:{
  label:string;children:ReactNode;onClick:()=>void;pressed?:boolean;disabled?:boolean;indicator?:boolean;size?:'1'|'2'|'3';tabIndex?:number;
}) {
  return <Tooltip content={label}><IconButton type="button" size={size} variant={pressed===true?'soft':'ghost'} color={pressed===true?undefined:'gray'} aria-label={label} aria-pressed={pressed} tabIndex={tabIndex} data-tiller-indicator={pressed&&indicator?'rail':undefined} disabled={disabled} onClick={onClick}>{children}</IconButton></Tooltip>;
}

export function CloseControl({label,onClick,disabled,size='2',tabIndex}:{
  label:string;onClick:()=>void;disabled?:boolean;size?:'1'|'2';tabIndex?:number;
}) {
  return <Tooltip content={label}><IconButton type="button" size={size} variant="ghost" color="gray"
    className="tiller-close-control" aria-label={label} tabIndex={tabIndex} disabled={disabled} onClick={onClick}>
    <X size={size==='1'?12:15}/>
  </IconButton></Tooltip>;
}

export function RunStatus({run}:{run:Run}) {
  if(run.status==='Completed'&&run.mode==='Build'&&run.project_id&&!run.delivery&&!run.verified_files?.length)
    return <Badge color="gray" variant="soft">Build saved</Badge>;
  if(run.status==='Completed'&&run.checks.startsWith('Verification skipped.'))return run.model_review==='Passed'
    ? <Badge color="green" variant="soft">Model reviewed</Badge> : <Badge color="gray" variant="soft">Completed · unverified</Badge>;
  const color=run.status==='Completed'?'green':run.status==='Blocked'?'red':running(run)||['Ready to apply','Delivering'].includes(run.status)?'amber':'gray';
  return <Badge color={color} variant="soft">{run.status==='Completed'&&<Check size={12}/>} {run.status}</Badge>;
}

export function WorkspaceSection({title,subtitle,onClose,children}:{title:string;subtitle?:string;onClose:()=>void;children:ReactNode}) {
  return <section aria-label={title} style={{flex:'1 1 0%',minHeight:0,minWidth:0,overflow:'auto',containerType:'inline-size'}}>
    <Box p={{initial:'2',sm:'4'}}>
      <Flex justify="between" align="start" gap="2" mb="3">
        <Box><Heading size="5">{title}</Heading>{subtitle&&<Text as="p" size="2" color="gray">{subtitle}</Text>}</Box>
        <CloseControl label={'Close '+title.toLowerCase()} onClick={onClose}/>
      </Flex>
      {children}
    </Box>
  </section>;
}

export function Dialog({title,subtitle,children,onClose,onCloseAutoFocus,maxWidth='460px'}: {title:string;subtitle?:string;children:ReactNode;onClose:()=>void;onCloseAutoFocus?:(event:Event)=>void;maxWidth?:string}) {
  return <RadixDialog.Root open onOpenChange={(open)=>{if(!open)onClose();}}>
    <RadixDialog.Content maxWidth={maxWidth} onCloseAutoFocus={onCloseAutoFocus} aria-describedby={subtitle?'tiller-dialog-description':undefined}>
      <Flex justify="between" align="start" gap="2" mb="3">
        <Box minWidth="0" style={{overflowWrap:'anywhere'}}><RadixDialog.Title mb="0">{title}</RadixDialog.Title>{subtitle&&<RadixDialog.Description id="tiller-dialog-description" size="2" mt="1" color="gray">{subtitle}</RadixDialog.Description>}</Box>
        <CloseControl label={`Close ${title.toLowerCase()}`} onClick={onClose}/>
      </Flex>
      {children}
    </RadixDialog.Content>
  </RadixDialog.Root>;
}

export function Setting({label,description,children}:{label:string;description?:string;children:ReactNode}) {
  return <Flex justify="between" align="center" gap="3" py="2" wrap="wrap">
    <Box minWidth="0"><Text as="div" size="2" weight="medium">{label}</Text>
      {description&&<Text as="div" size="1" color="gray">{description}</Text>}</Box>
    {children}
  </Flex>;
}

export type AppearanceProps={prefs:Preferences;update:(changes:Partial<Preferences>)=>void;reset:()=>void};

export function Appearance({onClose,...settings}:AppearanceProps&{onClose:()=>void}) {
  return <Dialog title="Appearance" subtitle="Saved on this device" onClose={onClose}>
    <AppearanceSettings {...settings} onDone={onClose}/>
  </Dialog>;
}

export function AppearanceSettings({prefs,update,reset,onDone}:AppearanceProps&{onDone?:()=>void}) {
  return <>
    <Setting label="Workspace layout" description="Choose the starting actions and panes for your work.">
      <Choice label="Workspace layout" value={prefs.workspaceRole} items={workspaceRoles.map(r=>[r.label,r.label])}
        onChange={workspaceRole=>update({workspaceRole,sidebar:true,inspector:roleFor(workspaceRole).layout==='development',console:false})}/>
    </Setting>
    <Setting label="Theme"><Choice label="Theme" value={prefs.theme} items={[[ 'graphite','Dark' ],[ 'editor','Editor dark' ],[ 'midnight','Dim' ],[ 'light','Light' ]]} onChange={(theme)=>update({theme})}/></Setting>
    <Setting label="Density"><Choice label="Density" value={prefs.density} items={[[ 'dense','Dense' ],[ 'compact','Compact' ],[ 'relaxed','Relaxed' ]]} onChange={(density)=>update({density})}/></Setting>
    <Setting label="Menu spacing" description="Adjusts navigation, session rows, and dropdown items.">
      <Choice label="Menu spacing" value={prefs.menuSpacing} items={[[ 'compact','Compact' ],[ 'comfortable','Comfortable' ],[ 'roomy','Roomy' ]]} onChange={menuSpacing=>update({menuSpacing})}/>
    </Setting>
    <Setting label={`Text size · ${prefs.font}px`}><Box width="115px"><Slider aria-label="Text size" size="1" min={12} max={18} step={1} value={[prefs.font]} onValueChange={([font])=>update({font})}/></Box></Setting>
    <Setting label="Accent"><Choice label="Accent" value={prefs.accent} items={[[ 'grass','Fern' ],[ 'bronze','Clay' ],[ 'brown','Sand' ],[ 'blue','Blue' ]]} onChange={(accent)=>update({accent})}/></Setting>
    <Setting label="Layout"><Flex gap="1" wrap="wrap"><Button size="1" variant="soft" onClick={()=>update({theme:'editor',accent:'blue',sidebar:true,inspector:true,console:true,navWidth:248,inspectWidth:370})}>Editor</Button><Button size="1" variant="soft" onClick={()=>update({sidebar:true,inspector:true,console:false,inspectWidth:395})}>Workspace</Button><Button size="1" variant="soft" onClick={()=>update({sidebar:false,inspector:true,console:false,inspectWidth:620})}>Review</Button><Button size="1" variant="soft" onClick={()=>update({sidebar:false,inspector:false,console:false})}>Focus</Button></Flex></Setting>
    <Setting label="Inspector side"><Choice label="Inspector side" value={prefs.dock} items={[[ 'right','Right' ],[ 'left','Left' ]]} onChange={(dock)=>update({dock})}/></Setting>
    <Setting label="Wrap code and diffs"><Switch aria-label="Wrap code and diffs" size="1" checked={prefs.wrap} onCheckedChange={(wrap)=>update({wrap})}/></Setting>
    {onDone&&<Flex justify="between" mt="3"><Button size="1" color="gray" variant="soft" onClick={reset}>Reset appearance</Button><Button size="1" onClick={onDone}>Done</Button></Flex>}
  </>;
}

export function ChatRunPreferences({prefs,update}:Pick<AppearanceProps,'prefs'|'update'>) {
  return <>
    <Setting label="Default model"><ProviderPicker label="Default model" value={prefs.model} onChange={(model)=>update({model})}/></Setting>
    <Setting label="Build reviewer"><Choice label="Build reviewer" value={prefs.review} items={[[ 'Off','Finish run' ],[ 'Claude','Review with Claude' ],[ 'GPT','Review with GPT' ]]} onChange={(review)=>update({review})}/></Setting>
    <Setting label="Default edit delivery"><Choice label="Default edit delivery" value={prefs.delivery} items={deliveryChoices} onChange={delivery=>update({delivery})}/></Setting>
    <Setting label="Default run provider" description="Used when a chat has no run provider override.">
      <Choice label="Default run provider" value={prefs.runProvider} items={[[ 'Chat','Use the chat provider' ],[ 'Claude','Claude' ],[ 'GPT','GPT' ]]} onChange={runProvider=>update({runProvider})}/>
    </Setting>
    <Setting label="Default run mode"><Choice label="Default run mode" value={prefs.runMode} items={[[ 'Build','Build' ],[ 'Plan','Plan only' ],[ 'Review','Review' ]]} onChange={runMode=>update({runMode})}/></Setting>
    <Setting label="Agent tools" description="Let Pi work from chat using the selected project and edit mode.">
      <Switch aria-label="Auto-start tasks by default" checked={prefs.autoRun} onCheckedChange={autoRun=>update({autoRun})}/>
    </Setting>
    <Setting label="Enter to send" description="Ctrl or Command + Enter sends with either setting.">
      <Switch aria-label="Enter to send" checked={prefs.enterSends} onCheckedChange={enterSends=>update({enterSends})}/>
    </Setting>
  </>;
}

export function Connections({status,login,onConnect,onRefresh,onClose}:{status?:ConnectionStatus;login?:{provider:Provider;progress:Login};onConnect:(provider:Provider)=>void;onRefresh:()=>void;onClose:()=>void}) {
  const [readiness,setReadiness]=useState<{pi:boolean;git:boolean;bubblewrap:boolean}>();
  const [checking,setChecking]=useState(false);
  const [readinessError,setReadinessError]=useState(false);
  async function checkWorkspace(){
    setChecking(true);setReadinessError(false);
    try{setReadiness(await request<NonNullable<typeof readiness>>('readiness'));}
    catch{setReadiness(undefined);setReadinessError(true);}
    finally{setChecking(false);}
  }
  return <Dialog title="Subscription connections" subtitle="Sign in with your existing subscriptions" onClose={onClose}>
    <Flex direction="column" gap="3">
      {([['GPT','ChatGPT','Pi · OpenAI Codex',status?.gpt],['Claude','Claude','Pi · Claude Code bridge',status?.claude]] as const).map(([provider,name,engine,connected])=>
        <Flex justify="between" align="center" key={provider}><Box><Text as="div" weight="medium">{name}</Text><Text size="1" color="gray">{engine}</Text>{status?.problems?.[provider]&&<Text as="div" size="1" color="amber">{status.problems[provider]}</Text>}</Box>
          {connected?<Badge color="green"><Check size={12}/> Connected</Badge>:<Button size="1" variant="soft" disabled={login?.provider===provider&&login.progress.pending} onClick={()=>onConnect(provider)}>Connect {name}</Button>}
        </Flex>)}
      {login?.progress.pending&&(login.progress.url?<Button asChild size="1" variant="soft"><a href={login.progress.url} target="_blank" rel="noreferrer">Continue with ChatGPT <ArrowRight size={13}/></a></Button>:<Text size="2" color="gray">{login.provider==='Claude'?'Finish in the browser Claude Code opened.':'Preparing browser sign-in…'}</Text>)}
      {login?.progress.error&&<Callout.Root color="red" size="1"><Callout.Icon><AlertCircle size={14}/></Callout.Icon><Callout.Text>{login.progress.error}</Callout.Text></Callout.Root>}
      <Separator size="4"/>
      <Flex justify="between" align="center" gap="2">
        <Text as="div" size="2" weight="medium">Workspace checks</Text>
        <Button size="1" variant="soft" color="gray" disabled={checking} onClick={()=>void checkWorkspace()}>{checking?'Checking…':readiness?'Run again':'Check setup'}</Button>
      </Flex>
      {readinessError&&<Text size="1" color="red" role="alert">The local runner could not check this workspace.</Text>}
      {readiness&&<Flex direction="column" gap="2" aria-label="Workspace readiness">
        {([
          ['Pi',readiness.pi,'Reinstall Tiller to restore bundled Pi. The standalone runner uses Pi on its PATH.'],
          ['Git',readiness.git,'Install Git using your system package manager and reopen Tiller.'],
          ['Bubblewrap',readiness.bubblewrap,'Install Bubblewrap and check that your Linux system allows its sandbox to start.'],
        ] as const).map(([name,ready,repair])=><Flex key={name} justify="between" gap="2">
          <Box><Text size="1" weight="medium">{name}</Text>{!ready&&<Text as="div" size="1" color="gray">{repair}</Text>}</Box>
          <Badge size="1" color={ready?'green':'amber'}>{ready?'Ready':'Needs attention'}</Badge>
        </Flex>)}
      </Flex>}
    </Flex>
    <Flex justify="between" mt="4"><Button size="1" color="gray" variant="soft" onClick={onRefresh}>Refresh status</Button><Button size="1" onClick={onClose}>Done</Button></Flex>
  </Dialog>;
}

export function ProjectSettings({project,onSave,onClose,onRootsChanged}:{project?:Project;onSave:(path:string,check:string,setup:string,runtimes:Record<string,string>)=>Promise<void>;onClose:()=>void;onRootsChanged?:()=>void}) {
  const [path,setPath]=useState(project?.root||'');
  const [check,setCheck]=useState(project?.check||'');
  const [setup,setSetup]=useState(project?.verification_setup||'');
  const [runtimes,setRuntimes]=useState(project?.verification_runtimes??{});
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [native,setNative]=useState(false);
  const [picking,setPicking]=useState(false);
  const [roots,setRoots]=useState(project?.extra_roots??[]);
  const [folder,setFolder]=useState('');
  const [editFolder,setEditFolder]=useState(false);
  const [commandFolder,setCommandFolder]=useState(false);
  useEffect(()=>setNative(location.protocol==='tiller:'),[]);
  async function browse(setFolderPath:(path:string)=>void){
    setPicking(true);setError('');
    try {
      const chosen=await request<{path:string|null}>('desktop/pick-folder',{}, {'x-tiller-desktop':'pick-folder'});
      if(chosen.path)setFolderPath(chosen.path);
    } catch(failure){setError((failure as Error).message);}
    finally{setPicking(false);}
  }
  async function saveRoot(input:{path:string;read:boolean;edit:boolean;command:boolean}){
    if(!project)return;
    setBusy(true);setError('');
    try {
      const changed=await request<{projects:Project[]}>('projects/'+project.id,{action:'root_access',...input});
      setRoots(changed.projects.find(item=>item.id===project.id)?.extra_roots??[]);
      setFolder('');setEditFolder(false);setCommandFolder(false);
      onRootsChanged?.();
    }catch(failure){setError((failure as Error).message);}
    finally{setBusy(false);}
  }
  async function save(event:FormEvent) {
    event.preventDefault();setBusy(true);setError('');
    try {await onSave(path,check,setup,runtimes);}
    catch(failure){setError((failure as Error).message);}
    finally{setBusy(false);}
  }
  return <Dialog title={project?'Project settings':'Add project'} onClose={onClose}>
    <form onSubmit={(event)=>void save(event)}>
      <Flex direction="column" gap="3">
        <Box><Text as="label" htmlFor="project-folder" size="2">Local project folder</Text>
          <Flex mt="1" gap="2" align="center"><TextField.Root id="project-folder" style={{flex:1}} value={path} readOnly={!!project} onChange={(e)=>setPath(e.target.value)} required placeholder="/home/you/projects/app" autoFocus/>
            {native&&!project&&<Button type="button" variant="soft" disabled={picking} onClick={()=>void browse(setPath)}><FolderOpen size={14}/> Browse</Button>}
          </Flex>
        </Box>
        {project&&<Box asChild><details>
          <summary>Additional folders</summary>
          <Flex direction="column" gap="2" mt="2">
            {roots.map(root=><Flex key={root.id} gap="2" align="center" wrap="wrap">
              <Box style={{flex:'1 1 180px',minWidth:0}}>
                <Text as="div" size="2" style={{overflowWrap:'anywhere'}}>{root.path}</Text>
                <Text as="div" size="1" color="gray">Read{root.edit?', edit files':''}{root.command?', read in commands':''}</Text>
              </Box>
              <Button type="button" size="1" variant="ghost" disabled={busy}
                onClick={()=>{setFolder(root.path);setEditFolder(root.edit);setCommandFolder(root.command);}}>Edit access</Button>
              <Button type="button" size="1" variant="ghost" color="red" disabled={busy}
                onClick={()=>void saveRoot({path:root.path,read:false,edit:false,command:false})}>Revoke</Button>
            </Flex>)}
            <Text as="label" htmlFor="additional-project-folder" size="2">Folder to grant</Text>
            <Flex gap="2">
              <TextField.Root id="additional-project-folder" style={{flex:1}} value={folder}
                onChange={event=>setFolder(event.target.value)} placeholder="/home/you/worktrees/branch"/>
              {native&&<Button type="button" variant="soft" disabled={busy||picking} onClick={()=>void browse(setFolder)}>Browse</Button>}
            </Flex>
            <Flex gap="3" wrap="wrap" align="center">
              <Text size="2">Read access</Text>
              <Text as="label" size="2"><input type="checkbox" checked={editFolder} onChange={event=>setEditFolder(event.target.checked)}/> Edit files</Text>
              <Text as="label" size="2"><input type="checkbox" checked={commandFolder} onChange={event=>setCommandFolder(event.target.checked)}/> Read in commands</Text>
              <Button type="button" size="1" variant="soft" disabled={busy||!folder.trim()}
                onClick={()=>void saveRoot({path:folder,read:true,edit:editFolder,command:commandFolder})}>Save folder access</Button>
            </Flex>
          </Flex>
        </details></Box>}
        <Box>
          <Text as="label" htmlFor="project-verification" size="2">Test command <Text color="gray">(optional)</Text></Text>
          <TextField.Root id="project-verification" mt="1" value={check} onChange={(e)=>setCheck(e.target.value)} placeholder="Example: node --test" maxLength={1024} aria-describedby="project-verification-help"/>
          <Text as="div" id="project-verification-help" size="1" color="gray" mt="1">Tiller runs this after applying edits to the working project. Leave it blank to skip verification.</Text>
          <VerificationPreflight path={path} command={check} onSelect={setCheck} pins={runtimes}
            onPin={(tool,version)=>setRuntimes(previous=>{
              const next={...previous};
              if(version)next[tool]=version;else delete next[tool];
              return next;
            })} load={input=>request<VerificationReport>('verification/preflight',input)}/>
          {!!Object.keys(runtimes).length&&<Flex gap="2" align="center" mt="1" wrap="wrap">
            <Text size="1" color="gray">Pinned {Object.entries(runtimes).map(([tool,version])=>tool+' '+version).join(', ')}</Text>
            <Button type="button" size="1" variant="ghost" onClick={()=>setRuntimes({})}>Clear runtime pins</Button>
          </Flex>}
        </Box>
        <details open={project?.verification_setup?true:undefined}>
          <Text asChild size="2"><summary>Dependency setup (optional)</summary></Text>
          <TextField.Root mt="2" aria-label="Dependency setup command" maxLength={1024} value={setup}
            onChange={event=>setSetup(event.target.value)} placeholder='Example: mkdir -p "$TILLER_DEPS/bin"'/>
          <Text as="div" size="1" color="gray" mt="1">Runs before tests in the same offline sandbox. Store generated dependencies in <Code size="1">$TILLER_DEPS</Code>.</Text>
        </details>
        {error&&<Callout.Root size="1" color="red"><Callout.Text>{error}</Callout.Text></Callout.Root>}
        <Flex justify="end" gap="2"><Button type="button" size="1" color="gray" variant="soft" onClick={onClose}>Cancel</Button><Button size="1" disabled={busy||picking}>{project?'Save project':'Add project'}</Button></Flex>
      </Flex>
    </form>
  </Dialog>;
}

export type PaletteEntry = { label:string; hint:string; action:()=>void };
export function Palette({entries,files,onClose,title}:{entries:PaletteEntry[];files:boolean;onClose:()=>void;title?:string}) {
  const [search,setSearch]=useState('');
  const [index,setIndex]=useState(0);
  const matches=entries.filter((entry)=>entry.label.toLowerCase().includes(search.toLowerCase())).slice(0,40);
  function choose(entry:PaletteEntry){onClose();entry.action();}
  return <Dialog title={title||(files?'Find a file':'Find a command')} onClose={onClose}>
    <TextField.Root autoFocus aria-label={files?'Search files':'Search commands'} value={search} onChange={(e)=>{setSearch(e.target.value);setIndex(0);}}
      placeholder={files?'File path…':'Command or chat…'} onKeyDown={(e)=>{
        if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();setIndex((old)=>Math.max(0,Math.min(matches.length-1,old+(e.key==='ArrowDown'?1:-1))));}
        if(e.key==='Enter'&&matches[index]){e.preventDefault();choose(matches[index]);}
      }}><TextField.Slot side="right"><Kbd>Esc</Kbd></TextField.Slot></TextField.Root>
    <ScrollArea mt="2" style={{maxHeight:360}}><Flex gap="1" direction="column" p="1">
      {matches.map((entry,i)=><Button key={entry.label+entry.hint} size="1" variant={i===index?'soft':'ghost'} color={i===index?undefined:'gray'} style={{justifyContent:'space-between'}} onClick={()=>choose(entry)}><Text truncate>{entry.label}</Text><Text size="1" color="gray">{entry.hint}</Text></Button>)}
      {!matches.length&&<Text size="2" color="gray">{files?'No matching project files.':'No matching commands.'}</Text>}
    </Flex></ScrollArea>
  </Dialog>;
}

export function Empty({children}:{children:ReactNode}) {
  return <Box p="3"><Text size="2" color="gray">{children}</Text></Box>;
}

export function Patch({run,wrap}:{run:Run;wrap:boolean}) {
  const codeStyle:CSSProperties={whiteSpace:wrap?'pre-wrap':'pre',overflowWrap:wrap?'anywhere':'normal',font:'12px/1.65 var(--code-font-family)',margin:0};
  if(run.patch)return <Box asChild p="2"><pre style={codeStyle}>{run.patch.split('\n').map((line,index)=>{
    const lineHeader=/^(?:\+\+\+|---|diff --git|@@)/.test(line);
    const color=lineHeader?'var(--accent-11)':line.startsWith('+')?'var(--green-11)':line.startsWith('-')?'var(--red-11)':undefined;
    return <span key={index} style={{color}}>{line||' '}{'\n'}</span>;
  })}</pre></Box>;
  if(run.after)return <Box p="2"><Heading size="1">calendar.mjs · Before</Heading><pre style={{...codeStyle,color:'var(--red-11)'}}>{run.before}</pre><Heading size="1">calendar.mjs · After</Heading><pre style={{...codeStyle,color:'var(--green-11)'}}>{run.after}</pre></Box>;
  return <Empty>No recorded edits.</Empty>;
}
