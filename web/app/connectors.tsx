'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { Badge, Box, Button, Callout, Card, Checkbox, Flex, Heading, ScrollArea, Text, TextArea, TextField } from '@radix-ui/themes';
import { ArrowLeft, Cable, LogIn, Plus, RefreshCw } from 'lucide-react';
import { Choice, request, type Project } from './workspace';

type Transport = {type:'http';url:string;oauth?:{clientId:string;callbackUrl?:string}} | {type:'stdio';command:string;args:string[];mounts?:string[]};
type Server = {name:string} & Transport;
type Catalog = {
  servers:Record<string,Server>;
  projects:Record<string,Record<string,string[]>>;
  sign_in:Record<string,{pending?:boolean;finished?:boolean;error?:string}>;
};
type Probe = {state:string;tools:string[];error?:string};
const endpoint=(name:string)=>'connectors/server/'+encodeURIComponent(name);

export function Connectors({project,onClose}:{project?:Project;onClose:()=>void}) {
  const [catalog,setCatalog]=useState<Catalog>();
  const [selected,setSelected]=useState('');
  const [adding,setAdding]=useState(false);
  const [type,setType]=useState<Transport['type']>('http');
  const [name,setName]=useState('');
  const [target,setTarget]=useState('');
  const [args,setArgs]=useState('');
  const [mounts,setMounts]=useState('');
  const [trusted,setTrusted]=useState(false);
  const [clientId,setClientId]=useState('');
  const [callbackUrl,setCallbackUrl]=useState('');
  const [probe,setProbe]=useState<Probe>();
  const [busy,setBusy]=useState(false);
  const [problem,setProblem]=useState('');
  const [remove,setRemove]=useState(false);
  const server=catalog?.servers[selected];
  const auth=catalog?.sign_in[selected];
  const granted=project?catalog?.projects[project.id]?.[selected]||[]:[];
  const available=Array.from(new Set([...(probe?.tools||[]),...granted])).sort();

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
    void request<Probe>(endpoint(selected),{action:'inspect'})
      .then(result=>{if(active)setProbe(result);})
      .catch(failure=>{if(active)setProblem((failure as Error).message);});
    return ()=>{active=false;};
  },[selected,auth?.finished]);

  function select(value:string){
    setSelected(value);setAdding(false);setProbe(undefined);setProblem('');setRemove(false);
  }
  async function perform(action:()=>Promise<void>){
    setBusy(true);setProblem('');
    try {await action();}
    catch(failure){setProblem((failure as Error).message);}
    finally {setBusy(false);}
  }
  function add(event:FormEvent){
    event.preventDefault();
    void perform(async()=>{
      const entry:Server=type==='http'
        ? {name:name.trim(),type,url:target.trim(),oauth:clientId.trim()?{clientId:clientId.trim(),callbackUrl:callbackUrl.trim()||undefined}:undefined}
        : {name:name.trim(),type,command:target.trim(),args:args.split('\n').filter(Boolean),mounts:mounts.split('\n').map(path=>path.trim()).filter(Boolean)};
      await request('connectors',{...entry,trusted});
      setCatalog(await request<Catalog>('connectors'));
      select(entry.name);
      setName('');setTarget('');setArgs('');setMounts('');setClientId('');setCallbackUrl('');setTrusted(false);
    });
  }
  async function setTool(tool:string,allow:boolean){
    if(!project)return;
    await request(endpoint(selected),{action:'tools',project:project.id,tools:allow?[...granted,tool]:granted.filter(item=>item!==tool)});
    setCatalog(await request<Catalog>('connectors'));
  }

  return <Flex direction="column" flexGrow="1" minHeight="0" aria-label="Connectors">
    <Flex align="center" justify="between" p="3" gap="2">
      <Heading size="3">Connectors</Heading>
      <Button size="1" variant="ghost" color="gray" onClick={onClose}><ArrowLeft size={15}/> Back to chat</Button>
    </Flex>
    <ScrollArea style={{flex:'1 1 0',minHeight:0}}><Flex direction="column" gap="3" px="3" pb="3">
      <Flex gap="2" wrap="wrap" align="center">
        {Object.values(catalog?.servers||{}).map(entry=><Button key={entry.name} size="2" variant={selected===entry.name&&!adding?'solid':'soft'} disabled={busy} onClick={()=>select(entry.name)}><Cable size={14}/>{entry.name}</Button>)}
        <Button size="2" variant={adding?'solid':'outline'} disabled={busy} onClick={()=>{setAdding(true);setProblem('');}}><Plus size={14}/> Add MCP server</Button>
      </Flex>
      {problem&&<Callout.Root color="red" size="1" role="alert"><Callout.Text>{problem}</Callout.Text></Callout.Root>}
      {adding?<Card><form onSubmit={add}><Flex direction="column" gap="3">
        <Text as="label" size="2">Server name<TextField.Root value={name} onChange={event=>setName(event.target.value)} required maxLength={48}/></Text>
        <Choice size="2" label="Transport" value={type} items={[[ 'http','Streamable HTTP' ],[ 'stdio','Local executable' ]]} onChange={value=>{setType(value as Transport['type']);setTarget('');setTrusted(false);}}/>
        <Text as="label" size="2">{type==='http'?'Server URL':'Executable'}<TextField.Root value={target} onChange={event=>setTarget(event.target.value)} required type={type==='http'?'url':'text'} placeholder={type==='http'?'https://example.com/mcp':'npx'}/></Text>
        {type==='http'&&<details>
          <summary>OAuth client settings</summary>
          <Flex direction="column" gap="2" mt="2">
            <Text as="label" size="2">Client ID<TextField.Root value={clientId} onChange={event=>setClientId(event.target.value)} maxLength={256}/></Text>
            <Text as="label" size="2">Registered callback URL<TextField.Root value={callbackUrl} onChange={event=>setCallbackUrl(event.target.value)} disabled={!clientId.trim()} type="url" placeholder="http://127.0.0.1:8080/callback"/></Text>
            <Text size="1" color="gray">Use these settings if the server requires a preregistered public OAuth client.</Text>
          </Flex>
        </details>}
        {type==='stdio'&&<>
          <Text as="label" size="2">Arguments, one per line<TextArea value={args} onChange={event=>setArgs(event.target.value)} rows={3}/></Text>
          <Text as="label" size="2">Read-only files or folders, one absolute path per line<TextArea value={mounts} onChange={event=>setMounts(event.target.value)} rows={3} placeholder="/home/me/connector/server.js"/></Text>
          <Flex asChild gap="2" align="center">
            <label><Checkbox checked={trusted} onCheckedChange={value=>setTrusted(value===true)}/><Text size="2">I trust this executable to use the paths I selected and access the network.</Text></label>
          </Flex>
        </>}
        <Flex gap="2"><Button size="2" disabled={busy||type==='stdio'&&!trusted}>Add server</Button><Button type="button" size="2" variant="ghost" color="gray" onClick={()=>setAdding(false)}>Cancel</Button></Flex>
      </Flex></form></Card>:server?<Card><Flex direction="column" gap="3">
        <Flex justify="between" gap="2" align="start">
          <Box minWidth="0"><Heading size="2">{server.name}</Heading><Text size="1" color="gray" style={{overflowWrap:'anywhere'}}>{server.type==='http'?server.url:server.command}</Text></Box>
          <Badge color={probe?.state==='connected'?'green':'gray'}>{probe?.state==='needs-auth'?'Needs sign-in':probe?.state||'Unchecked'}</Badge>
        </Flex>
        <Flex gap="2" wrap="wrap">
          <Button size="1" variant="soft" disabled={busy||auth?.pending} onClick={()=>void perform(async()=>setProbe(await request<Probe>(endpoint(selected),{action:'inspect'})))}><RefreshCw size={13}/> Check connection</Button>
          {server.type==='http'&&<>
            <Button size="1" variant="soft" disabled={busy||auth?.pending} onClick={()=>void perform(async()=>{setProbe(undefined);await request(endpoint(selected),{action:'login'});setCatalog(await request<Catalog>('connectors'));})}><LogIn size={13}/> Sign in with browser</Button>
            <Button size="1" variant="ghost" color="gray" disabled={busy||auth?.pending} onClick={()=>void perform(async()=>{await request(endpoint(selected),{action:'logout'});setProbe(undefined);setCatalog(await request<Catalog>('connectors'));})}>Sign out</Button>
          </>}
          <Button size="1" variant="ghost" color="gray" disabled={busy||auth?.pending} onClick={()=>setRemove(!remove)}>Remove server</Button>
        </Flex>
        {remove&&<Flex align="center" gap="2"><Text size="2">Remove this server and its project permissions?</Text><Button size="1" color="red" disabled={busy} onClick={()=>void perform(async()=>{await request(endpoint(selected),{action:'remove'});setCatalog(await request<Catalog>('connectors'));select('');})}>Remove</Button></Flex>}
        {probe?.error&&<Text size="2" color="red" role="alert">{probe.error}</Text>}
        {auth?.pending&&<Text size="2" color="gray" role="status">Waiting for browser sign-in…</Text>}
        {auth?.error&&<Text size="2" color="red" role="alert">{auth.error}</Text>}
        {auth?.finished&&!probe&&<Text size="2" color="gray">Authentication request finished. Check the connection for available tools.</Text>}
        <Heading size="2">{project?'Tools for '+project.name:'Project tools'}</Heading>
        {!project?<Text size="2" color="gray">Open a project to choose which tools its chats and build runs can use.</Text>:<>
          <Text size="1" color="gray">Every connector call asks for approval in chat.</Text>
          {!available.length&&<Text size="2" color="gray">Check the connection to find available tools.</Text>}
          {available.map(tool=><Flex asChild key={tool} gap="2" align="center">
            <label><Checkbox checked={granted.includes(tool)} disabled={busy||(!granted.includes(tool)&&!probe?.tools.includes(tool))} onCheckedChange={checked=>void perform(()=>setTool(tool,checked===true))}/><Text size="2" style={{overflowWrap:'anywhere'}}>{tool}</Text></label>
          </Flex>)}
        </>}
      </Flex></Card>:<Text size="2" color="gray">Add an existing MCP server to make its tools available to GPT and Claude.</Text>}
    </Flex></ScrollArea>
  </Flex>;
}

type Approval = {id:string; owner:string; kind:'chat'|'run'; request:{nonce:string;tool:string;input:unknown}};

export function ConnectorApprovals({chat,busy,runs}:{chat:string;busy:boolean;runs:string[]}) {
  const [approvals,setApprovals]=useState<Approval[]>([]);
  const [working,setWorking]=useState('');
  const [error,setError]=useState('');
  const scope=runs.join(',');
  useEffect(()=>{
    if(!busy&&!scope)return;
    let active=true;
    let fetching=false;
    const refresh=async()=>{
      if(fetching)return;
      fetching=true;
      try {
        const result=await request<{approvals:Approval[]}>('connectors/approvals');
        if(active)setApprovals(result.approvals);
      } catch(failure) {
        if(active)setError((failure as Error).message);
      } finally {fetching=false;}
    };
    void refresh();
    const timer=setInterval(()=>void refresh(),650);
    return ()=>{active=false;clearInterval(timer);};
  },[chat,busy,scope]);

  async function decide(entry:Approval,allow:boolean){
    setWorking(entry.id);setError('');
    try {
      await request('connectors/approvals/'+encodeURIComponent(entry.id),{nonce:entry.request.nonce,allow});
      setApprovals(previous=>previous.filter(item=>item.request.nonce!==entry.request.nonce));
    } catch(failure){setError((failure as Error).message);}
    finally {setWorking('');}
  }
  const visible=approvals.filter(item=>item.kind==='chat'?busy&&item.owner===chat:runs.includes(item.owner));
  if(!visible.length&&!error)return null;
  return <Box px="3" py="2" style={{maxHeight:'33%',overflow:'auto'}} aria-label="Connector approvals">
    {visible.map(entry=><Card key={entry.request.nonce} mb="2"><Flex direction="column" gap="2">
      <Heading size="2">Approve connector action</Heading>
      <Text size="1" style={{overflowWrap:'anywhere'}}>{entry.request.tool}</Text>
      <pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:110,overflow:'auto',margin:0}}>{JSON.stringify(entry.request.input,null,2)}</pre>
      <Flex gap="2"><Button size="1" disabled={!!working} onClick={()=>void decide(entry,true)}>Allow once</Button><Button size="1" disabled={!!working} color="gray" variant="soft" onClick={()=>void decide(entry,false)}>Deny</Button></Flex>
    </Flex></Card>)}
    {error&&<Text size="1" color="red" role="alert">{error}</Text>}
  </Box>;
}
