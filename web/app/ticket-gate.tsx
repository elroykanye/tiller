'use client';

import {SessionOriginContext,type SessionOrigin} from './session-origin';
import { useContext,useState } from 'react';
import { Button, Flex, Link, Text, TextArea, TextField } from '@radix-ui/themes';
import { Choice, request } from './workspace';

export type ReleaseSnapshot={branch:string|null;repository:string;target:string;head:string;target_head:string;queued:number;behind:number;queue_limit:number;ready:boolean;checked_at_ms:number;versions:Record<string,string>};

type ReviewerEvidence={session:string;entry:string;at:number;stage:'inventory'|'result';verdict?:string;sources?:string;coverage?:string;findings?:string;rerun?:string;mutation?:string;proof?:{path:string;command:string;baseline_output:string;mutation_output:string}};
type TicketVerdict={source?:SessionOrigin;ticket:string;head:string;passed:boolean;finished_at_ms:number;plan:{test:string};attempts:{passed:boolean;output:string}[]};

export function TicketGate({projectId,snapshot,jiraIssue,onTransition}:{projectId:string;snapshot?:ReleaseSnapshot;jiraIssue?:string;onTransition?:()=>void}) {
  const context=useContext(SessionOriginContext);
  const [ticket,setTicket]=useState(jiraIssue??'');
  const [title,setTitle]=useState('');
  const [body,setBody]=useState('');
  const [busy,setBusy]=useState(false);
  const [reviews,setReviews]=useState<ReviewerEvidence[]>([]);
  const [verdict,setVerdict]=useState<TicketVerdict>();
  const [message,setMessage]=useState('');
  const [url,setUrl]=useState('');
  async function gate(run:boolean){
    setBusy(true);setVerdict(undefined);setReviews([]);setMessage('');
    try {
      const route=`projects/${projectId}/verdict`;
      if(run)await request(route,{ticket,source:context.project===projectId?context.origin:undefined});
      const receipt=await request<{head:string;verdict:TicketVerdict|null;reviews:ReviewerEvidence[]}>(route+'?ticket='+encodeURIComponent(ticket));
      if(!snapshot||receipt.head===snapshot.head)setReviews(receipt.reviews);
      if(receipt.verdict&&(!snapshot||receipt.verdict.head===snapshot.head))setVerdict(receipt.verdict);
      else setMessage(receipt.verdict?'HEAD changed. Refresh release checks.':'No saved verdict for this ticket, commit and verification command.');
    }catch(error){setMessage((error as Error).message);}finally{setBusy(false);}
  }
  async function open(){
    if(!snapshot)return;
    setBusy(true);setMessage('');
    try{
      const {repository,branch,head,target,target_head}=snapshot;
      const result=await request<{url:string}>(`projects/${projectId}/release-pull`,{ticket,title,body,repository,branch,head,target,target_head});
      setUrl(result.url);
    }catch(error){setMessage((error as Error).message);}finally{setBusy(false);}
  }
  return <Flex direction="column" gap="2" mt="2">
    <Text size="1" color="gray">The project verification command runs twice against the exact commit.</Text>
    {!jiraIssue&&<TextField.Root aria-label="Ticket for commit verdict" size="1" placeholder="Ticket or task" value={ticket} disabled={busy} maxLength={160}
      onChange={event=>{setTicket(event.target.value);setVerdict(undefined);setReviews([]);setMessage('');setUrl('');}}/>}
    <Flex gap="2" wrap="wrap">
      <Button size="1" variant="soft" disabled={busy||!ticket.trim()} onClick={()=>void gate(false)}>View saved verdict</Button>
      <Button size="1" variant="soft" disabled={busy||!ticket.trim()} onClick={()=>void gate(true)}>Run verification and recheck</Button>
    </Flex>
    {reviews.length>0&&<details open><summary>Independent review · {reviews.filter(r=>r.stage==='result').length} completed</summary>
      {reviews.map(r=><details key={r.session+r.entry}><summary>{r.stage==='inventory'?'Frozen coverage':r.verdict} · {new Date(r.at).toLocaleString()}</summary>
        {Object.entries({Sources:r.sources,Coverage:r.coverage,Findings:r.findings,Recheck:r.rerun,'Mutation evidence':r.mutation}).filter(([,v])=>v).map(([label,value])=><p key={label}><strong>{label}</strong> {value}</p>)}
        {r.proof&&<details><summary>Recorded verification · {r.proof.path}</summary><code>{r.proof.command}</code><pre style={{whiteSpace:'pre-wrap'}}>{r.proof.baseline_output}</pre><pre style={{whiteSpace:'pre-wrap'}}>{r.proof.mutation_output}</pre></details>}
        {context.open&&<Button size="1" variant="ghost" onClick={()=>context.open?.(r.session,r.entry)}>Open reviewer entry</Button>}
      </details>)}
    </details>}
    {verdict&&<details open><summary>{verdict.passed?'PASS':'FAIL'} · {verdict.ticket} · {verdict.head.slice(0,12)}</summary>
      {verdict.source&&context.open&&<Button size="1" variant="ghost" onClick={()=>context.open?.(verdict.source!.session,verdict.source!.entry)}>Open verification source</Button>}
      <Text size="1">{verdict.plan.test} · {new Date(verdict.finished_at_ms).toLocaleString()}</Text>
      {verdict.attempts.map((attempt,i)=><details key={i}><summary>{i===0?'First pass':'Recheck'} · {attempt.passed?'Passed':'Failed'}</summary>
        <pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:160,overflowY:'auto'}}>{attempt.output||'No command output.'}</pre></details>)}
    </details>}
    {verdict?.passed&&jiraIssue&&<JiraWorkflow key={verdict.finished_at_ms} projectId={projectId} verdict={verdict} onTransition={onTransition}/>}
    {verdict?.passed&&snapshot?.ready&&snapshot.branch&&snapshot.branch!==snapshot.target&&!url&&<details><summary>New draft pull request</summary>
      <Flex direction="column" gap="2" mt="2"><TextField.Root aria-label="Pull request title" placeholder="Title" value={title} disabled={busy} onChange={e=>setTitle(e.target.value)}/>
        <TextArea aria-label="Pull request description" placeholder="Description" value={body} disabled={busy} onChange={e=>setBody(e.target.value)}/>
        <Button size="1" disabled={busy||!title.trim()} onClick={()=>void open()}>Open draft PR · {snapshot.branch} → {snapshot.target}</Button></Flex>
    </details>}
    {url&&<Link href={url} target="_blank" rel="noreferrer">Open draft pull request</Link>}
    {message&&<Text role="status" size="1">{message}</Text>}
  </Flex>;
}


type Transition={id:string;name:string;status_id:string;status:string};

function JiraWorkflow({projectId,verdict,onTransition}:{projectId:string;verdict:TicketVerdict;onTransition?:()=>void}){
  const [choices,setChoices]=useState<Transition[]>([]);
  const [selected,setSelected]=useState('');
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const choice=choices.find(item=>item.id===selected);
  async function workflow(transition?:Transition){
    setBusy(true);setMessage('');setChoices([]);setSelected('');
    try{
      const result=await request<{transitions?:Transition[];status?:string}>(`projects/${projectId}/jira-workflow`,
        {ticket:verdict.ticket,head:verdict.head,finished_at_ms:verdict.finished_at_ms,transition});
      if(result.status){setMessage('Verified in Jira · '+result.status);onTransition?.();}
      else {setChoices(result.transitions??[]);if(!result.transitions?.length)setMessage('Jira has no available transitions for this issue.');}
    }catch(error){setMessage((error as Error).message);}finally{setBusy(false);}
  }
  return <Flex direction="column" gap="2">
    <Flex gap="2" wrap="wrap"><Button size="1" variant="soft" disabled={busy} onClick={()=>void workflow()}>Load Jira workflow</Button>
      {choices.length>0&&<Choice label="Jira transition" size="1" value={selected||'choose'} items={[[ 'choose','Choose a transition' ],...choices.map(t=>[t.id,t.name+' → '+t.status] as const)]} onChange={setSelected}/>}
      {choice&&<Button size="1" disabled={busy} onClick={()=>void workflow(choice)}>Move issue to {choice.status}</Button>}</Flex>
    {message&&<Text size="1" role="status">{message}</Text>}
  </Flex>;
}
