'use client';

import {useEffect,useState} from 'react';
import {Badge,Button,Card,Flex,Heading,Link,Text,TextField} from '@radix-ui/themes';
import {Choice,request,type Project,type Workspace,type Run} from './workspace';
import {TicketGate} from './ticket-gate';

type Entry={id:string;title:string;detail:string;url?:string};
type Feed={entries:Entry[];problem?:string};
function ticketKeys(text:string):string[]{return text.toUpperCase().match(/\b[A-Z][A-Z0-9_]*-[1-9][0-9]*\b/g)||[];}

function PullChecks({project,item}:{project:string;item:Entry}){
  const [result,setResult]=useState<{head:string;total:number;checks:{name:string;state:string}[];reviewers:string[];reviews:{id:number;reviewer:string;state:string;commit:string;submitted:string}[];reviews_truncated:boolean;draft:boolean;state:string}>(),[problem,setProblem]=useState(''),[busy,setBusy]=useState(false);
  const number=item.id.split('#').at(-1);
  if(!item.url?.includes('/pull/')||!number||!/^\d+$/.test(number))return null;
  async function load(){setBusy(true);setProblem('');try{setResult(await request('projects/'+project+'/pull-checks/'+number))}catch(e){setResult(undefined);setProblem((e as Error).message)}finally{setBusy(false)}}
  return <Flex direction="column" gap="1"><Button size="1" variant="ghost" disabled={busy} onClick={load}>{result?'Refresh':'Inspect'} PR checks and reviewers</Button>
    {result&&<><Text size="1">{result.head.slice(0,12)} · {result.draft?'Draft':result.state} · {result.reviewers.length?'Waiting for '+result.reviewers.join(', '):'No review requests outstanding'}</Text>
    <details open><summary>Submitted reviews · {result.reviews.length}</summary>{result.reviews.map(r=><Text as="div" size="1" key={r.id}>{r.reviewer} · {r.state.toLowerCase().replaceAll('_',' ')} · {r.commit===result.head?'current head':'earlier commit '+(r.commit||'unknown').slice(0,12)} · {new Date(r.submitted).toLocaleString()}</Text>)}{result.reviews_truncated&&<Text size="1">History limited to the first 1,000 reviews.</Text>}</details>
    <Text size="1">{result.total} checks{result.total>result.checks.length?' · showing first '+result.checks.length:''}</Text>{result.checks.map((c,i)=><Text size="1" key={i}>{c.name} · {c.state}</Text>)}</>}
    {problem&&<Text size="1" role="alert">{problem}</Text>}</Flex>;
}

function TicketAssignment({project,workspace,issues}:{project:Project;workspace:Workspace;issues:Entry[]}) {
  const [ticket,setTicket]=useState(''),[description,setDescription]=useState('');
  const [manager,setManager]=useState(''),[lane,setLane]=useState('');
  const [sending,setSending]=useState(false),[notice,setNotice]=useState('');
  const sessions=workspace.chats.filter(chat=>chat.project_id===project.id&&!chat.archived);
  const managers=sessions.filter(chat=>chat.role==='Manager'),lanes=sessions.filter(chat=>chat.role==='Lane');
  const sender=managers.find(chat=>chat.id===manager)||managers[0];
  const receiver=lanes.find(chat=>chat.id===lane)||lanes[0];
  const issue=issues.find(i=>i.id.toUpperCase()===ticket.trim().toUpperCase());
  const task=description.trim()||issue?.title;
  async function assign(){
    if(!sender||!receiver||!task)return;
    setSending(true);setNotice('');
    try{
      await request('chats/'+sender.id+'/assign',{lane_id:receiver.id,goal:ticket.trim()+' · '+task,mode:'Build',delivery:'review'});
      setNotice(ticket.trim()+' sent to '+receiver.title+'. Follow the assignment in the session inbox.');
      setDescription('');setTicket('');
    }catch(error){setNotice((error as Error).message)}finally{setSending(false)}
  }
  return <details><summary>Hand a ticket to a lane</summary><Flex direction="column" gap="2" py="2">
    <TextField.Root aria-label="Ticket key" placeholder="Ticket key" list="board-ticket-keys" value={ticket} onChange={e=>setTicket(e.target.value)}/>
    <datalist id="board-ticket-keys">{issues.map(i=><option key={i.id} value={i.id}>{i.title}</option>)}</datalist>
    <TextField.Root aria-label="Lane task" placeholder={issue?.title||'What should the lane deliver?'} value={description} onChange={e=>setDescription(e.target.value)}/>
    {sender&&receiver?<Flex gap="2" wrap="wrap"><Choice label="Assigning manager" value={sender.id} items={managers.map(c=>[c.id,c.title])} onChange={setManager}/>
      <Choice label="Receiving lane" value={receiver.id} items={lanes.map(c=>[c.id,c.title])} onChange={setLane}/></Flex>:<Text size="2">Set one project session to Manager and another to Lane in the session directory.</Text>}
    <Button size="1" disabled={sending||!sender||!receiver||!ticket.trim()||!task} onClick={assign}>Assign ticket</Button>
    {notice&&<Text size="2" role="status">{notice}</Text>}
  </Flex></details>;
}

export function ProjectBoard({project,workspace,onRun}:{project:Project;workspace:Workspace;onRun:(run:Run)=>void}) {
  const [feeds,setFeeds]=useState<{github:Feed;jira:Feed}>(),[revision,setRevision]=useState(0);
  useEffect(()=>{
    const c=new AbortController();
    async function load(tool:'github'|'jira'):Promise<Feed>{
      try{return await request<Feed>('integrations/'+tool,{action:'list',...(tool==='github'?{project_id:project.id}:{})},undefined,c.signal);}
      catch(e){return {entries:[],problem:(e as Error).message};}
    }
    setFeeds(undefined);
    Promise.all([load('github'),load('jira')]).then(([github,jira])=>{if(!c.signal.aborted)setFeeds({github,jira})});
    return ()=>c.abort();
  },[project.id,revision]);
  const versions=project.version_reservations?.filter(r=>!r.released_at_ms)||[];
  const items=feeds?.github.entries||[],issues=feeds?.jira.entries||[];
  const runs=workspace.runs.filter(r=>r.project_id===project.id);
  const keys=new Set([...runs.flatMap(r=>ticketKeys(r.goal)),...versions.flatMap(v=>ticketKeys(v.ticket)),...items.flatMap(p=>ticketKeys(p.title))]);
  const linked=issues.filter(i=>keys.has(i.id.toUpperCase()));
  const columns=new Map<string,Entry[]>();
  for(const issue of linked){const stage=issue.detail.split(' · ')[0];const lane=columns.get(stage)||[];lane.push(issue);columns.set(stage,lane);}
  return <Flex direction="column" gap="3" p="3">
    <Flex align="center" justify="between"><Heading size="3">{project.name} · Work board</Heading><Button size="1" variant="soft" disabled={!feeds} onClick={()=>setRevision(v=>v+1)}>Refresh</Button></Flex>
    <TicketAssignment key={project.id} project={project} workspace={workspace} issues={issues}/>
    <Text size="2">Ticket keys in repository items and version reservations link this project to your assigned Jira issues.</Text>
    {!feeds&&<Text role="status">Loading work board…</Text>}
    {[feeds?.github.problem,feeds?.jira.problem].map((error,i)=>error&&<Text key={i} role="status" size="2">{i===0?'GitHub':'Jira'} · {error}</Text>)}
    {Array.from(columns,([stage,rows])=><section key={stage}><Heading size="2">{stage} · {rows.length}</Heading>{rows.map(issue=><Card key={issue.id} my="2"><Flex direction="column" gap="1">
      <Link href={issue.url} target="_blank" rel="noreferrer">{issue.id} · {issue.title}</Link><Text size="1">{issue.detail}</Text>
      {items.filter(p=>ticketKeys(p.title).includes(issue.id)).map(p=><div key={p.id}><Link href={p.url} target="_blank" rel="noreferrer">{p.title}</Link><PullChecks project={project.id} item={p}/></div>)}
      {versions.filter(v=>ticketKeys(v.ticket).includes(issue.id)).map(v=><Badge key={v.id}>Reserved {v.version}</Badge>)}
      {runs.filter(run=>ticketKeys(run.goal).includes(issue.id)).map(run=><Flex direction="column" gap="1" key={run.id}>
        <Text size="2">{workspace.chats.find(c=>c.id===run.chat_id)?.title||run.chat_id} · {run.status} · {run.model}</Text>
        {run.model_review&&<Text size="1">Model review · {run.model_review}</Text>}
        <Button size="1" variant="soft" onClick={()=>onRun(run)}>{run.status==='Blocked'?'Inspect blocker':run.status==='Ready to apply'?'Review changes':run.status==='Paused'?'Open paused run':'Open run evidence'}</Button>
      </Flex>)}
      <details><summary>Verification and next transition</summary><TicketGate projectId={project.id} jiraIssue={issue.url} onTransition={()=>setRevision(n=>n+1)}/></details>
    </Flex></Card>)}</section>)}
    {feeds&&linked.length===0&&<Text size="2">No linked assigned tickets found.</Text>}
    <details open><summary>Repository items · {items.length}</summary>{items.map(p=><div key={p.id}><Text size="2"><Link href={p.url} target="_blank" rel="noreferrer">{p.title}</Link> · {p.detail}</Text><PullChecks project={project.id} item={p}/></div>)}</details>
    <details><summary>Active version reservations · {versions.length}</summary>{versions.map(v=><Text as="p" size="2" key={v.id}>{v.ticket} · {v.version}</Text>)}</details>
  </Flex>;
}
