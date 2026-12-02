'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Badge, Box, Button, Callout, Card, Flex, Heading, Link, ScrollArea, Tabs, Text, TextField } from '@radix-ui/themes';
import { ArrowLeft, ExternalLink, LogIn, RefreshCw, Search } from 'lucide-react';
import { Choice, Dialog, referenceLabel, request, type IntegrationReference, type Project } from './workspace';

type Tool = 'github' | 'slack' | 'jira' | 'gmail' | 'calendar' | 'linear';
type Entry = { id:string; title:string; detail:string; url?:string };
type Status = { available:boolean; connected:boolean; pending:boolean; restoring?:boolean; url?:string|null; error?:string|null; storage_warning?:string; forget_pending?:boolean };
type AccountStatus = Record<Tool,Status>;
type Destination = { label: string; full?: boolean; attach: (reference:IntegrationReference)=>void };
type AttachmentTargets = { chat?:Destination; run?:Destination };

export function IntegrationRecordPreview({reference,onClose,targets}:{reference:IntegrationReference;onClose:()=>void;targets?:AttachmentTargets}) {
  return <Dialog title={targets?'Review integration record':'Integration record'} subtitle={referenceLabel(reference)} onClose={onClose} maxWidth="660px">
    <Flex direction="column" gap="3">
      {targets&&<Text size="2" color="gray">Only the text shown here is attached. It is sent when you send the message or start the run.</Text>}
      <Box asChild overflow="auto" p="3" style={{background:'var(--gray-a3)',maxHeight:'48vh',margin:0,whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>
        <pre aria-label="Integration text sent to model" role="region" tabIndex={0}>{reference.preview}</pre>
      </Box>
      {targets&&<Flex gap="2" justify="end" wrap="wrap">
        {targets.chat&&<Flex direction="column" gap="1" align="start" minWidth="0" maxWidth="220px">
          <Text size="1" color="gray" truncate title={targets.chat.label}>{targets.chat.label}</Text>
          <Button type="button" size="2" variant="soft" disabled={targets.chat.full}
            onClick={()=>{targets.chat?.attach(reference);onClose();}}>Attach to chat</Button>
        </Flex>}
        {targets.run&&<Flex direction="column" gap="1" align="start" minWidth="0" maxWidth="220px">
          <Text size="1" color="gray" truncate title={targets.run.label}>{targets.run.label}</Text>
          <Button type="button" size="2" variant="soft" disabled={targets.run.full}
            onClick={()=>{targets.run?.attach(reference);onClose();}}>Attach to project run</Button>
        </Flex>}
      </Flex>}
      {targets&&(targets.chat||targets.run)&&(!targets.chat||targets.chat.full)&&(!targets.run||targets.run.full)&&
        <Text size="2" color="gray">Remove an attachment before adding this record.</Text>}
      {targets&&!targets.chat&&!targets.run&&<Text size="2" color="gray">Open a chat or project to attach this record.</Text>}
    </Flex>
  </Dialog>;
}

const tools = {
  github: { name:'GitHub', view:'Open pull requests and issues you’re involved in' },
  slack: { name:'Slack', view:'Channels and recent messages' },
  jira: { name:'Jira', view:'Open issues assigned to you' },
  gmail: { name:'Gmail', view:'Recent inbox messages' },
  calendar: { name:'Calendar', view:'Upcoming events on your Google Calendar' },
  linear: { name:'Linear', view:'Open issues assigned to you' },
} as const;

function ToolPanel({tool,project,targets}:{tool:Tool;project?:Project;targets:AttachmentTargets}) {
  const service=tools[tool];
  const [status,setStatus]=useState<Status>();
  const [entries,setEntries]=useState<Entry[]>([]);
  const [repository,setRepository]=useState<string>();
  const [githubView,setGitHubView]=useState<'project'|'account'>('project');
  const [channel,setChannel]=useState<Entry>();
  const [revision,setRevision]=useState(0);
  const [filter,setFilter]=useState('');
  const [busy,setBusy]=useState(false);
  const [loading,setLoading]=useState(false);
  const [listError,setListError]=useState('');
  const [review,setReview]=useState<IntegrationReference>();
  const [reviewing,setReviewing]=useState(false);
  const reviewRequest=useRef<AbortController>(null);
  const [error,setError]=useState('');
  const authChange=useRef({pending:false});
  const inFlightList=useRef<AbortController>(null);

  const statusRequest=useCallback(async()=>{
    const data=await request<AccountStatus>('integrations');
    return data[tool];
  },[tool]);

  useEffect(()=>{
    let active=true;
    let checking=false;
    async function refreshStatus() {
      const change=authChange.current;
      if(checking||change.pending)return;
      checking=true;
      try {
        const next=await statusRequest();
        if(active&&change===authChange.current)setStatus(next);
      } catch(failure){
        if(active&&change===authChange.current)setError((failure as Error).message);
      }
      finally{checking=false;}
    }
    void refreshStatus();
    const timer=setInterval(()=>void refreshStatus(),1000);
    return ()=>{active=false;clearInterval(timer);};
  },[statusRequest]);

  const connected=status?.connected===true;
  const githubProjectView=tool==='github'&&githubView==='project';
  const projectId=githubProjectView?project?.id:undefined;
  const needsProject=githubProjectView&&!projectId;
  useEffect(()=>()=>{inFlightList.current?.abort();reviewRequest.current?.abort();},[]);
  useEffect(()=>{
    if(!connected||status?.pending||needsProject)return;
    const controller=new AbortController();
    inFlightList.current=controller;
    setLoading(true);setListError('');
    request<{entries:Entry[];repository?:string}>('integrations/'+tool,{action:'list',project_id:projectId},undefined,controller.signal)
      .then(data=>{
        if(controller.signal.aborted)return;
        setRepository(data.repository);setEntries(data.entries);
      })
      .catch(failure=>{if(!controller.signal.aborted)setListError((failure as Error).message);})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return ()=>controller.abort();
  },[connected,status?.pending,tool,projectId,needsProject,revision]);

  async function signIn(){
    authChange.current={pending:true};
    setBusy(true);setError('');
    try {
      const {status:next}=await request<{status:Status}>('integrations/'+tool,{action:'start'});
      setStatus(next);
      if(next.url && location.protocol==='tiller:'){
        await request('desktop/open-sign-in',{url:next.url},{'x-tiller-desktop':'open-sign-in'});
      } else if(next.url){
        window.open(next.url,'_blank','noopener,noreferrer');
      }
    } catch(failure){setError((failure as Error).message);}
    finally{authChange.current={pending:false};setBusy(false);}
  }

  async function endSignIn(action:'disconnect'|'cancel'){
    if(action==='disconnect'){inFlightList.current?.abort();setLoading(false);clearReview();}
    authChange.current={pending:true};
    setBusy(true);setError('');
    try {
      const {status:next}=await request<{status:Status}>('integrations/'+tool,{action});
      setStatus(next);
      if(action==='disconnect'){setEntries([]);setRepository(undefined);setChannel(undefined);setFilter('');setListError('');setLoading(false);}
    } catch(failure){setError((failure as Error).message);}
    finally{authChange.current={pending:false};setBusy(false);}
  }

  async function load(nextChannel?:Entry){
    inFlightList.current?.abort();
    if(tool==='github'){
      if(projectId){setEntries([]);setRepository(undefined);}
      setFilter('');setRevision(previous=>previous+1);
      return;
    }
    const controller=new AbortController();
    inFlightList.current=controller;
    setLoading(true);setListError('');
    try {
      const result=await request<{entries:Entry[]}>('integrations/'+tool,{action:'list',channel:nextChannel?.id},undefined,controller.signal);
      if(!controller.signal.aborted){setEntries(result.entries);setChannel(nextChannel);setFilter('');}
    } catch(failure){if(!controller.signal.aborted)setListError((failure as Error).message);}
    finally{if(!controller.signal.aborted)setLoading(false);}
  }

  async function reviewEntry(entry:Entry){
    const controller=new AbortController();
    reviewRequest.current?.abort();reviewRequest.current=controller;
    setReviewing(true);setError('');
    try{
      const reference=await request<IntegrationReference>('integrations/'+tool,{action:'reference',id:entry.id,title:entry.title,detail:entry.detail},undefined,controller.signal);
      if(!controller.signal.aborted)setReview(reference);
    }catch(failure){if(!controller.signal.aborted)setError((failure as Error).message);}
    finally{if(!controller.signal.aborted)setReviewing(false);}
  }

  function clearReview(){
    reviewRequest.current?.abort();setReviewing(false);setReview(undefined);
  }

  const visible=entries.filter((entry)=>`${entry.title} ${entry.detail} ${entry.id}`.toLowerCase().includes(filter.toLowerCase()));
  const problem=error||status?.error||listError;
  const occupied=busy||loading;
  return <Flex direction="column" gap="3" p="3">
    <Flex align="center" wrap="wrap" justify="between" gap="2">
      <Box minWidth="0"><Heading size="3">{channel?.title||service.name}</Heading><Text color="gray" size="2">{githubProjectView?'Open issues and pull requests in the project’s GitHub repository':channel?'Recent messages':service.view}</Text></Box>
      <Flex align="center" gap="2">
        {status&&<Badge color={connected?'green':'gray'} role="status">
          {connected?'Connected':status.restoring?'Checking saved sign-in…':status.pending?'Signing in…':status.available?'Disconnected':'Unavailable'}
        </Badge>}
        {connected&&<Button variant="ghost" color="gray" size="1" disabled={busy} onClick={()=>void endSignIn('disconnect')}>{tool==='github'?'Disconnect from Tiller':'Disconnect'}</Button>}
      </Flex>
    </Flex>
    {tool==='github'&&<Flex align="center" gap="2" wrap="wrap">
      <Choice size="2" label="GitHub view" value={githubView} items={[[ 'project','Project repository' ],['account','My work']]}
        onChange={view=>{
          inFlightList.current?.abort();
          clearReview();
          setGitHubView(view);setRepository(undefined);setEntries([]);setFilter('');setListError('');setLoading(false);
        }}/>
      {projectId&&<Text size="2" color="gray" aria-label="GitHub project repository" style={{overflowWrap:'anywhere'}}>{repository||project?.name}</Text>}
    </Flex>}
    {needsProject&&<Text size="2" color="gray">Open a project to see its GitHub repository.</Text>}
    {problem&&<Callout.Root color="red" size="1" role="alert"><Callout.Text>{problem}</Callout.Text></Callout.Root>}
    {status?.storage_warning&&<Callout.Root color="amber" size="1" role="status">
      <Callout.Text>{status.storage_warning}</Callout.Text>
    </Callout.Root>}
    {status?.pending&&!status.restoring&&<Button size="1" variant="ghost" color="gray" style={{alignSelf:'start'}} disabled={busy} onClick={()=>void endSignIn('cancel')}>Cancel sign-in</Button>}
    {status?.forget_pending&&<Button size="1" variant="soft" color="gray" style={{alignSelf:'start'}} disabled={busy}
      onClick={()=>void endSignIn('disconnect')}>Forget saved sign-in</Button>}
    {connected&&!needsProject?<Flex direction="column" gap="2">
      <Flex gap="2" align="center" wrap="wrap">
        {channel&&<Button size="1" variant="soft" disabled={occupied} onClick={()=>void load()}><ArrowLeft size={13}/> Channels</Button>}
        <TextField.Root size="1" style={{flex:1}} aria-label="Filter integration items" placeholder="Filter items…" value={filter} onChange={(event)=>setFilter(event.target.value)}><TextField.Slot><Search size={13}/></TextField.Slot></TextField.Root>
        <Button size="1" variant="soft" disabled={occupied} onClick={()=>void load(channel)}><RefreshCw size={13}/> Refresh</Button>
        {(error||status?.error||status?.storage_warning||(listError&&!projectId))&&!status?.pending&&<Button size="1" variant="ghost" disabled={occupied} onClick={()=>void signIn()}>Sign in again</Button>}
      </Flex>
      {!occupied&&!problem&&visible.length===0&&<Text color="gray" size="2">{filter?'No matching items.':projectId?'No open issues or pull requests.':'No items to show.'}</Text>}
      {visible.map(entry=><Card key={entry.id} size="1">
        <Flex direction="column" gap="1">
          <Flex align="center" justify="between" gap="2">
            {tool==='slack'&&!channel?<Button size="1" variant="ghost" disabled={occupied} onClick={()=>void load(entry)}>{entry.title}</Button>:<Text weight="bold" size="2" style={{overflowWrap:'anywhere'}}>{entry.title}</Text>}
            <Flex align="center" gap="2" flexShrink="0">
              <Button size="1" variant="soft" color="gray" disabled={reviewing} aria-label={'Review attachment '+entry.id}
                onClick={()=>void reviewEntry(entry)}>Review</Button>
              {entry.url&&<Link href={entry.url} target="_blank" rel="noreferrer" size="1" aria-label={'Open in '+service.name}><ExternalLink size={14}/></Link>}
            </Flex>
          </Flex>
          {(tool==='jira'||tool==='linear'||tool==='github')&&<Text size="1" color="gray">{entry.id}</Text>}
          {entry.detail&&<Text size="2" color="gray" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{entry.detail}</Text>}
        </Flex>
      </Card>)}
    </Flex>:status&&!connected&&<Flex direction="column" align="start" gap="2" maxWidth="440px">
      {status.available?<Text size="2" color="gray">
        {tool==='github'?'Use your existing GitHub sign-in or authorize in your browser.':'Sign in on the provider’s website and approve read-only access.'}
      </Text>:<Text size="2" color="gray">Browser sign-in for {service.name} hasn’t been set up in this build.</Text>}
      {tool==='github'&&status.pending&&!status.restoring&&<Text size="2" color="gray">If GitHub asks for a one-time code, it’s on your clipboard.</Text>}
      <Flex gap="2" align="center">
        <Button size="1" disabled={!status.available||busy||(tool==='github'&&status.pending)} onClick={()=>void signIn()}><LogIn size={13}/>{status.pending&&tool!=='github'?'Reopen sign-in':`Sign in with ${service.name}`}</Button>
      </Flex>
    </Flex>}
    {occupied&&<Text size="2" color="gray" role="status">Loading {service.name}…</Text>}
    {reviewing&&<Text size="2" color="gray" role="status">Preparing the attachment preview…</Text>}
    {review&&<IntegrationRecordPreview reference={review} targets={targets} onClose={()=>setReview(undefined)}/>}
  </Flex>;
}

export function IntegrationsHub({onClose,project,targets}:{onClose:()=>void;project?:Project;targets:AttachmentTargets}) {
  const [tool,setTool]=useState<Tool>('github');
  const githubProject=tool==='github'&&!project?.archived?project:undefined;
  return <Flex direction="column" flexGrow="1" minHeight="0" aria-label="Integrations">
    <Flex align="center" justify="between" gap="2" px="3" py="2" style={{borderBottom:'1px solid var(--gray-a5)'}}>
      <Heading size="3">Integrations</Heading>
      <Button size="1" variant="soft" color="gray" onClick={onClose}><ArrowLeft size={13}/> Back to workspace</Button>
    </Flex>
    <Tabs.Root value={tool} onValueChange={(key)=>setTool(key as Tool)} style={{display:'flex',flexDirection:'column',flex:1,minHeight:0}}>
      <Tabs.List aria-label="Integrated tools" size="1" mx="3" style={{overflowX:'auto',whiteSpace:'nowrap'}}>
        {(Object.keys(tools) as Tool[]).map(key=><Tabs.Trigger key={key} value={key} aria-label={tools[key].name} data-tiller-tab="">{tools[key].name}</Tabs.Trigger>)}
      </Tabs.List>
      <Tabs.Content value={tool} key={tool} style={{flex:1,minHeight:0}}>
        <ScrollArea scrollbars="vertical" style={{height:'100%'}}>
          <ToolPanel key={githubProject?JSON.stringify([githubProject.id,githubProject.root]):tool} tool={tool} project={githubProject} targets={targets}/>
        </ScrollArea>
      </Tabs.Content>
    </Tabs.Root>
  </Flex>;
}
