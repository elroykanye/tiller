'use client';

import { useEffect,useState } from 'react';
import { Badge, Box, Button, Callout, Checkbox, Flex, Heading, ScrollArea, Tabs, Text, TextArea, TextField } from '@radix-ui/themes';
import { ArrowDownLeft, ArrowUpRight, Link2, Search, Send } from 'lucide-react';
import { Choice, Dialog, WorkspaceSection, RunStatus, deliveryChoices, type DeliveryMode, type Mode, request, running, type Chat, type Run, type SessionExchange, type View, type Workspace } from './workspace';
import { ProjectOutbox } from './project-outbox';
import { ProjectArtifacts } from './project-artifacts';
import { NewSubagent } from './new-subagent';
import { Continuity } from './continuity';
import { ExternalMailbox } from './external-mail';
import { FormattedMarkdown } from './markdown';

const states={
  held:{label:'Needs your approval',color:'amber'},
  queued:{label:'Queued for this chat',color:'amber'},
  pending:{label:'Waiting for reply',color:'amber'},
  replied:{label:'Replied',color:'green'},
  failed:{label:'Could not reply',color:'red'},
} as const;

export function SessionExchangeCard({exchange,onOpen,font,chatId}:{
  chatId?:string;exchange:SessionExchange;onOpen?:()=>void;font:number;
}) {
  const state=states[exchange.status];
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  async function decide(allow:boolean){setBusy(true);setError('');try{await request('chats/'+chatId+'/exchanges/'+exchange.id,{allow});}catch(e){setError((e as Error).message);}finally{setBusy(false)}}
  return <Flex direction="column" gap="2" p="3" className="tiller-exchange" aria-label="Session exchange">
    <Flex align="center" gap="2" wrap="wrap">
      {exchange.incoming?<ArrowDownLeft size={16}/>:<ArrowUpRight size={16}/>}
      <Text size="2" weight="medium">{exchange.incoming?'From':'To'} {exchange.peer_title}</Text>
      <Badge color="gray">{exchange.peer_model}</Badge><Badge color={state.color}>{state.label}</Badge>
    </Flex>
    <Text size="2" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{exchange.question}</Text>
    {exchange.status==='held'&&exchange.incoming&&chatId&&<Flex gap="2" align="center"><Text size="2">The sender has broader permissions.</Text><Button size="1" disabled={busy} onClick={()=>decide(true)}>Allow question</Button><Button size="1" variant="soft" disabled={busy} onClick={()=>decide(false)}>Decline</Button></Flex>}
    {error&&<Text role="alert" color="red">{error}</Text>}
    <IdleReceipt exchange={exchange}/>
    {exchange.reply&&<details open={exchange.status==='failed'}>
      <Text asChild size="2"><summary>{exchange.status==='failed'?'Details':'Read reply'}</summary></Text>
      <FormattedMarkdown text={exchange.reply} size={font}/>
    </details>}
    {onOpen&&<Flex><Button type="button" size="1" variant="ghost" color="gray" onClick={onOpen}>
      <Link2 size={13}/> Open {exchange.peer_title}
    </Button></Flex>}
  </Flex>;
}

export function SessionDirectory({workspace,source,run,onClose,onOpen,onOpenRun,onSent,initialView='sessions'}:{
  initialView?:string;
  workspace:Workspace;source?:Chat;run?:Run;onOpenRun:(run:Run)=>void;onClose:()=>void;onOpen:(chat:Chat)=>void;onSent:()=>void;
}) {
  const [search,setSearch]=useState('');
  const [target,setTarget]=useState<Chat>();
  const [assigning,setAssigning]=useState(false);
  const [goal,setGoal]=useState('');
  const [mode,setMode]=useState<Mode>('Build');
  const [delivery,setDelivery]=useState<DeliveryMode>('review');
  const [notifyWhenIdle,setNotifyWhenIdle]=useState(false);
  const [question,setQuestion]=useState(run?'Run goal: '+run.goal+'\n\n':'');
  const [busy,setBusy]=useState(false);
  const [problem,setProblem]=useState('');
  const [view,setView]=useState(initialView);
  const [inboxQuery,setInboxQuery]=useState('');
  const filter=search.trim().toLowerCase();
  const projects=new Map(workspace.projects.map(project=>[project.id,project.name]));
  const visible=workspace.chats.filter(chat=>!chat.archived&&chat.id!==source?.id).toReversed().filter(chat=>
    [chat.title,chat.model,chat.role||'Independent',chat.id,projects.get(chat.project_id||'')||'No project'].some(value=>value.toLowerCase().includes(filter)));
  const openRuns=new Map<string,Run[]>();
  for(const run of workspace.runs){
    if(!running(run)&&!['Delivering','Ready to apply','Blocked','Paused'].includes(run.status))continue;
    const runs=openRuns.get(run.chat_id)||[];
    runs.push(run);
    openRuns.set(run.chat_id,runs);
  }
  async function ask(){
    if(!source||!target||busy||!(assigning?goal:question).trim())return;
    setBusy(true);setProblem('');
    try {
      if(assigning)await request(`chats/${source.id}/assign`,{lane_id:target.id,goal:goal.trim(),mode,delivery});
      else await request(`chats/${source.id}/ask`,{chat_id:target.id,question:question.trim(),run_id:run?.id,notify_when_idle:notifyWhenIdle});
      onSent();
    }catch(error){setProblem((error as Error).message);}
    finally{setBusy(false);}
  }
  return <WorkspaceSection title="Session directory" subtitle={run?'Question for run · '+run.goal:"Find chats and follow questions across sessions."} onClose={onClose}>
    <Flex direction="column" gap="3">
      {problem&&<Callout.Root color="red" size="1" role="alert"><Callout.Text>{problem}</Callout.Text></Callout.Root>}
      {target?<form onSubmit={event=>{event.preventDefault();void ask();}}>
        <Flex direction="column" gap="3">
          <Heading size="3">{assigning?'Assign work to':'Ask'} {target.title}</Heading>
          {assigning?<>
            <TextArea aria-label="Lane task" placeholder="Describe the task for this lane…" value={goal} onChange={event=>setGoal(event.target.value)} rows={4} maxLength={8000} autoFocus/>
            <Flex gap="2" wrap="wrap"><Choice label="Lane run mode" value={mode} onChange={setMode} items={[[ 'Build','Build' ],[ 'Plan','Plan' ],[ 'Review','Review' ]]}/>
              {mode==='Build'&&<Choice label="Lane edit mode" value={delivery} onChange={setDelivery} items={deliveryChoices}/>}</Flex>
          </>:<>
          <Text size="2" color="gray">{target.busy?'This question will be delivered when the receiving chat is ready.':'The question and reply will appear in both sessions.'}</Text>
          <TextArea aria-label="Question for this session" value={question} onChange={event=>setQuestion(event.target.value)} rows={4} maxLength={4000} autoFocus/>
          <Text as="label" size="2"><Flex align="center" gap="2"><Checkbox checked={notifyWhenIdle} onCheckedChange={checked=>setNotifyWhenIdle(checked===true)}/>Notify me when this session becomes idle</Flex></Text></>}
          <Flex gap="2" justify="end">
            <Button type="button" size="2" variant="soft" color="gray" disabled={busy} onClick={()=>{setTarget(undefined);setProblem('');}}>Back</Button>
            <Button type="submit" size="2" disabled={busy||!(assigning?goal:question).trim()}><Send size={14}/> {assigning?'Assign task':'Send question'}</Button>
          </Flex>
        </Flex>
      </form>:<Tabs.Root value={view} onValueChange={setView}>
        <Tabs.List><Tabs.Trigger value="sessions" aria-label="Sessions">Sessions</Tabs.Trigger><Tabs.Trigger value="inbox" aria-label="Inbox">Inbox</Tabs.Trigger><Tabs.Trigger value="assignments">Assignments</Tabs.Trigger>{source?.role==='Manager'&&source.project_id&&<Tabs.Trigger value="agent">New agent</Tabs.Trigger>}{source?.project_id&&typeof window!=='undefined'&&window.location.protocol==='tiller:'&&<><Tabs.Trigger value="continuity">Memory &amp; handovers</Tabs.Trigger><Tabs.Trigger value="artifacts">Artifacts</Tabs.Trigger><Tabs.Trigger value="outbox">Outbox</Tabs.Trigger></>}</Tabs.List>
        {source?.project_id&&<Tabs.Content value="outbox"><ProjectOutbox key={source.id} chat={source.id}/></Tabs.Content>}
        {source?.project_id&&<Tabs.Content value="artifacts"><ProjectArtifacts key={source.id} chat={source.id}/></Tabs.Content>}
        {source?.project_id&&<Tabs.Content value="continuity"><Continuity key={source.id} chat={source.id}/></Tabs.Content>}
        {source?.role==='Manager'&&<Tabs.Content value="agent"><NewSubagent chat={source.id} onCreated={onSent}/></Tabs.Content>}
        <Tabs.Content value="sessions"><Flex direction="column" gap="2" pt="2">
        <TextField.Root aria-label="Find a session" placeholder="Search sessions" value={search} onChange={event=>setSearch(event.target.value)} autoFocus>
          <TextField.Slot><Search size={15}/></TextField.Slot>
        </TextField.Root>
        <Box><Flex direction="column" gap="2" p="1">
          {visible.map(chat=><Flex key={chat.id} align="center" justify="between" wrap="wrap" gap="2" className="tiller-session-record">
            <Flex direction="column" gap="1" minWidth="0">
              <Text size="2" weight="medium" truncate>{chat.title}</Text>
              <Text size="1" color="gray">{projects.get(chat.project_id||'')||'No project'} · {chat.model} · {chat.role||'Independent'} · {chat.id.slice(0,8)}</Text>
              {openRuns.get(chat.id)?.map(run=><Flex key={run.id} gap="1" align="center" minWidth="0"><RunStatus run={run}/><Text size="1" truncate title={run.goal}>{run.goal}</Text></Flex>)}
            </Flex>
            <Flex gap="2" align="center" wrap="wrap">
              {chat.busy?<Badge color="amber">Replying</Badge>:chat.retry_message!==undefined?<Badge color="red">Needs retry</Badge>:!openRuns.has(chat.id)?<Badge color="gray">Idle</Badge>:null}
              <Button type="button" size="1" color="gray" variant="ghost" onClick={()=>onOpen(chat)}>Open</Button>
              {source?.role==='Manager'&&chat.role==='Lane'&&source.project_id&&(source.project_id===chat.project_id||chat.agent_parent===source.id)&&!run&&
                <Button type="button" size="1" variant="soft" onClick={()=>{setAssigning(true);setTarget(chat);}}>Assign task</Button>}
              {source&&<Button type="button" size="1" variant="soft" disabled={source.busy||(!chat.busy&&chat.retry_message!==undefined)}
                aria-label={`Ask ${chat.title}`} onClick={()=>{setAssigning(false);setTarget(chat);}}>Ask</Button>}
            </Flex>
          </Flex>)}
          {!visible.length&&<Text size="2" color="gray">No matching sessions.</Text>}
        </Flex></Box>
        </Flex></Tabs.Content>
        <Tabs.Content value="assignments"><AssignmentBoard workspace={workspace} openChat={onOpen} openRun={onOpenRun}/></Tabs.Content>
        <Tabs.Content value="inbox"><TextField.Root aria-label="Search session inbox" placeholder="Sender, type, ticket or text" value={inboxQuery} onChange={event=>setInboxQuery(event.target.value)}><TextField.Slot><Search size={15}/></TextField.Slot></TextField.Root><Box>{view==='inbox'&&source?.project_id&&typeof window!=='undefined'&&window.location.protocol==='tiller:'&&<NativeInbox clearFilter={()=>setInboxQuery('')} filter={inboxQuery} key={source.id} active={source.id} project={source.project_id} chats={workspace.chats} open={onOpen}/>}<SessionInbox search={inboxQuery} workspace={workspace} onOpen={onOpen}/>
          {source?.role==='Manager'&&source.project_id&&typeof window!=='undefined'&&window.location.protocol==='tiller:'&&<ExternalMailbox filter={inboxQuery} key={source.id} chat={source.id}/>}</Box></Tabs.Content>
      </Tabs.Root>}
    </Flex>
  </WorkspaceSection>;
}

function AssignmentBoard({workspace,openChat,openRun}:{workspace:Workspace;openChat:(chat:Chat)=>void;openRun:(run:Run)=>void}){
  const [filter,setFilter]=useState('open');
  const chats=new Map(workspace.chats.map(chat=>[chat.id,chat]));
  const assigned=workspace.runs.filter(run=>run.assigned_by&&(filter==='all'||!['Completed','Cancelled','Imported'].includes(run.status))).toReversed();
  return <Flex direction="column" pt="2" gap="2">
    <Choice label="Assignment filter" value={filter} onChange={setFilter} items={[[ 'open','Open assignments' ],[ 'all','All assignments' ]]}/>
    <Box><Flex direction="column" gap="2" p="1">
      {!assigned.length&&<Text size="2" color="gray">No matching assignments.</Text>}
      {assigned.map(run=>{
        const manager=chats.get(run.assigned_by!);
        const lane=chats.get(run.chat_id);
        return <Flex key={run.id} direction="column" gap="1" className="tiller-session-record">
          <Flex gap="2" justify="between" wrap="wrap"><Text size="2" weight="medium" style={{overflowWrap:'anywhere'}}>{run.goal}</Text><RunStatus run={run}/></Flex>
          <Flex align="center" gap="1" wrap="wrap">
            {manager&&<Button size="1" variant="ghost" onClick={()=>openChat(manager)}>{manager.title}</Button>}
            <Text size="1" color="gray">→</Text>
            {lane&&<Button size="1" variant="ghost" onClick={()=>openChat(lane)}>{lane.title}</Button>}
            <Button size="1" variant="soft" onClick={()=>openRun(run)}>Open run</Button>
          </Flex>
        </Flex>;
      })}
    </Flex></Box>
  </Flex>;
}

function NativeInbox({clearFilter,filter,project,active,chats,open}:{clearFilter:()=>void;filter:string;project:string;active:string;chats:Chat[];open:(chat:Chat)=>void}){
  type Letter={reply_to?:string;idle_at?:number;id:string;from:string;to:string;at:number;question:string;summary?:string;sender_mode?:string;status:string;reply?:string};
  const [mail,setMail]=useState<Letter[]>([]),[error,setError]=useState('');
  const [unreadOnly,setUnreadOnly]=useState(false);
  const [answer,setAnswer]=useState(''),[replyTo,setReplyTo]=useState(''),[sending,setSending]=useState(false);
  const seenKey='tiller.inbox.seen.'+project;
  const [seen,setSeen]=useState<Record<string,string>>(()=>{
    try{return JSON.parse(localStorage.getItem(seenKey)||'{}')||{}}catch{return {}}
  });
  const stamp=(m:Letter)=>[m.status,m.idle_at||0,m.reply?'answered':''].join('|');
  function mark(m:Letter){
    const value=stamp(m);
    if(seen[m.id]===value)return;
    setSeen(previous=>{
      const next={...previous,[m.id]:value};
      try{localStorage.setItem(seenKey,JSON.stringify(next))}catch{}
      return next;
    });
  }
  async function reply(m:Letter){
    const peer=m.from===active?m.to:m.from;
    setSending(true);setError('');
    try{
      await request('chats/'+active+'/ask',{chat_id:peer,question:answer.trim(),reply_to:m.id,notify_when_idle:false});
      setReplyTo('');setAnswer('');mark(m);
    }catch(e){setError((e as Error).message)}finally{setSending(false)}
  }
  useEffect(()=>{
    const c=new AbortController();let timer:ReturnType<typeof setTimeout>;
    async function load(){
      try{const result=await request<{messages:Letter[]}>('v1/projects/'+project+'/mail',undefined,undefined,c.signal);if(!c.signal.aborted){setMail(result.messages);setError('')}}
      catch(e){if(!c.signal.aborted)setError((e as Error).message)}
      finally{if(!c.signal.aborted)timer=setTimeout(load,1200)}
    }
    void load();return()=>{c.abort();clearTimeout(timer)};
  },[project]);
  const link=(id:string)=>{const chat=chats.find(c=>c.id===id);return chat?<Button size="1" variant="ghost" onClick={()=>open(chat)}>{chat.title}</Button>:<Text size="1">{id}</Text>};
  const name=(id:string)=>chats.find(c=>c.id===id)?.title||id;
  const rows=mail.filter(m=>(!unreadOnly||seen[m.id]!==stamp(m))&&
    [name(m.from),name(m.to),m.status,m.question,m.reply].join(' ').toLowerCase().includes(filter.trim().toLowerCase()));
  return <Flex direction="column" gap="2">
    <Flex gap="2" align="center" wrap="wrap">
      <label><Checkbox checked={unreadOnly} onCheckedChange={v=>setUnreadOnly(v===true)}/> Unread</label>
    </Flex>
    {error&&<Text role="alert" color="red">{error}</Text>}
    {rows.map(m=><article key={m.id} id={m.id}>
      {m.reply_to&&<Button variant="ghost" size="1" onClick={()=>{clearFilter();setUnreadOnly(false);requestAnimationFrame(()=>document.getElementById(m.reply_to!)?.scrollIntoView({block:'center'}))}}>Show original message</Button>}
      <Flex gap="1" wrap="wrap" align="center">{link(m.from)} <span>→</span> {link(m.to)}<Badge>{m.status}</Badge>
        {seen[m.id]!==stamp(m)&&<Badge color="blue">Unread</Badge>}
        <Text size="1" color="gray" title={new Date(m.at).toISOString()}>{new Date(m.at).toLocaleString()}</Text>
      </Flex>
      <details onToggle={e=>{if(e.currentTarget.open)mark(m)}}>
        <summary>{m.summary||m.question.split('\n')[0]}</summary>
        <Text as="p" size="2" style={{whiteSpace:'pre-wrap'}}>{m.question}</Text>
        {m.sender_mode&&<Text size="1">Sender mode · {m.sender_mode}</Text>}
        {m.reply&&<><Text weight="bold" size="2">Reply</Text><Text as="p" size="2">{m.reply}</Text></>}
      </details>
      {m.idle_at&&<Text size="1" color="gray">Lane idle · {new Date(m.idle_at).toLocaleString()}</Text>}
      {(active===m.from||active===m.to)&&(replyTo===m.id?<Flex direction="column" gap="1">
        <TextArea aria-label="Reply to session" value={answer} onChange={e=>setAnswer(e.target.value)}/>
        <Flex gap="2"><Button size="1" disabled={sending||!answer.trim()} onClick={()=>void reply(m)}>Send reply</Button>
        <Button size="1" variant="ghost" disabled={sending} onClick={()=>setReplyTo('')}>Cancel</Button></Flex>
      </Flex>:<Button size="1" variant="ghost" onClick={()=>{mark(m);setReplyTo(m.id);setAnswer('')}}>Reply from {name(active)}</Button>)}
    </article>)}
  </Flex>;
}

function SessionInbox({search,workspace,onOpen}:{search:string;workspace:Workspace;onOpen:(chat:Chat)=>void}) {
  const [status,setStatus]=useState('all');
  const [limit,setLimit]=useState(50);
  const chats=new Map(workspace.chats.map(chat=>[chat.id,chat]));
  const exchanges=new Map<string,{sender:Chat|undefined;receiver:Chat|undefined;exchange:SessionExchange}>();
  for(const chat of workspace.chats){
    for(const message of chat.messages){
      const exchange=message.exchange;
      if(!exchange||(exchange.incoming&&exchanges.has(exchange.id)))continue;
      const peer=chats.get(message.related_chat||'');
      exchanges.set(exchange.id,{sender:exchange.incoming?peer:chat,receiver:exchange.incoming?chat:peer,exchange});
    }
  }
  const needle=search.trim().toLowerCase();
  const matching=[...exchanges.values()].filter(({sender,receiver,exchange})=>
    (status==='all'||exchange.status===status)&&(!needle||[sender?.title,receiver?.title,exchange.peer_title,exchange.question,exchange.reply]
      .some(value=>value?.toLowerCase().includes(needle))))
    .sort((left,right)=>(right.exchange.sent_at_ms??0)-(left.exchange.sent_at_ms??0));
  return <Flex direction="column" gap="2" pt="2">
    <Flex gap="2" wrap="wrap" align="center">

      <Choice label="Filter inbox by status" value={status} onChange={value=>{setStatus(value);setLimit(50);}}
        items={[["all","All statuses"],...Object.entries(states).map(([value,state]):[string,string]=>[value,state.label])]}/>
    </Flex>
    <Box><Flex direction="column" gap="2" p="1" aria-label="Session inbox">
      {!matching.length&&<Text size="2" color="gray">No matching session questions.</Text>}
      {matching.slice(0,limit).map(({sender,receiver,exchange})=>{
        const from=sender?.title||(exchange.incoming?exchange.peer_title:'Unavailable chat');
        const to=receiver?.title||(!exchange.incoming?exchange.peer_title:'Unavailable chat');
        const state=states[exchange.status];
        return <Flex key={exchange.id} className="tiller-session-record" direction="column" gap="1">
          <Flex align="center" justify="between" gap="2" wrap="wrap">
            <Text size="2" weight="medium" style={{overflowWrap:'anywhere'}}>{from} → {to}</Text>
            <Badge color={state.color}>{state.label}</Badge>
          </Flex>
          <ExchangeTime value={exchange.sent_at_ms}/>
          <IdleReceipt exchange={exchange}/>
          <details><Text asChild size="2"><summary style={{overflowWrap:'anywhere'}}>{exchange.question.split('\n',1)[0]}</summary></Text>
            <Text size="2" as="div" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{exchange.question}</Text>
            {exchange.reply&&<><ExchangeTime value={exchange.answered_at_ms}/><FormattedMarkdown text={exchange.reply} size={13}/></>}
          </details>
          <Flex gap="1" wrap="wrap">
            {sender&&<Button size="1" variant="ghost" color="gray" onClick={()=>onOpen(sender)}>Open sender</Button>}
            {receiver&&<Button size="1" variant="ghost" color="gray" onClick={()=>onOpen(receiver)}>Open recipient</Button>}
          </Flex>
        </Flex>;
      })}
      {matching.length>limit&&<Button type="button" size="1" variant="soft" onClick={()=>setLimit(value=>value+50)}>Show more</Button>}
    </Flex></Box>
  </Flex>;
}

function IdleReceipt({exchange}:{exchange:SessionExchange}){
  if(!exchange.notify_when_idle||exchange.incoming)return null;
  return <Flex gap="1" align="center"><Text size="1" color="gray">{exchange.idle_notice_at_ms?'Idle notice delivered':'Watching for idle'}</Text>
    <ExchangeTime value={exchange.idle_notice_at_ms}/></Flex>;
}

function ExchangeTime({value}:{value?:number}){
  if(!value)return null;
  const date=new Date(value);
  if(Number.isNaN(date.getTime()))return null;
  return <Text size="1" color="gray"><time dateTime={date.toISOString()} title={date.toUTCString()}>{date.toLocaleString()}</time></Text>;
}

export function SessionOverview({chat,runs,onClose,onOpenRun,onOpenChat,workspace}:{
  chat:Chat;runs:Run[];onClose:()=>void;onOpenRun:(run:Run,view:View)=>void;onOpenChat:(chat:Chat)=>void;workspace:Workspace;
}) {
  const exchanges=chat.messages.filter(message=>message.exchange).toReversed().slice(0,15);
  return <Dialog title="Session overview" subtitle={chat.title} maxWidth="720px" onClose={onClose}>
    <ScrollArea style={{maxHeight:'58vh'}}><Flex direction="column" gap="3" p="1">
      <Heading size="3">Runs and artifacts</Heading>
      {!runs.length&&<Text size="2" color="gray">No runs in this session.</Text>}
      {runs.slice(0,15).map(run=>{
        const count=Object.keys(run.delivery_files||{}).length||run.verified_files?.length||0;
        return <Flex key={run.id} className="tiller-session-record" gap="2" direction="column">
          <Flex align="center" justify="between" gap="2"><Text size="2" weight="medium">{run.goal}</Text><RunStatus run={run}/></Flex>
          <Flex gap="2" wrap="wrap">
            <Button size="1" variant="soft" onClick={()=>onOpenRun(run,'Run')}>Activity</Button>
            {run.mode==='Plan'&&run.status==='Completed'&&<Button size="1" variant="soft" onClick={()=>onOpenRun(run,'Plan')}>Plan</Button>}
            {count>0&&<Button size="1" variant="soft" onClick={()=>onOpenRun(run,'Changes')}>{count} changed {count===1?'file':'files'}</Button>}
            {!!run.checks&&<Button size="1" variant="soft" onClick={()=>onOpenRun(run,'Checks')}>Checks</Button>}
          </Flex>
        </Flex>;
      })}
      <Heading size="3">Session exchanges</Heading>
      {!exchanges.length&&<Text size="2" color="gray">No questions have been exchanged.</Text>}
      {exchanges.map(message=>{
        const peer=workspace.chats.find(entry=>entry.id===message.related_chat);
        return <SessionExchangeCard key={message.exchange!.id} chatId={chat.id} exchange={message.exchange!} font={13} onOpen={peer?()=>onOpenChat(peer):undefined}/>;
      })}
    </Flex></ScrollArea>
  </Dialog>;
}
