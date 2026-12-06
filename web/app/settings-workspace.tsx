'use client';

import { useEffect, useState } from 'react';
import { Badge, Box, Button, Callout, Code, Flex, Heading, Link, ScrollArea, Separator, Slider, Switch, Tabs, Text, TextField } from '@radix-ui/themes';
import { AppearanceSettings, ChatRunPreferences, Choice, CloseControl, Setting, request, type AppearanceProps, type Project, type ProjectRouting } from './workspace';
import { RoutingSettings } from './project-manager';
import { FormattedMarkdown } from './markdown';
import { HarnessPreferences } from './harness-settings';
import { LifecycleHooks } from './lifecycle-hooks';
import { PiRuntimePreferences } from './pi-runtime-settings';

const thinkingLevels = [
  ['inherit', 'Pi default'], ['off', 'Off'], ['minimal', 'Minimal'], ['low', 'Low'],
  ['medium', 'Medium'], ['high', 'High'], ['xhigh', 'Extra high'], ['max', 'Max'],
] as const;

const discovery = [
  ['context_files', 'Instruction files', '--no-context-files', 'Discover AGENTS.md and CLAUDE.md on project turns.'],
  ['project_resources', 'Project configuration', '--no-approve', 'Use Pi’s trust decision for each project’s configuration and resources.'],
  ['skills', 'Skills', '--no-skills', 'Discover installed skills and load their instructions when needed.'],
  ['prompt_templates', 'Prompt templates', '--no-prompt-templates', 'Discover Pi prompt templates for use in chat.'],
  ['extensions', 'Extensions', '--no-extensions', 'Load discovered Pi extensions. Installed extensions run with your local user permissions.'],
  ['native_mcp', 'Pi MCP servers', '--no-mcp', 'Use Pi’s MCP configuration on turns without Tiller-managed connectors.'],
  ['themes', 'Pi themes', '--no-themes', 'Discover themes for Pi and its extensions.'],
] as const;

const runtimeControls = [
  ['offline_catalog','Offline catalog refresh','Uses Pi’s local model catalog between updates. Model requests still use your subscription.'],
  ['long_cache','Extended prompt cache','Requests longer provider cache retention where the model supports it.'],
  ['capture_requests','Inspect assembled Pi requests','Retains bounded system, tool, and context evidence in the inspector.'],
  ['directory_listing','Pi directory listing','Allows Pi’s ls tool to list directories inside an open project.'],
  ['file_search','Pi search within files','Allows Pi’s grep tool on readable project files. Directory-wide grep stays scoped out.'],
  ['native_tool_search','Pi MCP tool search','Makes deferred native MCP tools discoverable from a model turn.'],
] as const;

type RuntimeSetting = typeof runtimeControls[number][0];
type DiscoverySetting = typeof discovery[number][0];
type PiModelProfile = {thinking:typeof thinkingLevels[number][0];gpt_model:string|null;claude_model:string|null};
type PiSettings = PiModelProfile & {profiles:Record<'chat'|'build'|'review',PiModelProfile>} & Record<DiscoverySetting|RuntimeSetting, boolean>;
type PiModels = {gpt:string[]; claude:string[]; default_gpt:string; default_claude:string};
type PiReference = { settings: PiSettings; version: string|null; catalog: string|null };

function PiPreferences() {
  const [reference,setReference]=useState<PiReference>();
  const [draft,setDraft]=useState<PiSettings>();
  const [models,setModels]=useState<PiModels>();
  const [modelProblem,setModelProblem]=useState('');
  const [saving,setSaving]=useState(false);
  const [saved,setSaved]=useState(false);
  const [problem,setProblem]=useState('');
  const [attempt,setAttempt]=useState(0);
  const [catalogQuery,setCatalogQuery]=useState('');

  useEffect(()=>{
    const controller=new AbortController();
    void request<PiReference>('settings/pi',undefined,undefined,controller.signal).then(next=>{
      if(controller.signal.aborted)return;
      setReference(next);
      setDraft(previous=>previous??next.settings);
    }).catch(error=>{if(!controller.signal.aborted)setProblem((error as Error).message);});
    void request<PiModels>('settings/pi/models',undefined,undefined,controller.signal).then(next=>{
      if(controller.signal.aborted)return;
      setModels(next);setModelProblem('');
    }).catch(error=>{if(!controller.signal.aborted)setModelProblem((error as Error).message);});
    return ()=>controller.abort();
  },[attempt]);

  const dirty=!!draft&&!!reference&&(draft.thinking!==reference.settings.thinking||draft.gpt_model!==reference.settings.gpt_model
    ||draft.claude_model!==reference.settings.claude_model||JSON.stringify(draft.profiles)!==JSON.stringify(reference.settings.profiles)||[...discovery,...runtimeControls].some(([key])=>draft[key]!==reference.settings[key]));

  const catalogText=reference?.catalog?.replace(/^# Settings Reference\s+/,'')||'';
  const catalogFilter=catalogQuery.trim().toLowerCase();
  const catalogResults=catalogFilter?catalogText.split(/(?=^## )/m)
    .filter(section=>section.toLowerCase().includes(catalogFilter)).join('\n'):catalogText;

  async function save(){
    if(!draft||!dirty||saving)return;
    setSaving(true);setProblem('');setSaved(false);
    try {
      const result=await request<{settings:PiSettings}>('settings/pi',draft);
      setReference(current=>current&&{...current,settings:result.settings});
      setDraft(result.settings);setSaved(true);
    }catch(error){setProblem((error as Error).message);}
    finally{setSaving(false);}
  }

  return <Flex direction="column" gap="4" aria-label="Pi settings">
    <Flex align="center" gap="2" wrap="wrap">
      <Heading size="3">Pi runtime</Heading>
      {reference?.version&&<Badge variant="soft" color="gray">{reference.version}</Badge>}
    </Flex>
    {problem&&<Callout.Root color="red" size="1" role="alert"><Callout.Text>{problem}</Callout.Text></Callout.Root>}
    {!draft&&(problem
      ? <Button size="2" variant="soft" onClick={()=>{setProblem('');setAttempt(attempt+1);}}>Retry</Button>
      : <Text size="2" color="gray">Loading Pi settings…</Text>)}
    {draft&&<form onSubmit={event=>{event.preventDefault();void save();}}>
      <fieldset disabled={saving} style={{border:0,padding:0,margin:0,minWidth:0}}>
        <Flex direction="column" gap="3">
          {([['gpt_model','gpt','ChatGPT model'],['claude_model','claude','Claude model']] as const).map(([field,engine,label])=>{
            const current=draft[field];
            const choices=Array.from(new Set([...(models?.[engine]||[]),...(current?[current]:[])]));
            const defaultModel=models?.[engine==='gpt'?'default_gpt':'default_claude'];
            return <Flex key={field} align="center" justify="between" gap="3" wrap="wrap">
              <Text size="2" weight="medium">{label}</Text>
              <Choice label={label} value={current||'inherit'}
                items={[['inherit',defaultModel?`Default · ${defaultModel}`:'Default'],...choices.map(id=>[id,id] as const)]}
                onChange={id=>{setSaved(false);setDraft({...draft,[field]:id==='inherit'?null:id});}}/>
            </Flex>;
          })}
          {!models&&(modelProblem
            ? <Flex align="center" gap="2" wrap="wrap"><Text size="1" color="gray">{modelProblem}</Text><Button type="button" size="1" variant="soft" onClick={()=>setAttempt(value=>value+1)}>Reload model catalog</Button></Flex>
            : <Text size="1" color="gray">Loading models from Pi…</Text>)}
          <Flex align="center" justify="between" gap="3" wrap="wrap">
            <Box><Text as="div" size="2" weight="medium">Thinking level</Text>
              <Text as="div" size="1" color="gray">Pi uses the closest level supported by the selected model.</Text></Box>
            <Choice label="Thinking level" value={draft.thinking} items={thinkingLevels} onChange={thinking=>{
              setSaved(false);setDraft({...draft,thinking});
            }}/>
          </Flex>
          <Separator size="4"/>
          <details><Text asChild size="2"><summary>Model profiles for Chat, Build, and Review</summary></Text>
            <Flex direction="column" gap="3" pt="3">
              <Text size="2" color="gray">Inherit follows the model and thinking settings above. Selecting GPT or Claude in a chat still controls which subscription Pi uses.</Text>
              {([['chat','Chat'],['build','Build'],['review','Review and Plan']] as const).map(([role,label])=>{
                const profile=draft.profiles[role];
                function update(changes:Partial<PiModelProfile>){
                  setSaved(false);
                  setDraft(current=>current&&({...current,profiles:{...current.profiles,[role]:{...current.profiles[role],...changes}}}));
                }
                return <Flex key={role} direction="column" gap="2">
                  <Heading size="2">{label}</Heading>
                  {([['gpt','gpt_model','ChatGPT'],['claude','claude_model','Claude']] as const).map(([provider,key,name])=>{
                    const ids=Array.from(new Set([...(models?.[provider]||[]),...(profile[key]?[profile[key]]:[])]));
                    return <Setting key={key} label={`${label} ${name} model`}><Choice label={`${label} ${name} model`}
                      items={[[ 'inherit','Inherit' ],...ids.map(id=>[id,id] as const)]} value={profile[key]??'inherit'}
                      onChange={value=>update({[key]:value==='inherit'?null:value})}/></Setting>;
                  })}
                  <Setting label={`${label} thinking level`}><Choice label={`${label} thinking level`}
                    items={thinkingLevels.map(([id,name])=>[id,id==='inherit'?'Inherit':name] as const)}
                    value={profile.thinking} onChange={thinking=>update({thinking})}/></Setting>
                </Flex>;
              })}
            </Flex>
          </details>
          <Separator size="4"/>
          <Heading size="3">Discovery</Heading>
          {discovery.map(([key,label,flag,description])=><Flex key={key} align="center" justify="between" gap="3">
            <Box minWidth="0">
              <Flex align="baseline" gap="2" wrap="wrap"><Text size="2" weight="medium">{label}</Text><Code size="1">{flag}</Code></Flex>
              <Text as="div" size="1" color="gray">{description}</Text>
            </Box>
            <Switch aria-label={label} checked={draft[key]} onCheckedChange={enabled=>{
              setSaved(false);setDraft({...draft,[key]:enabled});
            }}/>
          </Flex>)}
          <Separator size="4"/>
          <Heading size="3">Context, tools, and runtime</Heading>
          {runtimeControls.map(([key,label,description])=><Setting key={key} label={label} description={description}>
            <Switch aria-label={label} checked={draft[key]} onCheckedChange={enabled=>{setSaved(false);setDraft({...draft,[key]:enabled});}}/>
          </Setting>)}
          <Flex align="center" gap="3">
            <Button type="submit" size="2" disabled={!dirty||saving}>{saving?'Saving…':'Save Pi settings'}</Button>
            {saved&&<Text size="1" color="green" role="status">Saved for the next Pi turn</Text>}
          </Flex>
        </Flex>
      </fieldset>
    </form>}
    <Separator size="4"/>
    <Box>
      <Heading size="3" mb="2">Tiller sessions</Heading>
      <Text as="div" size="2" color="gray">
        Review proposes a patch with read-only file tools. Tiller manages model selection, sessions, and approval for Tiller connectors.
        The calendar fixture stays isolated, and chats without a project can read discovered skills.
      </Text>
    </Box>
    <Separator size="4"/>
    <Box>
      <Flex align="baseline" justify="between" gap="2" wrap="wrap" mb="2">
        <Heading size="3">Pi settings catalog</Heading>
        <Link size="1" href="https://docs.pi.dev/latest/settings" target="_blank" rel="noreferrer">Latest Pi reference</Link>
      </Flex>
      {reference?.catalog
        ? <details aria-label="Bundled Pi settings catalog"><summary>Browse all bundled Pi settings</summary>
            <Flex direction="column" gap="2" pt="3">
              <TextField.Root aria-label="Filter Pi settings catalog" placeholder="Filter by setting or feature"
                value={catalogQuery} onChange={event=>setCatalogQuery(event.target.value)}/>
              {catalogResults?<FormattedMarkdown text={catalogResults} size={13}/>
                :<Text size="2" color="gray">No sections match your search.</Text>}
            </Flex>
          </details>
        : reference&&<Text size="2" color="gray">The active Pi runtime did not supply a bundled catalog.</Text>}
    </Box>
  </Flex>;
}

function WorkspacePreferences({prefs,update}:Pick<AppearanceProps,'prefs'|'update'>) {
  return <>
    <Setting label="Show sidebar"><Switch aria-label="Show sidebar" checked={prefs.sidebar} onCheckedChange={sidebar=>update({sidebar})}/></Setting>
    <Setting label="Show run inspector"><Switch aria-label="Show run inspector" checked={prefs.inspector} onCheckedChange={inspector=>update({inspector})}/></Setting>
    <Setting label="Show terminal dock"><Switch aria-label="Show terminal dock" checked={prefs.console} onCheckedChange={console=>update({console})}/></Setting>
    <Setting label="Verbose run activity" description="Shows tool targets, timing, and read ranges when Pi reports them.">
      <Switch aria-label="Verbose run activity" checked={prefs.verboseRun} onCheckedChange={verboseRun=>update({verboseRun})}/>
    </Setting>
    {([
      ['navWidth','Sidebar width',140,380],
      ['inspectWidth','Run inspector width',235,720],
      ['consoleHeight','Terminal dock height',135,480],
    ] as const).map(([key,label,min,max])=><Setting key={key} label={`${label} · ${prefs[key]} px`}>
      <Box width="150px"><Slider size="1" aria-label={label} min={min} max={max} step={1} value={[Math.min(max,Math.max(min,prefs[key]))]}
        onValueChange={([value])=>update({[key]:value})}/></Box>
    </Setting>)}
  </>;
}

type ProjectSettingsAction={action:'run_limit';limit:number}|{action:'routing';routing:ProjectRouting};

function ProjectControls({project,refresh,editProject,manageProjects}:{
  project?:Project;refresh:()=>Promise<unknown>;editProject:()=>void;manageProjects:()=>void;
}) {
  const [busy,setBusy]=useState(false);
  const [problem,setProblem]=useState('');
  async function save(action:ProjectSettingsAction){
    if(!project||project.archived||busy)return;
    setBusy(true);setProblem('');
    try{await request(`projects/${project.id}`,action);await refresh();}
    catch(error){setProblem((error as Error).message);}
    finally{setBusy(false);}
  }
  if(!project||project.archived)return <Flex direction="column" align="start" gap="2">
    <Text size="2" color="gray">Open a project to configure its runs and checks.</Text>
    <Button type="button" size="2" variant="soft" onClick={manageProjects}>Manage projects</Button>
  </Flex>;
  return <Flex direction="column" gap="3">
    <Box><Heading size="3">{project.name}</Heading><Text size="2" color="gray" style={{overflowWrap:'anywhere'}}>{project.root}</Text></Box>
    {problem&&<Callout.Root color="red" size="1" role="alert"><Callout.Text>{problem}</Callout.Text></Callout.Root>}
    <Setting label="Simultaneous runs"><Choice label="Simultaneous runs" value={String(project.run_limit??2)}
      items={['1','2','3','4'].map(value=>[value,value])} onChange={value=>void save({action:'run_limit',limit:Number(value)})}/></Setting>
    <Heading size="3">Model routing</Heading>
    <RoutingSettings key={JSON.stringify(project.routing)} routing={project.routing} busy={busy} onSave={routing=>void save({action:'routing',routing})}/>
    <Separator size="4"/>
    <Setting label="Project checks and runtimes" description={project.check?'A verification command is configured.':'No verification command is configured.'}>
      <Button type="button" size="2" variant="soft" onClick={editProject}>Edit verification</Button>
    </Setting>
    <Flex gap="2" wrap="wrap"><Button type="button" size="2" variant="soft" color="gray" onClick={manageProjects}>Manage projects</Button></Flex>
  </Flex>;
}

export function SettingsWorkspace({prefs,update,reset,onClose,project,refresh,editProject,manageProjects,openConnections,openBackups}:
  AppearanceProps&{onClose:()=>void;project?:Project;refresh:()=>Promise<unknown>;editProject:()=>void;manageProjects:()=>void;openConnections:()=>void;openBackups?:()=>void}) {
  return <Flex direction="column" flexGrow="1" minHeight="0">
    <Flex align="center" justify="between" gap="2" px="3" py="2">
      <Heading size="3">Settings</Heading>
      <CloseControl label="Close settings" onClick={onClose}/>
    </Flex>
    <Tabs.Root defaultValue="tiller" style={{display:'flex',flexDirection:'column',flex:1,minHeight:0}}>
      <Tabs.List size="2" mx="3" aria-label="Settings sections">
        <Tabs.Trigger value="tiller">Tiller</Tabs.Trigger>
        <Tabs.Trigger value="project" aria-label="Project settings tab">Project</Tabs.Trigger>
        <Tabs.Trigger value="pi" aria-label="Pi">Pi</Tabs.Trigger>
        <Tabs.Trigger value="runtime" aria-label="Pi runtime settings">Pi runtime</Tabs.Trigger>
        <Tabs.Trigger value="harness" aria-label="Harness">Harness</Tabs.Trigger>
      </Tabs.List>
      <Tabs.Content value="tiller" style={{flex:1,minHeight:0}}>
        <ScrollArea scrollbars="vertical" style={{height:'100%'}}>
          <Flex direction="column" gap="4" p="4" maxWidth="760px" mx="auto">
            <Box><Heading size="3" mb="1">Appearance</Heading><AppearanceSettings prefs={prefs} update={update} reset={reset}/></Box>
            <Separator size="4"/>
            <Box><Heading size="3" mb="1">Workspace</Heading><WorkspacePreferences prefs={prefs} update={update}/></Box>
            <Separator size="4"/>
            <Box><Heading size="3" mb="1">Chats and runs</Heading><ChatRunPreferences prefs={prefs} update={update}/></Box>
            <Separator size="4"/>
            <Box><Heading size="3" mb="2">Local workspace</Heading>
              <Flex gap="2" wrap="wrap">
                <Button type="button" size="2" variant="soft" color="gray" onClick={openConnections}>Subscription connections</Button>
                {openBackups&&<Button type="button" size="2" variant="soft" color="gray" onClick={openBackups}>Workspace backups</Button>}
                <Button type="button" size="2" variant="ghost" color="gray" onClick={reset}>Reset Tiller preferences</Button>
              </Flex>
            </Box>
          </Flex>
        </ScrollArea>
      </Tabs.Content>
      <Tabs.Content value="project" style={{flex:1,minHeight:0}}>
        <ScrollArea scrollbars="vertical" style={{height:'100%'}}>
          <Box p="4" maxWidth="760px" mx="auto"><ProjectControls key={project?.id} project={project} refresh={refresh} editProject={editProject} manageProjects={manageProjects}/></Box>
        </ScrollArea>
      </Tabs.Content>
      <Tabs.Content value="pi" style={{flex:1,minHeight:0}}>
        <ScrollArea scrollbars="vertical" style={{height:'100%'}}>
          <Box p="4" maxWidth="860px" mx="auto"><PiPreferences/></Box>
        </ScrollArea>
      </Tabs.Content>
      <Tabs.Content value="runtime" style={{flex:1,minHeight:0}}>
        <ScrollArea scrollbars="vertical" style={{height:'100%'}}>
          <Box p="4" maxWidth="860px" mx="auto"><PiRuntimePreferences project={project}/></Box>
        </ScrollArea>
      </Tabs.Content>
      <Tabs.Content value="harness" style={{flex:1,minHeight:0}}>
        <ScrollArea scrollbars="vertical" style={{height:'100%'}}>
          <Box p="4" maxWidth="860px" mx="auto"><HarnessPreferences/><LifecycleHooks/></Box>
        </ScrollArea>
      </Tabs.Content>
    </Tabs.Root>
  </Flex>;
}
