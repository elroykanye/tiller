'use client';

import {ProjectCluster} from './project-cluster';
import { useEffect, useMemo, useRef, useState, type FormEvent, type RefObject } from 'react';
import { Badge, Box, Button, Callout, Card, Checkbox, Flex, Heading, Link, ScrollArea, Text, TextArea, TextField, VisuallyHidden } from '@radix-ui/themes';
import { ArrowLeft, Cable, ChevronRight, Globe, History, LogIn, Plus, RefreshCw, Search, Shield, Terminal } from 'lucide-react';
import { Choice, Dialog, request, type Project } from './workspace';

type Transport = {type:'http';url:string;piAccount?:boolean;oauth?:{clientId?:string;callbackUrl?:string;scope?:string}} | {type:'stdio';command:string;args:string[];mounts?:string[]};
type Server = {name:string} & Transport;
type Catalog = {
  slack_registration?:{clientId:string;callbackUrl:string}|null;
  servers:Record<string,Server>;
  projects:Record<string,Record<string,string[]>>;
  sign_in:Record<string,{pending?:boolean;cancellable?:boolean;cancelling?:boolean;cancelled?:boolean;finished?:boolean;error?:string}>;
};
type Probe = {state:string;tools:string[];error?:string};
type SignIn = Catalog['sign_in'][string];
const endpoint=(name:string)=>'connectors/server/'+encodeURIComponent(name);

function inspectServer(name:string):Promise<Probe> {
  return request<Probe>(endpoint(name),{action:'inspect'})
    .catch(failure=>({state:'failed',tools:[],error:(failure as Error).message}));
}

function connectionStatus(probe?:Probe,auth?:SignIn):{label:string;color:'green'|'gray'|'amber'|'red'} {
  if(auth?.pending)return {label:auth.cancelling?'Cancelling':'Signing in',color:'amber'};
  if(probe?.state==='needs-auth')return {label:'Needs sign-in',color:'amber'};
  if(probe?.state==='connected')return {label:'Connected',color:'green'};
  if(auth?.error||probe?.error||probe?.state==='failed')return {label:'Needs attention',color:'red'};
  return {label:'Unchecked',color:'gray'};
}

type ConnectorPreset = {
  id:string; label:string; url:string; docs:string;
  access:'oauth'|'registered'|'public'|'desktop';
  keywords?:string; slackSetup?:string;
};

const googleDocs='https://developers.google.com/workspace/guides/configure-mcp-servers';
const googleServices=[
  ['gmail','Gmail','gmailmcp'],['drive','Google Drive','drivemcp'],['docs','Google Docs','docsmcp'],
  ['sheets','Google Sheets','sheetsmcp'],['slides','Google Slides','slidesmcp'],
  ['calendar','Google Calendar','calendarmcp'],['chat','Google Chat','chatmcp'],
  ['tasks','Google Tasks','tasksmcp'],['people','Google Contacts','people'],
];
const presets:ConnectorPreset[]=[
  {id:'slack',label:'Slack',url:'https://mcp.slack.com/mcp',docs:'https://docs.slack.dev/ai/slack-mcp-server/connect-to-harnesses/',access:'registered'},
  {id:'zapier',label:'Zapier',keywords:'Slack Gmail actions',slackSetup:'https://zapier.com/mcp/slack',url:'https://mcp.zapier.com/api/v1/connect',docs:'https://github.com/zapier/mcp',access:'oauth'},
  {id:'pipedream',label:'Pipedream',keywords:'Slack Gmail workflows',slackSetup:'https://mcp.pipedream.com/app/slack_v2',url:'https://mcp.pipedream.net/v2',docs:'https://mcp.pipedream.com/configuration',access:'oauth'},
  {id:'composio',label:'Composio',keywords:'Slack Gmail GitHub apps',slackSetup:'https://docs.composio.dev/docs/composio-connect',url:'https://connect.composio.dev/mcp',docs:'https://docs.composio.dev/docs/composio-connect',access:'oauth'},
  {id:'atlassian',label:'Atlassian',keywords:'Jira Confluence Bitbucket',url:'https://mcp.atlassian.com/v2/mcp',docs:'https://support.atlassian.com/atlassian-ai-gateway/docs/get-started-with-the-atlassian-remote-mcp-server/',access:'oauth'},
  {id:'github',label:'GitHub',keywords:'repositories issues pull requests',url:'https://api.githubcopilot.com/mcp/',docs:'https://github.com/github/github-mcp-server',access:'registered'},
  {id:'figma-desktop',label:'Figma Desktop',url:'http://127.0.0.1:3845/mcp',docs:'https://developers.figma.com/docs/figma-mcp-server/local-server-installation/',access:'desktop'},
  {id:'linear',label:'Linear',url:'https://mcp.linear.app/mcp',docs:'https://linear.app/docs/mcp',access:'oauth'},
  {id:'notion',label:'Notion',url:'https://mcp.notion.com/mcp',docs:'https://developers.notion.com/guides/mcp/get-started-with-mcp',access:'oauth'},
  ...googleServices.map(([id,label,host]):ConnectorPreset=>({id:'google-'+id,label,url:'https://'+host+'.googleapis.com/mcp/v1',docs:googleDocs,access:'registered',keywords:'Google Workspace'})),
  {id:'sentry',label:'Sentry',url:'https://mcp.sentry.dev/mcp',docs:'https://mcp.sentry.dev/',access:'oauth'},
  {id:'cloudflare',label:'Cloudflare',url:'https://mcp.cloudflare.com/mcp',docs:'https://developers.cloudflare.com/agents/model-context-protocol/cloudflare/servers-for-cloudflare/',access:'oauth'},
  {id:'supabase',label:'Supabase (read-only)',url:'https://mcp.supabase.com/mcp?read_only=true',docs:'https://supabase.com/docs/guides/ai-tools/mcp',access:'oauth'},
  {id:'microsoft-learn',label:'Microsoft Learn',keywords:'Azure documentation',url:'https://learn.microsoft.com/api/mcp',docs:'https://learn.microsoft.com/en-us/training/support/mcp',access:'public'},
];
const accessLabel={oauth:'Browser sign-in',registered:'Registered OAuth app required',public:'No sign-in required',desktop:'Requires local desktop server'};
type Preset = 'custom' | typeof presets[number]['id'];
const presetChoices: readonly (readonly [Preset,string])[]=[
  ['custom','Custom server'],...presets.map(preset=>[preset.id,preset.label] as const),
];


export function Connectors({project,onClose}:{project?:Project;onClose:()=>void}) {
  const [catalog,setCatalog]=useState<Catalog>();
  const [selected,setSelected]=useState('');
  const [showHistory,setShowHistory]=useState(false);
  const [adding,setAdding]=useState(false);
  const [presetId,setPresetId]=useState<Preset>('custom');
  const [type,setType]=useState<Transport['type']>('http');
  const [name,setName]=useState('');
  const [target,setTarget]=useState('');
  const [args,setArgs]=useState('');
  const [mounts,setMounts]=useState('');
  const [trusted,setTrusted]=useState(false);
  const [clientId,setClientId]=useState('');
  const [callbackUrl,setCallbackUrl]=useState('');
  const [scopes,setScopes]=useState('');
  const [probes,setProbes]=useState<Record<string,Probe>>({});
  const [presetSearch,setPresetSearch]=useState('');
  const [filter,setFilter]=useState('');
  const [busy,setBusy]=useState(false);
  const [problem,setProblem]=useState('');
  const [remove,setRemove]=useState(false);
  const server=catalog?.servers[selected];
  const selectedPreset=presets.find(entry=>server?.type==='http'&&entry.url===server.url);
  const auth=catalog?.sign_in[selected];
  const probe=probes[selected];
  const status=connectionStatus(probe,auth);
  const servers=Object.values(catalog?.servers||{}).sort((left,right)=>left.name.localeCompare(right.name));
  const granted=project?catalog?.projects[project.id]?.[selected]||[]:[];
  const available=Array.from(new Set([...(probe?.tools||[]),...granted])).sort();
  const filtered=available.filter(tool=>tool.toLowerCase().includes(filter.trim().toLowerCase()));
  const preset=presets.find(entry=>entry.id===presetId);
  const visiblePresets=presets.filter(entry=>(entry.label+' '+(entry.keywords??'')).toLowerCase().includes(presetSearch.trim().toLowerCase()));
  const requiresClientId=preset?.access==='registered';
  const canAdd=!busy&&Boolean(name.trim()&&target.trim())
    &&(type==='http'?(!requiresClientId||Boolean(clientId.trim()&&callbackUrl.trim())):trusted);


  useEffect(()=>{
    let active=true;
    let fetching=false;
    async function refresh(){
      if(fetching)return;
      fetching=true;
      try {
        const data=await request<Catalog>('connectors');
        if(active)setCatalog(data);
      } catch(failure) {
        if(active)setProblem((failure as Error).message);
      } finally {fetching=false;}
    }
    void refresh();
    const timer=setInterval(()=>void refresh(),1500);
    return ()=>{active=false;clearInterval(timer);};
  },[]);

  useEffect(()=>{
    if(!selected||!auth?.finished)return;
    let active=true;
    void inspectServer(selected).then(result=>{
      if(active)setProbes(previous=>({...previous,[selected]:result}));
    });
    return ()=>{active=false;};
  },[selected,auth?.finished]);

  function select(value:string){
    setSelected(value);setAdding(false);setFilter('');setProblem('');setRemove(false);
  }
  function clearProbe(serverName:string){
    setProbes(previous=>{
      const next={...previous};
      delete next[serverName];
      return next;
    });
  }
  async function perform(action:()=>Promise<void>){
    setBusy(true);setProblem('');
    try {await action();}
    catch(failure){setProblem((failure as Error).message);}
    finally {setBusy(false);}
  }
  function choosePreset(value:Preset){
    const chosen=presets.find(entry=>entry.id===value);
    setPresetId(value);setType('http');setName(chosen?.id||'');setTarget(chosen?.url||'');
    setArgs('');setMounts('');setClientId('');setCallbackUrl('');setScopes('');setTrusted(false);
  }
  function changeTarget(value:string){
    setTarget(value);
    if(preset&&value!==preset.url){
      setPresetId('custom');setClientId('');setCallbackUrl('');setScopes('');
    }
  }
  async function signIn(serverName:string){
    clearProbe(serverName);
    await request(endpoint(serverName),{action:'login'});
    setCatalog(await request<Catalog>('connectors'));
  }
  async function connectPreset(entry:typeof presets[number]){
    if(!catalog)return;
    const existing=catalog.servers[entry.id];
    if(existing&&(existing.type!=='http'||existing.url!==entry.url)){
      throw Error('A custom server already uses this name. Select it in Servers to manage its connection.');
    }
    if(!existing){
      const oauth=entry.id==='slack'?catalog.slack_registration:undefined;

      await request('connectors',{name:entry.id,type:'http',url:entry.url,piAccount:entry.access!=='desktop'&&entry.access!=='public',oauth:oauth??undefined});
      setCatalog(await request<Catalog>('connectors'));
    }
    select(entry.id);
    if(entry.access==='desktop'||entry.access==='public'){
      const result=await inspectServer(entry.id);
      setProbes(previous=>({...previous,[entry.id]:result}));
    }else {
      const probe=await inspectServer(entry.id);
      setProbes(previous=>({...previous,[entry.id]:probe}));
      if(probe.state==='needs-auth')await signIn(entry.id);
    }
  }
  function add(event:FormEvent){
    event.preventDefault();
    if(!canAdd)return;
    const login=type==='http'&&(event.nativeEvent as SubmitEvent).submitter?.getAttribute('value')==='login';
    const id=clientId.trim()||undefined;
    const scope=scopes.trim().split(/\s+/).join(' ')||undefined;
    const oauth=id||scope?{clientId:id,callbackUrl:id?(callbackUrl.trim()||undefined):undefined,scope}:undefined;
    void perform(async()=>{
      const entry:Server=type==='http'
        ? {name:name.trim(),type,url:target.trim(),oauth,piAccount:preset&&preset.access!=='desktop'&&preset.access!=='public'}
        : {name:name.trim(),type,command:target.trim(),args:args.split('\n').filter(Boolean),mounts:mounts.split('\n').map(path=>path.trim()).filter(Boolean)};
      await request('connectors',{...entry,trusted});
      setCatalog(previous=>({
        ...previous,servers:{...previous?.servers,[entry.name]:entry},
        projects:previous?.projects??{},
        sign_in:previous?.sign_in??{},
      }));
      select(entry.name);
      choosePreset('custom');
      if(login)await signIn(entry.name);
      else setCatalog(await request<Catalog>('connectors'));
    });
  }
  async function setTool(tool:string,allow:boolean){
    if(!project)return;
    await request(endpoint(selected),{action:'tools',project:project.id,tools:allow?[...granted,tool]:granted.filter(item=>item!==tool)});
    setCatalog(await request<Catalog>('connectors'));
  }

  return <Flex direction="column" flexGrow="1" minHeight="0" className="tiller-mcp" aria-label="Connectors">
    <Flex align="center" justify="between" px="4" py="3" gap="3" wrap="wrap" className="tiller-mcp-header">
      <Flex gap="2" align="center"><Cable size={19} aria-hidden="true"/><Heading size="4">MCP connectors</Heading></Flex>
      <Flex gap="2" align="center" wrap="wrap">
        {project&&<Button size="2" variant="ghost" color="gray" onClick={()=>setShowHistory(true)}><History size={15}/> Approval history</Button>}
        <Button size="2" variant="ghost" color="gray" onClick={onClose}><ArrowLeft size={15}/> Back to chat</Button>
      </Flex>
    </Flex>
    <div className="tiller-mcp-layout">
      <nav aria-label="MCP servers" className="tiller-mcp-directory">
        <Flex align="center" justify="between" px="2">
          <Heading size="2">Servers</Heading>
          {catalog&&<Text size="1" color="gray">{servers.length}</Text>}
        </Flex>
        <Button size="2" variant={adding?'soft':'outline'} color={adding?undefined:'gray'} disabled={busy}
          onClick={()=>{setAdding(true);setProblem('');}}><Plus size={15}/> Add MCP server</Button>
        <ScrollArea className="tiller-mcp-server-scroll" scrollbars="vertical">
          <Flex direction="column" gap="1" pr="1">
            {servers.map(entry=>{
              const current=!adding&&selected===entry.name;
              const health=connectionStatus(probes[entry.name],catalog?.sign_in[entry.name]);
              const Icon=entry.type==='http'?Globe:Terminal;
              const statusId='mcp-server-status-'+entry.name;
              return <Button key={entry.name} className="tiller-mcp-server" aria-label={entry.name} title={entry.name} aria-describedby={statusId} aria-current={current||undefined}
                size="2" variant={current?'soft':'ghost'} color="gray" disabled={busy} onClick={()=>select(entry.name)}>
                <Box className="tiller-mcp-server-icon"><Icon size={16} aria-hidden="true"/></Box>
                <Flex direction="column" align="start" minWidth="0">
                  <Text size="2" weight="medium" className="tiller-mcp-server-name">{entry.name}</Text>
                  <Text id={statusId} size="1" color={health.color}>{health.label}</Text>
                </Flex>
                {current&&<ChevronRight size={14} aria-hidden="true" className="tiller-mcp-current"/>}
              </Button>;
            })}
            {catalog&&!servers.length&&<Text size="1" color="gray" mx="2">No configured servers</Text>}
            <Heading as="h3" size="2" mx="2" mt="3">Available presets</Heading>
            <TextField.Root size="2" aria-label="Search connector presets" placeholder="Search presets…" value={presetSearch} onChange={event=>setPresetSearch(event.target.value)}/>
            {visiblePresets.length===0&&<Text size="1" color="gray" mx="2">No matching presets</Text>}
            {visiblePresets.map(entry=>{
              const local=entry.access==='desktop'||entry.access==='public';
              return <Flex key={entry.id} direction="column" gap="1" px="2" py="1">
                <Flex justify="between" align="center" gap="2" wrap="wrap">
                  <Button type="button" variant="ghost" size="2" color="gray" disabled={busy}
                    aria-label={'Set up '+entry.label+' MCP'} onClick={()=>{choosePreset(entry.id);setAdding(true);setProblem('')}}>{entry.label}</Button>
                  <Button type="button" variant="soft" size="1" disabled={!catalog||busy||catalog.sign_in[entry.id]?.pending}
                    aria-label={(local?'Connect to ':'Sign in to ')+entry.label} onClick={()=>void perform(()=>connectPreset(entry))}>{local?'Connect':'Sign in'}</Button>
                </Flex>
                <Text size="1" color="gray">{entry.id==='slack'&&catalog?.slack_registration?'Browser sign-in':accessLabel[entry.access]}</Text>

              </Flex>;
            })}
          </Flex>
        </ScrollArea>
      </nav>
    <ScrollArea className="tiller-mcp-detail" scrollbars="vertical"><Flex direction="column" gap="4" p="4" className="tiller-mcp-content">
      {problem&&<Callout.Root color="red" size="1" role="alert"><Callout.Text>{problem}</Callout.Text></Callout.Root>}

      {adding?<><Heading size="4">Add a server</Heading><Card size="2"><form onSubmit={add}><Flex direction="column" gap="3">
        <Flex gap="2" wrap="wrap" align="center">
          <Choice size="2" label="Server preset" value={presetId} items={presetChoices} onChange={choosePreset}/>
          {preset?.id==='atlassian'&&<Text size="1">Jira, Confluence and linked Bitbucket workspaces</Text>}
          {preset&&<Link size="2" href={preset.docs} target="_blank" rel="noreferrer" aria-label={preset.label+' setup documentation'}>Provider setup</Link>}
        </Flex>
        <Text as="label" size="2">Server name<TextField.Root value={name} onChange={event=>setName(event.target.value)} required maxLength={48}/></Text>
        <Choice size="2" label="Transport" value={type} items={[[ 'http','Streamable HTTP' ],[ 'stdio','Local executable' ]]} onChange={value=>{setType(value as Transport['type']);setPresetId('custom');setTarget('');setClientId('');setCallbackUrl('');setScopes('');setTrusted(false);}}/>
        <Text as="label" size="2">{type==='http'?'Server URL':'Executable'}<TextField.Root value={target} onChange={event=>changeTarget(event.target.value)} required type={type==='http'?'url':'text'} placeholder={type==='http'?'https://example.com/mcp':'npx'}/></Text>
        {type==='http'&&<details open={requiresClientId||undefined}>
          <summary>OAuth client settings</summary>
          <Flex direction="column" gap="2" mt="2">
            <Text as="label" size="2">Client ID<TextField.Root value={clientId} onChange={event=>setClientId(event.target.value)} required={requiresClientId} maxLength={256}/></Text>
            <Text as="label" size="2">Registered callback URL<TextField.Root value={callbackUrl} onChange={event=>setCallbackUrl(event.target.value)} disabled={!clientId.trim()} required={requiresClientId} type="url" placeholder="http://localhost:8765/callback"/></Text>
            <Text size="1" color="gray">{requiresClientId?'Use the provider’s registered public client ID and loopback callback URL.':'Use these settings if the server requires a preregistered public OAuth client.'}</Text>
            <Text as="label" size="2">OAuth scopes (optional)<TextField.Root value={scopes} onChange={event=>setScopes(event.target.value)} maxLength={2048} placeholder="Space-separated scopes"/></Text>
          </Flex>
        </details>}
        {type==='stdio'&&<>
          <Text as="label" size="2">Arguments, one per line<TextArea value={args} onChange={event=>setArgs(event.target.value)} rows={3}/></Text>
          <Text as="label" size="2">Read-only files or folders, one absolute path per line<TextArea value={mounts} onChange={event=>setMounts(event.target.value)} rows={3} placeholder="/home/me/connector/server.js"/></Text>
          <Flex asChild gap="2" align="center">
            <label><Checkbox checked={trusted} onCheckedChange={value=>setTrusted(value===true)}/><Text size="2">I trust this executable to use the paths I selected and access the network.</Text></label>
          </Flex>
        </>}
        <Flex gap="2" wrap="wrap">
          <Button type="submit" size="2" disabled={!canAdd}>Add server</Button>
          {type==='http'&&<Button type="submit" value="login" size="2" variant="soft" disabled={!canAdd}>Add and sign in</Button>}
          <Button type="button" size="2" variant="ghost" color="gray" disabled={busy} onClick={()=>setAdding(false)}>Cancel</Button>
        </Flex>
      </Flex></form></Card></>:server?<>
        <Flex justify="between" gap="2" align="start">
          <Box minWidth="0"><Heading size="4" style={{overflowWrap:'anywhere'}}>{server.name}</Heading><Text size="2" color="gray">{server.type==='http'?'Streamable HTTP':'Local executable'}</Text></Box>
          <Badge color={status.color}>{status.label}</Badge>
        </Flex>
        <Card asChild size="2"><section aria-label="Connection"><Flex direction="column" gap="3">
        <Box minWidth="0"><Heading size="2">Connection</Heading><Text size="2" color="gray" style={{overflowWrap:'anywhere'}}>{server.type==='http'?server.url:server.command}</Text></Box>
        {server.type==='http'&&server.oauth?.scope&&<Box role="region" aria-label="Requested OAuth scopes">
          <Text as="div" size="1" color="gray">Requested OAuth scopes</Text>
          <Text size="2" style={{overflowWrap:'anywhere'}}>{server.oauth.scope}</Text>
        </Box>}
        <Flex gap="2" wrap="wrap">
          <Button size="2" variant="soft" color="gray" disabled={busy||auth?.pending} onClick={()=>void perform(async()=>{
            const result=await inspectServer(selected);
            setProbes(previous=>({...previous,[selected]:result}));
          })}><RefreshCw size={14}/> Check connection</Button>
          {server.type==='http'&&<>
            <Button size="2" variant="soft" disabled={busy||auth?.pending} onClick={()=>void perform(()=>signIn(selected))}><LogIn size={14}/> Sign in with browser</Button>
            {auth?.cancellable&&<Button size="2" variant="soft" color="gray" disabled={busy} onClick={()=>void perform(async()=>{
              await request(endpoint(selected),{action:'cancel_login'});
              setCatalog(await request<Catalog>('connectors'));
            })}>Cancel sign-in</Button>}
            <Button size="2" variant="ghost" color="gray" disabled={busy||auth?.pending} onClick={()=>void perform(async()=>{await request(endpoint(selected),{action:'logout'});clearProbe(selected);setCatalog(await request<Catalog>('connectors'));})}>Sign out</Button>
          </>}
          <Button size="2" variant="ghost" color="gray" disabled={busy||auth?.pending} onClick={()=>setRemove(!remove)}>Remove server</Button>
        </Flex>
        {selectedPreset?.id==='slack'&&<Box>
          <Heading size="2">Connect through another provider</Heading>
          <Text as="p" size="2" color="gray">These services manage their own Slack app. Choose a provider, sign in, then link your Slack workspace there.</Text>
          <Flex gap="2" wrap="wrap">{presets.filter(entry=>entry.slackSetup).map(entry=><Button key={entry.id} variant="soft" size="2" disabled={busy||auth?.pending} onClick={()=>void perform(()=>connectPreset(entry))}>{entry.label}</Button>)}</Flex>
        </Box>}
        {selectedPreset?.slackSetup&&<Box>
          <Text as="p" size="2">Sign in to {selectedPreset.label}, then authorize the Slack workspace and actions you want to use through that provider.</Text>
          <Link href={selectedPreset.slackSetup} target="_blank" rel="noreferrer">{selectedPreset.label} Slack setup</Link>
        </Box>}
        {remove&&<Flex align="center" gap="2" wrap="wrap"><Text size="2">Remove this server and its project permissions?</Text><Button size="2" color="red" disabled={busy} onClick={()=>void perform(async()=>{await request(endpoint(selected),{action:'remove'});clearProbe(selected);setCatalog(await request<Catalog>('connectors'));select('');})}>Remove</Button></Flex>}
        {probe?.error&&<Text size="2" color="red" role="alert">{probe.error}</Text>}
        {auth?.pending&&<Text size="2" color="gray" role="status">{auth.cancelling?'Cancelling sign-in…':'Waiting for browser sign-in…'}</Text>}
        {auth?.cancelled&&<Text size="2" color="gray" role="status">Sign-in cancelled.</Text>}
        {auth?.error&&<Text size="2" color="red" role="alert">{auth.error}</Text>}
        {server.type==='http'&&server.piAccount&&<Text size="1" color="gray">Uses Pi’s account for this server. Signing out also signs Pi out.</Text>}
        {auth?.finished&&!probe&&<Text size="2" color="gray">Authentication request finished. Check the connection for available tools.</Text>}
        </Flex></section></Card>
        <Card asChild size="2"><section aria-label="Project tool access"><Flex direction="column" gap="3">
        <Flex justify="between" align="start" gap="2" wrap="wrap">
          <Box minWidth="0"><Heading size="2">Project tool access</Heading>{project&&<Text size="2" color="gray" style={{overflowWrap:'anywhere'}}>{project.name}</Text>}</Box>
          {project&&available.length>0&&<Badge color="gray">{granted.length} of {available.length} tools enabled</Badge>}
        </Flex>
        {!project?<Text size="2" color="gray">Open a project to choose which tools its chats and build runs can use.</Text>:<>
          <Text size="2" color="gray">Every connector call asks for approval in chat.</Text>
          {!available.length?<Text size="2" color="gray">{probe?.state==='connected'?'This server did not publish any tools.':'Check the connection to find available tools.'}</Text>:<>
            <TextField.Root size="2" aria-label="Filter tools" placeholder="Filter tools" value={filter} onChange={event=>setFilter(event.target.value)}>
              <TextField.Slot><Search size={14} aria-hidden="true"/></TextField.Slot>
            </TextField.Root>
            {filtered.length>0?<Box className="tiller-mcp-tools">{filtered.map(tool=><Flex asChild key={tool} gap="2" align="center" px="3" py="2">
              <label><Checkbox checked={granted.includes(tool)} disabled={busy||(!granted.includes(tool)&&!probe?.tools.includes(tool))} onCheckedChange={checked=>void perform(()=>setTool(tool,checked===true))}/><Text size="2" style={{overflowWrap:'anywhere'}}>{tool}</Text></label>
            </Flex>)}</Box>:<Text size="2" color="gray">No matching tools.</Text>}
          </>}
        </>}
        </Flex></section></Card>
      </>:<Flex direction="column" gap="2">
        <Heading size="4">{!catalog?'Loading servers…':servers.length?'Choose a server':'Connect an MCP server'}</Heading>
        <Text size="2" color="gray">{catalog&&(servers.length?'Select a server to check its connection and manage tools for this project.':'Add an existing server to make its tools available to GPT and Claude.')}</Text>
      </Flex>}
      {project&&<ProjectCluster key={project.id} project={project.id}/>}
    </Flex></ScrollArea>
    </div>
    {showHistory&&project&&<ConnectorHistory project={project} onClose={()=>setShowHistory(false)}/>}
  </Flex>;
}

type DecisionRecord = {
  nonce:string;tool:string;owner:string;kind:'chat'|'run';allow:boolean;
  timestamp_ms:number;outcome:'reported_success'|'reported_error'|null;
};

export function ConnectorHistory({project,chat,onClose}:{project:Project;chat?:string;onClose:()=>void}) {
  const [pages,setPages]=useState<string[]>([]);
  const [revision,setRevision]=useState(0);
  const [result,setResult]=useState<{key:string;history:DecisionRecord[];older:string|null}>();
  const [problem,setProblem]=useState<{key:string;message:string}>();
  const query=new URLSearchParams({project:project.id});
  const before=pages.at(-1);
  if(before)query.set('before',before);
  if(chat)query.set('chat',chat);
  const url='connectors/history?'+query;
  const key=url+'#'+revision;
  const current=result?.key===key?result:undefined;
  const older=current?.older;

  useEffect(()=>{
    let active=true;
    void request<{history:DecisionRecord[];older:string|null}>(url)
      .then(data=>{if(active){setResult({key,...data});setProblem(undefined);}})
      .catch(error=>{if(active)setProblem({key,message:(error as Error).message});});
    return ()=>{active=false;};
  },[key,url]);

  return <Dialog title="Approval history" subtitle={chat?'This chat and its runs':project.name} onClose={onClose} maxWidth="590px">
    <Flex direction="column" gap="2">
      {problem?.key===key?<Callout.Root color="red" size="1" role="alert"><Callout.Text>{problem.message}</Callout.Text></Callout.Root>
      :!current?<Text size="2" role="status" color="gray">Loading decisions…</Text>
      :current.history.length===0?<Text size="2" color="gray">No connector decisions recorded.</Text>
      :<Box aria-label="Recorded connector decisions" tabIndex={0} style={{maxHeight:'48vh',overflow:'auto'}}>
        <Flex direction="column" gap="1">
          {current.history.map(entry=><Card key={entry.nonce} size="1">
            <Flex align="start" justify="between" gap="2">
              <Flex direction="column" minWidth="0">
                <Text size="2" weight="medium" style={{overflowWrap:'anywhere'}}>{entry.tool}</Text>
                <Text size="1" color="gray">{entry.kind==='run'?'Build run':'Chat'} · {new Date(entry.timestamp_ms).toLocaleString()}</Text>
                {entry.allow&&<Text size="1" color="gray">
                  {entry.outcome==='reported_success'?'Pi reported tool success':entry.outcome==='reported_error'?'Pi reported a tool error':'No tool result recorded'}
                </Text>}
              </Flex>
              <Badge color={entry.allow?'green':'gray'}>{entry.allow?(entry.outcome?'Allowed once':'Approval recorded'):'Denied'}</Badge>
            </Flex>
          </Card>)}
        </Flex>
      </Box>}
      <Flex align="center" justify="between" gap="2">
        <Button size="1" color="gray" variant="ghost" onClick={()=>{setPages([]);setRevision(value=>value+1);}}>Refresh history</Button>
        <Flex gap="2">
          <Button size="1" color="gray" variant="soft" disabled={!pages.length} onClick={()=>setPages(previous=>previous.slice(0,-1))}>Newer</Button>
          <Button size="1" color="gray" variant="soft" disabled={!older} onClick={()=>{if(older)setPages(previous=>[...previous,older]);}}>Older</Button>
        </Flex>
      </Flex>
    </Flex>
  </Dialog>;
}

type Approval = {
  id:string; owner:string; kind:'chat'|'run';
  request:{nonce:string;tool:string;input:unknown;connector?:{server:string;action:string}};
};

// Display direction controls explicitly while keeping the JSON equivalent to the submitted input.
function visibleDirectionControls(value:string):string {
  return value.replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, character=>
    '\\u'+character.charCodeAt(0).toString(16).padStart(4,'0'));
}

export function ConnectorApprovals({chat,busy,runs,nativeApp,announcementNonces,composer}:{
  chat:string;busy:boolean;runs:string[];nativeApp:boolean;announcementNonces:RefObject<Set<string>>;
  composer:RefObject<HTMLTextAreaElement|null>;
}) {
  const [approvals,setApprovals]=useState<Approval[]>([]);
  const [working,setWorking]=useState('');
  const [error,setError]=useState('');
  const [nativeSpeech,setNativeSpeech]=useState(true);
  const decisionRevision=useRef(0);
  const mounted=useRef(false);
  const scope=runs.join(',');
  useEffect(()=>{
    mounted.current=true;
    return ()=>{mounted.current=false;};
  },[]);
  useEffect(()=>{
    if(!busy&&!scope)return;
    let active=true;
    let fetching=false;
    const refresh=async()=>{
      if(fetching)return;
      fetching=true;
      const revision=decisionRevision.current;
      try {
        const result=await request<{approvals:Approval[]}>('connectors/approvals');
        if(active&&revision===decisionRevision.current)setApprovals(result.approvals);
      } catch(failure) {
        if(active&&revision===decisionRevision.current)setError((failure as Error).message);
      } finally {fetching=false;}
    };
    void refresh();
    const timer=setInterval(()=>void refresh(),650);
    return ()=>{active=false;clearInterval(timer);};
  },[chat,busy,scope]);

  async function decide(entry:Approval,allow:boolean,button:HTMLElement){
    const card=button.closest('article');
    const hadCardFocus=card?.contains(document.activeElement);
    const focusTarget=composer.current;
    setWorking(entry.request.nonce);setError('');
    try {
      await request('connectors/approvals/'+encodeURIComponent(entry.id),{nonce:entry.request.nonce,allow});
      decisionRevision.current++;
      setApprovals(previous=>previous.filter(item=>item.request.nonce!==entry.request.nonce));
      if(hadCardFocus&&mounted.current&&focusTarget?.isConnected&&composer.current===focusTarget&&document.hasFocus()
        &&(card?.contains(document.activeElement)||document.activeElement===document.body)){
        focusTarget.focus({preventScroll:true});
      }
    } catch(failure){setError((failure as Error).message);}
    finally {setWorking('');}
  }
  const visible=useMemo(()=>approvals.filter(item=>item.kind==='chat'?busy&&item.owner===chat:runs.includes(item.owner)),
    [approvals,busy,chat,runs]);
  const announceNatively=nativeApp&&nativeSpeech;
  useEffect(()=>{
    if(!announceNatively||!visible.length)return;
    const announce=()=>{
      if(!document.hasFocus())return;
      const nonces=announcementNonces.current;
      const fresh=visible.map(item=>item.request.nonce).filter(nonce=>!nonces.has(nonce));
      if(!fresh.length)return;
      // Reserve before sending so switching views while the request is in flight cannot repeat it.
      for(const nonce of fresh)nonces.add(nonce);
      const retry=()=>{for(const nonce of fresh)nonces.delete(nonce);};
      void fetch('/api/desktop/announce-connector-approval',{
        method:'POST',headers:{'x-tiller-desktop':'announce-connector-approval'},
        body:JSON.stringify(fresh.length>1?{multiple:true}:{}),
      }).then(response=>{
        if(response.status!==204)retry();
        if(response.status===501)setNativeSpeech(false);
      }).catch(retry);
    };
    announce();
    window.addEventListener('focus',announce);
    return ()=>window.removeEventListener('focus',announce);
  },[announcementNonces,announceNatively,visible]);
  return <>
    <VisuallyHidden role="status" aria-live={announceNatively?'off':'polite'} aria-atomic="false" aria-relevant="additions" data-connector-approval-status>
      {visible.map(entry=><span key={entry.request.nonce}>A connector action is waiting for approval. </span>)}
    </VisuallyHidden>
    {(visible.length>0||error)&&<Flex asChild direction="column" gap="2" px="3" py="2" className="tiller-mcp-approvals">
      <section aria-label="Connector approvals">
        {error&&<Callout.Root color="red" size="1" role="alert"><Callout.Text>{error}</Callout.Text></Callout.Root>}
        {visible.map(entry=>{
          const {connector,tool,input,nonce}=entry.request;
          const title=connector?`${connector.server} / ${connector.action}`:tool;
          const titleId=`mcp-approval-${nonce}`;
          return <Card asChild key={nonce} size="2" className="tiller-mcp-approval">
            <article aria-labelledby={titleId} aria-busy={working===nonce}>
              <Flex direction="column" gap="2">
                <Flex align="center" gap="2" className="tiller-mcp-approval-context">
                  <Shield size={15} aria-hidden="true"/>
                  <Text size="1" weight="medium">{entry.kind==='run'?'Build run':'Chat'} · Connector approval</Text>
                </Flex>
                <Heading as="h3" size="3" id={titleId}>{visibleDirectionControls(title)}</Heading>
                <Box>
                  <Text as="div" size="1" color="gray" mb="1">Exact inputs</Text>
                  <pre role="region" aria-label="Connector action inputs" tabIndex={0} className="tiller-mcp-approval-inputs">
                    {visibleDirectionControls(JSON.stringify(input,null,2)??'null')}
                  </pre>
                </Box>
                <Flex gap="2" wrap="wrap" justify="end">
                  <Button size="2" disabled={!!working} variant="outline" color="gray" onClick={event=>void decide(entry,false,event.currentTarget)}>Deny</Button>
                  <Button size="2" disabled={!!working} onClick={event=>void decide(entry,true,event.currentTarget)}>Allow once</Button>
                </Flex>
              </Flex>
            </article>
          </Card>;
        })}
      </section>
    </Flex>}
  </>;
}
