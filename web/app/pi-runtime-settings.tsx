'use client';

import { useEffect, useState } from 'react';
import { Badge, Box, Button, Callout, Code, Flex, Heading, Separator, Text, TextField } from '@radix-ui/themes';
import { ProjectPiSetting } from './pi-project-setting';
import { Choice, Dialog, request, Setting, type Project } from './workspace';

type Budget = {reserveTokens?:number;keepRecentTokens?:number};
type RuntimeOptions = {
  compaction?:Budget & {enabled?:boolean;modelOverrides?:Record<string,Budget>};
  retry?:{enabled?:boolean;maxRetries?:number;baseDelayMs?:number;maxAgentDelayMs?:number;
    provider?:{timeoutMs?:number;maxRetries?:number;maxRetryDelayMs?:number}};
  cacheWarming?:'off'|'streaming'|'idle';
  transport?:'auto'|'sse'|'websocket'|'websocket-cached';
  httpIdleTimeoutMs?:number;
  websocketConnectTimeoutMs?:number;
};
type OptionsResponse={overrides:RuntimeOptions;supported:boolean};
type Resource={kind:string;name?:string;path?:string;origin?:string;scope?:string;status:string;selected_path?:string;package_source?:string;description?:string};
type Inventory={resources:Resource[];diagnostics:Resource[];active_tools:string[];provider?:string;model?:string;
  effective?:Record<string,unknown>;observed_at?:number;truncated:boolean};
type CacheReport={model?:string;provider?:string;
  status?:{state:string;reason?:string;decision?:string;phase?:string;next_warm_at?:number;extension_override?:boolean};
  activity?:{requests:number;completed:number;unconfirmed:number;with_cache_reads:number;without_cache_reads:number;
    usage:{input:number;output:number;cacheRead:number;cacheWrite:number}}};

const inherit='inherit';
const enabledOptions=[[inherit,'Inherit'],['true','On'],['false','Off']] as const;
const boolChoice=(value:string)=>value===inherit?undefined:value==='true';

function NumberSetting({label,description,value,update,max=3600000}:{label:string;description?:string;
  value?:number;update:(value:number|undefined)=>void;max?:number}) {
  return <Setting label={label} description={description}>
    <TextField.Root aria-label={label} style={{width:120}} size="2" type="number" min={0} max={max} step={1}
      placeholder="Inherit" value={value??''} onChange={event=>update(event.target.value===''?undefined:Number(event.target.value))}/>
  </Setting>;
}

export function PiRuntimePreferences({project}:{project?:Project}) {
  const [saved,setSaved]=useState<OptionsResponse>();
  const [draft,setDraft]=useState<RuntimeOptions>();
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const [problem,setProblem]=useState('');
  const [model,setModel]=useState('');
  const [filter,setFilter]=useState('');
  useEffect(()=>{
    const cancel=new AbortController();
    void request<OptionsResponse>('settings/pi/runtime',undefined,undefined,cancel.signal).then(value=>{
      if(!cancel.signal.aborted){setSaved(value);setDraft(value.overrides);}
    }).catch(error=>{if(!cancel.signal.aborted)setProblem((error as Error).message);});
    return ()=>cancel.abort();
  },[]);
  async function save(){
    if(!draft||busy)return;
    setBusy(true);setProblem('');setNotice('');
    try{
      const value=await request<OptionsResponse>('settings/pi/runtime',draft);
      setSaved(value);setDraft(value.overrides);setNotice('Saved for the next Pi turn');
    }catch(error){setProblem((error as Error).message);}
    finally{setBusy(false);}
  }
  const supports=(...words:string[])=>!filter.trim()||words.some(word=>word.includes(filter.trim().toLowerCase()));
  const modelBudgets=draft?.compaction?.modelOverrides??{};
  const dirty=JSON.stringify(draft)!==JSON.stringify(saved?.overrides);
  return <Flex direction="column" gap="4" aria-label="Pi runtime controls">
    <Flex justify="between" align="center" gap="2" wrap="wrap">
      <Heading size="3">Native Pi controls</Heading>
      <Badge variant="soft" color="gray">Bundled Pi · Global overrides</Badge>
    </Flex>
    <Text size="2" color="gray">Inherited fields use Pi’s own settings. Project settings continue to load under Pi’s trust rules. The project inventory shows the effective settings Pi reported.</Text>
    {problem&&<Callout.Root role="alert" color="red"><Callout.Text>{problem}</Callout.Text></Callout.Root>}
    {saved&&!saved.supported&&<Text size="2" color="gray">Native runtime controls are unavailable in this host.</Text>}
    {draft&&saved?.supported&&<form onSubmit={event=>{event.preventDefault();void save();}}>
      <fieldset disabled={busy} style={{border:0,padding:0,margin:0,minWidth:0}}>
        <Flex direction="column" gap="3">
          <TextField.Root aria-label="Filter native Pi controls" placeholder="Filter control groups" value={filter} onChange={event=>setFilter(event.target.value)}/>
          {supports('compaction','context','tokens','model')&&<>
            <Heading size="3">Compaction</Heading>
            <Setting label="Automatic compaction"><Choice label="Automatic compaction" items={enabledOptions}
              value={String(draft.compaction?.enabled??inherit)} onChange={value=>setDraft({...draft,compaction:{...draft.compaction,enabled:boolChoice(value)}})}/></Setting>
            <NumberSetting label="Reserve tokens" max={1000000} description="Remaining context headroom that can trigger compaction." value={draft.compaction?.reserveTokens}
              update={reserveTokens=>setDraft({...draft,compaction:{...draft.compaction,reserveTokens}})}/>
            <NumberSetting label="Recent tokens to retain" max={1000000} value={draft.compaction?.keepRecentTokens}
              update={keepRecentTokens=>setDraft({...draft,compaction:{...draft.compaction,keepRecentTokens}})}/>
            <details><Text asChild size="2"><summary>Per-model compaction budgets</summary></Text>
              <Flex direction="column" gap="2" mt="2">
                {Object.entries(modelBudgets).map(([id,budget])=><Box key={id} py="1">
                  <Flex gap="2" justify="between" align="center" wrap="wrap"><Code>{id}</Code>
                    <Button type="button" size="1" variant="ghost" color="gray" onClick={()=>{
                      const next={...modelBudgets};delete next[id];
                      setDraft({...draft,compaction:{...draft.compaction,modelOverrides:next}});
                    }}>Remove</Button></Flex>
                  <NumberSetting label={`Reserve tokens for ${id}`} max={1000000} value={budget.reserveTokens}
                    update={reserveTokens=>setDraft({...draft,compaction:{...draft.compaction,modelOverrides:{...modelBudgets,[id]:{...budget,reserveTokens}}}})}/>
                  <NumberSetting label={`Retained tokens for ${id}`} max={1000000} value={budget.keepRecentTokens}
                    update={keepRecentTokens=>setDraft({...draft,compaction:{...draft.compaction,modelOverrides:{...modelBudgets,[id]:{...budget,keepRecentTokens}}}})}/>
                </Box>)}
                <Flex gap="2" align="center" wrap="wrap">
                  <TextField.Root aria-label="Exact provider and model" placeholder="provider/model-id" value={model} maxLength={200} onChange={event=>setModel(event.target.value)}/>
                  <Button type="button" size="2" variant="soft" disabled={!/^[a-zA-Z0-9_.:-]+\/[a-zA-Z0-9_./:-]+$/.test(model.trim())||Boolean(modelBudgets[model.trim()])}
                    onClick={()=>{setDraft({...draft,compaction:{...draft.compaction,modelOverrides:{...modelBudgets,[model.trim()]:{}}}});setModel('');}}>Add model</Button>
                </Flex>
              </Flex>
            </details>
          </>}
          {supports('retry','recovery','backoff','timeouts','transport','network')&&<>
            <Separator size="4"/><Heading size="3">Retries and network</Heading>
            <Setting label="Automatic agent retries"><Choice label="Automatic agent retries" items={enabledOptions}
              value={String(draft.retry?.enabled??inherit)} onChange={value=>setDraft({...draft,retry:{...draft.retry,enabled:boolChoice(value)}})}/></Setting>
            {([['maxRetries','Agent retry limit',12],['baseDelayMs','Initial retry delay (ms)',3600000],['maxAgentDelayMs','Maximum retry delay (ms)',3600000]] as const).map(([key,label,max])=>
              <NumberSetting key={key} label={label} max={max} value={draft.retry?.[key]} update={value=>setDraft({...draft,retry:{...draft.retry,[key]:value}})}/>)}
            {([['maxRetries','Provider retry limit',12],['timeoutMs','Provider request timeout (ms)',3600000],['maxRetryDelayMs','Maximum provider retry delay (ms)',3600000]] as const).map(([key,label,max])=>
              <NumberSetting key={key} label={label} max={max} value={draft.retry?.provider?.[key]} update={value=>setDraft({...draft,retry:{...draft.retry,provider:{...draft.retry?.provider,[key]:value}}})}/>)}
            <Setting label="Preferred transport" description="Pi applies this where the selected provider supports it."><Choice label="Preferred transport"
              items={[[inherit,'Inherit'],['auto','Automatic'],['sse','Event stream'],['websocket','WebSocket'],['websocket-cached','Cached WebSocket']]}
              value={draft.transport??inherit} onChange={value=>setDraft({...draft,transport:value===inherit?undefined:value as RuntimeOptions['transport']})}/></Setting>
            <NumberSetting label="HTTP idle timeout (ms)" value={draft.httpIdleTimeoutMs} update={httpIdleTimeoutMs=>setDraft({...draft,httpIdleTimeoutMs})}/>
            <NumberSetting label="WebSocket connect timeout (ms)" value={draft.websocketConnectTimeoutMs} update={websocketConnectTimeoutMs=>setDraft({...draft,websocketConnectTimeoutMs})}/>
          </>}
          {supports('cache','warming','usage')&&<>
            <Separator size="4"/><Heading size="3">Prompt cache</Heading>
            <Setting label="Cache warming" description="Pi refreshes eligible caches when it predicts a benefit. Select idle warming here to let eligible project sessions refresh for up to 30 minutes. Refreshes can use subscription quota.">
              <Choice label="Cache warming" items={[[inherit,'Inherit'],['off','Off'],['streaming','During runs'],['idle','During work and while idle']]} value={draft.cacheWarming??inherit}
                onChange={value=>setDraft({...draft,cacheWarming:value===inherit?undefined:value as RuntimeOptions['cacheWarming']})}/>
            </Setting>
          </>}
          <Flex gap="2" align="center" wrap="wrap">
            <Button type="submit" size="2" disabled={busy||!dirty}>Save native Pi controls</Button>
            <Button type="button" size="2" variant="ghost" color="gray" disabled={busy} onClick={()=>{setDraft({});setNotice('');}}>Reset overrides</Button>
            {notice&&<Text size="1" color="green" role="status">{notice}</Text>}
          </Flex>
        </Flex>
      </fieldset>
    </form>}
    <Separator size="4"/>
    <PiProjectInventory key={project?.id} project={project}/>
    <Separator size="4"/>
    <PiDiagnostics/>
  </Flex>;
}

function ProjectCacheActivity({projectId}:{projectId:string}) {
  const [report,setReport]=useState<CacheReport|null>();
  const [problem,setProblem]=useState('');
  useEffect(()=>{
    const cancel=new AbortController();
    let timer:number;
    async function poll(){
      if(document.visibilityState==='visible'){
        try {
          const result=await request<{cache:CacheReport|null}>(`projects/${projectId}/pi/cache`,undefined,undefined,cancel.signal);
          if(!cancel.signal.aborted){setReport(result.cache);setProblem('');}
        } catch(error){if(!cancel.signal.aborted)setProblem((error as Error).message);}
      }
      if(!cancel.signal.aborted)timer=window.setTimeout(poll,2000);
    }
    void poll();
    return ()=>{cancel.abort();window.clearTimeout(timer);};
  },[projectId]);
  const status=report?.status;
  const activity=report?.activity;
  return <Flex direction="column" gap="1" className="tiller-session-record" aria-label="Pi cache activity">
    <Flex align="center" gap="2" wrap="wrap">
      <Text size="2" weight="medium">Prompt cache activity</Text>
      {report?.model&&<Badge color="gray">{report.model}</Badge>}
    </Flex>
    {problem?<Text size="1" color="red" role="alert">{problem}</Text>:!status?
      <Text size="1" color="gray">{report===undefined?'Loading cache status…':'Pi has yet to report cache activity for this project.'}</Text>:
      <Text size="1" color="gray">
        {status.state==='scheduled'?'Scheduled':status.state==='refreshing'?'Checking or refreshing':'Inactive'}
        {status.reason&&` · ${status.reason}`}
        {status.next_warm_at&&` · Next cache decision at ${new Date(status.next_warm_at).toLocaleTimeString()}`}
        {status.extension_override&&' · Extension override'}
      </Text>}
    {activity&&<>
      <Text size="1" color="gray">Current worker · {activity.requests.toLocaleString()} refresh requests · {activity.completed.toLocaleString()} completed
        {!!activity.unconfirmed&&` · ${activity.unconfirmed.toLocaleString()} without a usage receipt`}</Text>
      <Text size="1" color="gray">{activity.with_cache_reads.toLocaleString()} refreshes with cache reads · {activity.without_cache_reads.toLocaleString()} without cache reads</Text>
      <Text size="1" color="gray">{activity.usage.cacheRead.toLocaleString()} cache-read tokens · {activity.usage.cacheWrite.toLocaleString()} cache-write tokens
        {` · ${activity.usage.input.toLocaleString()} other input · ${activity.usage.output.toLocaleString()} output`}</Text>
    </>}
  </Flex>;
}

export function PiProjectInventory({project}:{project?:Project}) {
  const [observation,setObservation]=useState<{endpoint:string;inventory:Inventory|null}>();
  const [filter,setFilter]=useState('');
  const [problem,setProblem]=useState('');
  const [loading,setLoading]=useState(false);
  const [refresh,setRefresh]=useState(0);
  const [trust,setTrust]=useState('inherit');
  const [trustBusy,setTrustBusy]=useState(false);
  const endpoint=project&&!project.archived&&!project.backup_folder?`projects/${project.id}/pi/resources`:undefined;
  const inventory=observation?.endpoint===endpoint?observation?.inventory:undefined;
  useEffect(()=>{
    if(!endpoint)return;
    const cancel=new AbortController();
    let timer:ReturnType<typeof setTimeout>|undefined;
    async function observe(){
      if(!endpoint||cancel.signal.aborted)return;
      try{
        const value=await request<{inventory:Inventory|null;trust:string}>(endpoint,undefined,undefined,cancel.signal);
        if(cancel.signal.aborted)return;
        setObservation({endpoint,inventory:value.inventory});setTrust(value.trust);setProblem('');
      }catch(error){if(!cancel.signal.aborted)setProblem((error as Error).message);}
      finally{if(!cancel.signal.aborted){setLoading(false);timer=setTimeout(()=>void observe(),5000);}}
    }
    void observe();
    return ()=>{cancel.abort();clearTimeout(timer);};
  },[endpoint,refresh,trustBusy]);
  async function changeTrust(decision:string){
    if(!project||trustBusy)return;
    setTrustBusy(true);setProblem('');
    try{
      const value=await request<{trust:string}>(`projects/${project.id}/pi/trust`,{decision});
      setTrust(value.trust);
    }catch(error){setProblem((error as Error).message);}
    finally{setTrustBusy(false);}
  }
  const needle=filter.trim().toLowerCase();
  const rows=[...inventory?.resources??[],...inventory?.diagnostics??[]].filter(item=>
    !needle||[item.kind,item.name,item.path,item.scope,item.status,item.selected_path,item.package_source,item.description].some(text=>text?.toLowerCase().includes(needle)));
  return <Flex direction="column" gap="2" aria-label="Project Pi resources">
    <Flex align="center" justify="between" gap="2" wrap="wrap">
      <Heading size="3">Project resources reported by Pi</Heading>
      {endpoint&&<Button type="button" variant="soft" color="gray" size="1" disabled={loading} onClick={()=>{setLoading(true);setRefresh(value=>value+1);}}>Refresh resources</Button>}
    </Flex>
    {problem&&<Text role="alert" color="red" size="2">{problem}</Text>}
    {endpoint&&project&&<ProjectPiSetting projectId={project.id}/>}
    {endpoint&&project&&<ProjectCacheActivity projectId={project.id}/>}
    {endpoint&&<Setting label="Project trust" description="Trust allows the project’s Pi configuration and extensions to run locally. Instruction files follow their own discovery setting.">
      <fieldset disabled={trustBusy} style={{border:0,padding:0,margin:0}}>
        <Choice label="Project trust" value={trust} items={[[inherit,'Follow Pi'],['deny','Block project configuration'],['allow','Trust this project']]}
          onChange={value=>void changeTrust(value)}/>
      </fieldset>
    </Setting>}
    {!endpoint?<Text size="2" color="gray">Open a local project to see the resources Pi loads.</Text>:inventory===null
      ?<Text size="2" color="gray">Send a message or run a task in {project?.name} to record its first resource inventory.</Text>
      :inventory&&<>
        <Flex gap="2" wrap="wrap" align="center"><Text size="2" weight="medium">{project?.name}</Text>
          {inventory.model&&<Badge color="gray">{inventory.provider}/{inventory.model}</Badge>}
          {inventory.observed_at&&<Text size="1" color="gray">{new Date(inventory.observed_at*1000).toLocaleString()}</Text>}
        </Flex>
        <TextField.Root size="2" aria-label="Search Pi resources" placeholder="Search resources and paths" value={filter} onChange={event=>setFilter(event.target.value)}/>
        {inventory.truncated&&<Text size="1" color="amber">Pi reported more resources than this view can retain.</Text>}
        {!rows.length&&<Text size="2" color="gray">No matching resources.</Text>}
        {rows.map((item,index)=><Flex key={`${item.kind}-${item.path||item.name}-${index}`} align="start" justify="between" gap="2" className="tiller-session-record">
          <Box minWidth="0" style={{overflowWrap:'anywhere'}}>
            <Text as="div" size="2" weight="medium">{item.name||item.path||item.kind}</Text>
            {item.name&&item.path&&<Text as="div" size="1" color="gray">{item.path}</Text>}
            {item.selected_path&&<Text as="div" size="1" color="gray">Selected source {item.selected_path}</Text>}
            {item.description&&<Text as="div" size="1" color="gray">{item.description}</Text>}
            <Text size="1" color="gray">{[item.kind,item.scope,item.origin].filter(Boolean).join(' · ')}</Text>
          </Box>
          <Badge color={item.status==='loaded'||item.status==='active'?'green':item.status==='failed'||item.status==='error'?'red':'gray'}>{item.status}</Badge>
        </Flex>)}
        <details><Text asChild size="2"><summary>Active model tools ({inventory.active_tools.length})</summary></Text>
          <Flex gap="1" wrap="wrap" mt="2">{inventory.active_tools.map(tool=><Code key={tool}>{tool}</Code>)}</Flex>
        </details>
        {inventory.effective&&<PiSettingsProvenance effective={inventory.effective}/>}
      </>}
    {endpoint&&project&&<PiPackageDirectory project={project} resources={[...inventory?.resources??[],...inventory?.diagnostics??[]]}/>}
  </Flex>;
}


const settingSource:Record<string,string>={
  tiller:'Tiller override',user:'Pi user settings',project:'Pi project settings',pi_default:'Pi default',
};

function PiSettingsProvenance({effective}:{effective:Record<string,unknown>}){
  const [search,setSearch]=useState('');
  const fields=effective.settings as Record<string,{value:unknown;source:string;scope:string;model?:string;runtime_note?:string}>|undefined;
  const query=search.trim().toLowerCase();
  const visible=Object.entries(fields??{}).filter(([key,value])=>
    [key,settingSource[value.source],value.scope,value.model].some(text=>text?.toLowerCase().includes(query)));
  return <details>
    <Text asChild size="2"><summary>Effective runtime settings and their sources</summary></Text>
    <Flex direction="column" gap="2" mt="2">
      <TextField.Root aria-label="Search effective Pi settings" value={search} placeholder="Filter by setting, source, or scope"
        onChange={event=>setSearch(event.target.value)}/>
      {!visible.length&&<Text size="2" color="gray">{fields?'No matching settings.':'Send a project message to capture the effective settings.'}</Text>}
      {visible.map(([key,row])=><Flex key={key} justify="between" align="start" gap="2" wrap="wrap" className="tiller-session-record">
        <Box minWidth="0" style={{overflowWrap:'anywhere'}}>
          <Code>{key}</Code>
          <Text as="div" size="1" color="gray">{settingSource[row.source]||row.source} · {row.model||row.scope}</Text>
          {row.runtime_note&&<Text as="div" size="1" color="gray">{row.runtime_note}</Text>}
        </Box>
        <Badge color="gray">{row.value==null?'Unset':String(row.value)}</Badge>
      </Flex>)}
    </Flex>
  </details>;
}

type Package = {source:string;scope:'user'|'project';installed_path?:string;version?:string;pinned?:boolean;
  status:'disabled'|'available'|'missing'|'unverified';can_change_version:boolean;rollback?:string};
type PackageChange = {action:'install'|'remove'|'set_enabled'|'update'|'change_version'|'rollback';source:string;enabled?:boolean;target?:string};
const packageActions={install:'Install',remove:'Remove',set_enabled:'Change loading for',update:'Update',change_version:'Change version for',rollback:'Roll back'};

function PiPackageDirectory({project,resources}:{project:Project;resources:Resource[]}) {
  const [source,setSource]=useState('');
  const [packages,setPackages]=useState<Package[]>();
  const [busy,setBusy]=useState(false);
  const [problem,setProblem]=useState('');
  const [notice,setNotice]=useState('');
  const [pending,setPending]=useState<PackageChange>();
  async function act(action:PackageChange|{action:'list'}){
    if(busy)return;
    setBusy(true);setProblem('');setPending(undefined);setNotice('');
    try {
      const value=await request<{packages:Package[];message?:string}>(`projects/${project.id}/pi/packages`,action);
      setPackages(value.packages);setNotice(value.message||'');
    } catch(error){setProblem((error as Error).message);}
    finally{setBusy(false);}
  }
  return <details>
    <Text asChild size="2"><summary>Pi packages</summary></Text>
    <Flex direction="column" gap="2" mt="3">
      <Text size="2" color="gray">Manage packages declared in this project. Installed extensions run as local code when Pi loads them in a trusted project.</Text>
      <Flex align="center" gap="2" wrap="wrap">
        <TextField.Root aria-label="Pi package source" placeholder="npm:package@version, git:repository@ref, or local path"
          value={source} onChange={event=>setSource(event.target.value)} maxLength={512} disabled={busy}/>
        <Button type="button" size="2" variant="soft" disabled={busy||!source.trim()} onClick={()=>setPending({action:'install',source:source.trim()})}>Install for project</Button>
        <Button type="button" size="2" variant="ghost" disabled={busy} onClick={()=>void act({action:'list'})}>{packages?'Refresh packages':'List configured packages'}</Button>
      </Flex>
      {pending&&<Flex align="center" gap="2" wrap="wrap" aria-label="Confirm package operation">
        <Text size="2">{pending.action==='set_enabled'?(pending.enabled?'Enable':'Disable'):packageActions[pending.action]} <Code>{pending.source}</Code></Text>
        {pending.action==='rollback'&&<Text size="1" color="gray">Saved revision {packages?.find(item=>item.source===pending.source&&item.scope==='project')?.rollback}</Text>}
        {pending.action==='change_version'&&<TextField.Root aria-label="New Pi package version or ref" placeholder="Package source with the new version or ref"
          maxLength={512} value={pending.target??''} onChange={event=>setPending({...pending,target:event.target.value})}/>}
        <Button type="button" size="2" disabled={pending.action==='change_version'&&(!pending.target?.trim()||pending.target.trim()===pending.source)}
          onClick={()=>void act({...pending,target:pending.target?.trim()})}>Confirm</Button>
        <Button type="button" size="2" variant="ghost" color="gray" onClick={()=>setPending(undefined)}>Cancel</Button>
      </Flex>}
      {busy&&<Text size="2" role="status">Pi is processing the package command…</Text>}
      {notice&&<Text size="2" role="status">{notice}</Text>}
      {problem&&<Text size="2" role="alert" color="red">{problem}</Text>}
      {packages?.length===0&&<Text size="2" color="gray">There are no configured Pi packages.</Text>}
      {packages?.map(item=>{
        const contributions=resources.filter(resource=>resource.package_source===item.source&&resource.scope===item.scope);
        return <Flex key={item.scope+'/'+item.source} className="tiller-session-record" direction="column" gap="2">
          <Flex align="start" justify="between" gap="2">
            <Box minWidth="0" style={{overflowWrap:'anywhere'}}><Code>{item.source}</Code>
              {item.installed_path&&<Text as="div" size="1" color="gray">{item.installed_path}</Text>}
              <Text as="div" size="1" color="gray">{item.scope==='project'?'Project':'Pi user settings'}{item.version&&` · ${item.version}`}{item.pinned&&' · Pinned'}</Text>
            </Box>
            <Badge color={item.status==='available'?'green':item.status==='missing'?'amber':'gray'}>{item.status}</Badge>
          </Flex>
          {!!contributions.length&&<details><Text size="1" asChild><summary>Reported contributions ({contributions.length})</summary></Text>
            {contributions.map((resource,index)=><Text size="1" as="div" key={index}>{resource.kind} · {resource.name||resource.path} · {resource.status}</Text>)}
          </details>}
          {item.scope==='project'&&<Flex align="center" gap="2" wrap="wrap">
            <Button size="1" type="button" variant="soft" disabled={busy}
              onClick={()=>setPending({action:'set_enabled',source:item.source,enabled:item.status==='disabled'})}>{item.status==='disabled'?'Enable':'Disable'}</Button>
            {item.can_change_version&&<>
              {!item.pinned&&item.status!=='missing'&&<Button size="1" type="button" variant="soft" disabled={busy}
                onClick={()=>setPending({action:'update',source:item.source})}>Update</Button>}
              <Button size="1" type="button" variant="soft" disabled={busy}
                onClick={()=>setPending({action:'change_version',source:item.source,target:item.source})}>Set version or ref</Button>
            </>}
            {item.rollback&&<Button size="1" type="button" variant="soft" disabled={busy} title={item.rollback}
              onClick={()=>setPending({action:'rollback',source:item.source})}>Roll back</Button>}
            <Button size="1" type="button" variant="ghost" color="red" disabled={busy}
              onClick={()=>setPending({action:'remove',source:item.source})}>Remove</Button>
          </Flex>}
        </Flex>;
      })}
    </Flex>
  </details>;
}

function getCommands(resources:Resource[]) {
  return resources.flatMap(resource=>resource.status==='loaded'&&['skill','prompt'].includes(resource.kind)
    &&resource.name&&/^[a-zA-Z0-9_-]+$/.test(resource.name)
    ? [{...resource,command:`/${resource.kind==='skill'?'skill:':''}${resource.name}`}] : []);
}

export function usePiCommandOptions(projectId:string|undefined,draft:string) {
  const startsCommand=/^\/(?:skill:)?[A-Za-z0-9_-]*$/.test(draft);
  const source=startsCommand?projectId:undefined;
  const [loaded,setLoaded]=useState<{projectId:string;resources:Resource[]}>();
  useEffect(()=>{
    if(!source)return;
    const controller=new AbortController();
    void request<{inventory:Inventory|null}>(`projects/${source}/pi/resources`,undefined,undefined,controller.signal)
      .then(result=>{
        if(!controller.signal.aborted)setLoaded({projectId:source,resources:result.inventory?.resources??[]});
      }).catch(()=>{/* The command is still available for direct entry. */});
    return ()=>controller.abort();
  },[source]);
  if(!source||loaded?.projectId!==source)return [];
  const query=draft.slice(1).toLowerCase();
  return getCommands(loaded.resources).filter(item=>item.command.toLowerCase().startsWith(draft.toLowerCase())
    || item.name?.toLowerCase().startsWith(query)).slice(0,7);
}

export function PiResourcePicker({project,onPick,onClose}:{project:Project;onPick:(command:string)=>void;onClose:()=>void}) {
  const [resources,setResources]=useState<Resource[]>();
  const [filter,setFilter]=useState('');
  const [problem,setProblem]=useState('');
  useEffect(()=>{
    const controller=new AbortController();
    void request<{inventory:Inventory|null}>(`projects/${project.id}/pi/resources`,undefined,undefined,controller.signal)
      .then(value=>{if(!controller.signal.aborted)setResources(value.inventory?.resources??[]);})
      .catch(error=>{if(!controller.signal.aborted)setProblem((error as Error).message);});
    return ()=>controller.abort();
  },[project.id]);
  const [preview,setPreview]=useState<{name:string;content:string;truncated:boolean}>();
  const [opening,setOpening]=useState<string>();
  const options=resources&&getCommands(resources).filter(item=>[item.name,item.description,item.kind]
    .some(value=>value?.toLowerCase().includes(filter.trim().toLowerCase())));
  async function open(item:Resource) {
    if(!item.path||opening)return;
    setOpening(item.path);setProblem('');
    try{
      setPreview(await request(`projects/${project.id}/pi/resources/preview`,{kind:item.kind,path:item.path}));
    }catch(error){setProblem((error as Error).message);}
    finally{setOpening(undefined);}
  }
  return <Dialog title="Pi skills and prompts" subtitle={project.name} onClose={onClose}>
    <Flex direction="column" gap="2">
      <TextField.Root aria-label="Search Pi skills and prompts" autoFocus placeholder="Search names and descriptions" value={filter} onChange={event=>setFilter(event.target.value)}/>
      {problem&&<Text role="alert" color="red" size="2">{problem}</Text>}
      {!problem&&!options&&<Text size="2" color="gray">Loading project resources…</Text>}
      {options?.length===0&&<Text size="2" color="gray">{filter?'No matching skills or prompts.':'Pi has yet to report any skills or prompts for this project.'}</Text>}
      <Flex direction="column" gap="2" maxHeight="50vh" overflow="auto">
        {options?.map((item,index)=>{
          const command=item.command;
          return <Flex key={command+index} justify="between" align="start" gap="2" className="tiller-session-record">
            <Box minWidth="0">
              <Code>{command}</Code>
              {item.description&&<Text as="div" size="2" color="gray">{item.description}</Text>}
              {item.path&&<Text as="div" size="1" color="gray" style={{overflowWrap:'anywhere'}}>{item.path}</Text>}
              {(item.scope||item.package_source)&&<Text size="1" color="gray">{[item.scope,item.package_source].filter(Boolean).join(' · ')}</Text>}
            </Box>
            <Flex direction="column" gap="2">
              {item.path&&<Button type="button" size="1" variant="ghost" color="gray" disabled={!!opening} onClick={()=>void open(item)}>Preview</Button>}
              <Button type="button" size="1" variant="soft" onClick={()=>onPick(command)}>Use</Button>
            </Flex>
          </Flex>;
        })}
      </Flex>
      {preview&&<Flex direction="column" gap="2" aria-label="Pi resource preview">
        <Flex justify="between" align="center" gap="2">
          <Heading size="2">{preview.name}</Heading>
          <Button type="button" size="1" variant="ghost" color="gray" onClick={()=>setPreview(undefined)}>Close preview</Button>
        </Flex>
        {preview.truncated&&<Text size="1" color="gray">Preview limited to the first 64 KiB.</Text>}
        <Box asChild style={{maxHeight:'25vh',overflow:'auto',whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>
          <pre tabIndex={0}>{preview.content}</pre>
        </Box>
      </Flex>}
    </Flex>
  </Dialog>;
}

type DiagnosticsReport={pi_version?:string;bundled_runtime:boolean;parked_pi_workers?:number;subscriptions:{gpt:boolean;claude:boolean};last_run_turn?:{observed_at_ms:number;settings:Record<string,string|number|boolean|null>|null};last_inventory?:Record<string,unknown>};

function PiDiagnostics(){
  const [report,setReport]=useState<DiagnosticsReport>();
  const [busy,setBusy]=useState(false);
  const [problem,setProblem]=useState('');
  const [notice,setNotice]=useState('');
  async function inspect(save:boolean){
    if(busy)return;
    setBusy(true);setProblem('');setNotice('');
    try{
      if(save){
        const result=await request<{saved:boolean}>('desktop/export-pi-diagnostics',{}, {'x-tiller-desktop':'export-pi-diagnostics'});
        if(result.saved)setNotice('Saved redacted diagnostics');
      }else{
        setReport(await request<DiagnosticsReport>('settings/pi/diagnostics'));
      }
    }catch(error){setProblem((error as Error).message);}
    finally{setBusy(false);}
  }
  return <Flex direction="column" gap="2" aria-label="Pi diagnostics">
    <Heading size="3">Runtime diagnostics</Heading>
    <Text size="2" color="gray">Check the bundle, subscription readiness, and latest resource load. The saved report omits file paths, chat content, resource names, and credentials.</Text>
    <Flex gap="2" wrap="wrap">
      <Button size="2" type="button" variant="soft" disabled={busy} onClick={()=>void inspect(false)}>Check runtime</Button>
      <Button size="2" type="button" variant="soft" color="gray" disabled={busy} onClick={()=>void inspect(true)}>Save redacted diagnostics</Button>
    </Flex>
    {notice&&<Text role="status" size="2" color="green">{notice}</Text>}
    {problem&&<Text role="alert" size="2" color="red">{problem}</Text>}
    {report&&<>
      <Flex gap="2" wrap="wrap">
        <Badge color="gray">{report.pi_version?`Pi ${report.pi_version}`:'Pi version unavailable'}</Badge>
        {report.parked_pi_workers!==undefined&&<Badge color="gray">{report.parked_pi_workers} idle Pi workers</Badge>}
        <Badge color={report.subscriptions.gpt?'green':'amber'}>GPT {report.subscriptions.gpt?'ready':'sign-in required'}</Badge>
        <Badge color={report.subscriptions.claude?'green':'amber'}>Claude {report.subscriptions.claude?'ready':'sign-in required'}</Badge>
      </Flex>
      {report.last_run_turn?.settings?<Box>
        <Heading size="2">Settings used by the last measured run turn</Heading>
        <Text size="1" color="gray">{new Date(report.last_run_turn.observed_at_ms).toLocaleString()}</Text>
        <dl>{Object.entries(report.last_run_turn.settings).map(([key,value])=><Flex key={key} justify="between" gap="2">
          <Text asChild size="2"><dt>{key.replaceAll('_',' ')}</dt></Text>
          <Text asChild size="2"><dd>{value===null?'Provider default':String(value)}</dd></Text>
        </Flex>)}</dl>
      </Box>:<Text size="2" color="gray">No runtime settings were recorded for the last measured run turn.</Text>}
      {report.last_inventory?<details><Text asChild size="2"><summary>Redacted latest inventory</summary></Text>
        <pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{JSON.stringify(report.last_inventory,null,2)}</pre>
      </details>:<Text size="2" color="gray">This profile has no observed project inventory yet.</Text>}
    </>}
  </Flex>;
}
