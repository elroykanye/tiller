'use client';
import {useEffect,useState} from 'react';
import {Badge,Button,Code,Flex,Text,TextArea,TextField} from '@radix-ui/themes';
import {ChevronRight,CircleStop,MessageSquareText} from 'lucide-react';
import {WorkspaceSection,request,type Chat,type Workspace} from './workspace';
import s from './workbench-appearance/workbench-appearance.module.css';

type Lane=Pick<Chat,'id'|'title'|'archived'|'project_id'|'busy'|'role'|'model'>&{cwd:string;activity?:{state:string;last_activity_ms?:number;model?:string;mode?:string};usage?:{total:number;input:number;output:number;cached:number;cacheWrite:number;model?:string};owner:{surface:string;epoch:string;model?:string;tool?:string;task?:string;context?:{tokens:number|null;window:number;percent:number|null};edit_mode:string;permission:string;busy?:boolean}|null;edits:{id:string;entry?:string;path:string;tool:string}[];held:{id:string;title?:string}[]};
export type Overview={sessions:Lane[];hold:string|null;workers:{project:string;worker:{name:string;assignment:string;deadline:string;checkpoint:string}}[];ci:Record<string,{target:string;at:number;queued:number;head:string}>};
type Schedule={at:number;chat:string;title:string};
export function CommandCenter({workspace,project,role,source,close,open,decisions,confirmStop=false}:{confirmStop?:boolean;workspace:Workspace;project:string;role:string;source?:Chat;close:()=>void;open:(id:string)=>void;decisions:()=>void}){
 const [board,setBoard]=useState<Overview>(),[waiting,setWaiting]=useState<string[]>([]),[events,setEvents]=useState<Schedule[]>([]);
 const [recipient,setRecipient]=useState<string>(),[question,setQuestion]=useState(''),[sending,setSending]=useState(false),[sent,setSent]=useState('');
 async function ask(){
   if(!source||!recipient||!question.trim())return;
   setSending(true);setActionError('');
   try{await request('chats/'+source.id+'/ask',{chat_id:recipient,question:question.trim(),notify_when_idle:true});setSent('Sent from '+source.title+' · follow the reply in Inbox');setRecipient(undefined);setQuestion('')}
   catch(e){setActionError((e as Error).message)}finally{setSending(false)}
 }
 const [branch,setBranch]=useState('main'),[checking,setChecking]=useState(false);
 const [filter,setFilter]=useState('');
 const [all,setAll]=useState(false),[confirm,setConfirm]=useState(confirmStop),[stopping,setStopping]=useState(false),[error,setError]=useState(''),[actionError,setActionError]=useState('');
 useEffect(()=>{
   const c=new AbortController();let timer:ReturnType<typeof setTimeout>;let nextCalendarRead=0;
   async function poll(){try{
     const [b,d,t]=await Promise.all([request<Overview>('v1/command-center',undefined,undefined,c.signal),request<{decisions:{chat:string;answered:number|null}[]}>('decisions',undefined,undefined,c.signal),Date.now()>=nextCalendarRead?request<{events:Schedule[]}>('schedules/timeline',undefined,undefined,c.signal):Promise.resolve(undefined)]);
     if(c.signal.aborted)return;
     setBoard(b);setWaiting(d.decisions.filter(x=>!x.answered).map(x=>x.chat));if(t){setEvents(t.events);nextCalendarRead=Date.now()+15000;}setError('');
   }catch(e){if(!c.signal.aborted)setError((e as Error).message)}finally{if(!c.signal.aborted)timer=setTimeout(poll,550)}}
   void poll();return()=>{c.abort();clearTimeout(timer)};
 },[]);
 const merged=new Map<string,Pick<Chat,'id'|'title'|'archived'|'project_id'|'busy'|'role'|'model'>>(workspace.chats.map(c=>[c.id,c]));
 for(const lane of board?.sessions||[])merged.set(lane.id,lane);
 const chats=[...merged.values()].filter(c=>!c.archived&&(all||(c.project_id||'')===project));
 const search=filter.trim().toLowerCase();
 const visible=search?chats.filter(c=>[c.title,c.model,c.role,c.id].some(v=>v?.toLowerCase().includes(search))):chats;
 const ids=new Set(chats.map(c=>c.id)),lanes=new Map(board?.sessions.map(l=>[l.id,l]));
 const pending=waiting.filter(id=>ids.has(id)).length+chats.reduce((n,c)=>n+(lanes.get(c.id)?.edits.length||0)+(lanes.get(c.id)?.held.length||0),0);
 const next=events.find(e=>ids.has(e.chat));
 const queued=workspace.runs.filter(r=>ids.has(r.chat_id)&&r.status==='Queued').length;
 async function stop(){setStopping(true);setActionError('');try{await request('operations',{action:'stop_all'});setConfirm(false)}catch(e){setActionError((e as Error).message)}finally{setStopping(false)}}
 return <WorkspaceSection title="Command center" onClose={close}><section className={s.liveSurface}>
 <div className={s.sectionHeading}><span className={s.eyebrow}>{role} workspace · {all?'All projects':workspace.projects.find(p=>p.id===project)?.name||'Projectless chats'}</span><Button color="red" variant="soft" size="1" onClick={()=>setConfirm(true)}><CircleStop size={14}/>Stop all…</Button></div>
 {confirm&&<Flex align="center" gap="2" wrap="wrap"><Text size="2">Stop work in every local project and hold new dispatch?</Text><Text size="1">{workspace.chats.filter(c=>!c.archived).map(c=>c.title).join(', ')}</Text><Button size="1" color="red" disabled={stopping} onClick={()=>void stop()}>Confirm stop all</Button><Button size="1" variant="ghost" onClick={()=>setConfirm(false)}>Back</Button></Flex>}
 {(error||actionError)&&<Text role="alert" color="red">{actionError||error}</Text>}
 <div className={s.statusStrip}><div className={s.stat}><span>Dispatch</span><strong>{board?(board.hold||'Available'):'Loading…'}</strong></div><div className={s.stat}><span>Decisions waiting</span><Button size="1" variant="ghost" onClick={decisions}>{board?pending:'…'} · View</Button></div><div className={s.stat}><span>CI queue · selected project</span><strong>{board?.ci[project]?.queued??'Unchecked'}</strong>{board?.ci[project]&&<span>As of {new Date(board.ci[project].at).toLocaleTimeString()}</span>}</div><div className={s.stat}><span>Next schedule</span><strong>{next?new Date(next.at).toLocaleTimeString()+' · '+next.title:board?'None scheduled':'Loading…'}</strong></div></div>
 <div className={s.laneHeader}><h2>Sessions and lanes</h2><span>{queued} queued runs</span><label><input type="checkbox" checked={all} onChange={e=>setAll(e.target.checked)}/> All projects</label></div>
 <TextField.Root aria-label="Filter sessions and lanes" placeholder="Filter sessions and lanes" value={filter} onChange={e=>setFilter(e.target.value)} size="1" mb="2"/><div className={s.sessionList}>{visible.map(c=>{const lane=lanes.get(c.id),blocked=waiting.includes(c.id)||!!lane?.edits.length||!!lane?.held.length,busy=c.busy||lane?.owner?.busy;
 return <article key={c.id} className={s.sessionRow}><div className={s.sessionIdentity}><div><strong>{c.title}</strong><p>{c.role||'Independent'}{lane?.owner?.task&&' · '+lane.owner.task}{lane?.owner?.tool&&' · '+lane.owner.tool}</p></div></div><div className={s.sessionMeta}><Badge color={blocked?'amber':busy?'green':lane?.activity?.state==='errored'?'red':'gray'}>{blocked?'Needs a decision':busy?'Working':lane?.activity?.state==='errored'?'Interrupted':lane?.activity?.state==='stopped'?'Stopped':'Idle'}</Badge><span>{lane?.owner?.model||lane?.activity?.model||c.model}{lane?.owner&&" · "+lane.owner.edit_mode} · {lane?.owner?.surface||(lane?'Pi session':'Tiller chat')}</span>{lane?.owner?.context?.percent!=null&&<span title={lane.owner.context.tokens+' / '+lane.owner.context.window+' tokens'}>{Math.round(lane.owner.context.percent)}% context</span>}{lane?.usage&&<span title={`Input ${lane.usage.input} · Output ${lane.usage.output} · Cache read ${lane.usage.cached} · Cache write ${lane.usage.cacheWrite}`}>{lane.usage.total.toLocaleString()} tokens used</span>}{lane?.activity?.last_activity_ms&&<time title={new Date(lane.activity.last_activity_ms).toISOString()}>Last active {new Date(lane.activity.last_activity_ms).toLocaleString()}</time>}<Code title={lane?.cwd}>{lane?.cwd||workspace.projects.find(p=>p.id===c.project_id)?.root||'No project'}</Code></div><div className={s.rowActions}>{source&&!source.archived&&c.id!==source.id&&source.project_id===c.project_id&&<Button size="1" variant="ghost" aria-label={'Message '+c.title} onClick={()=>{setRecipient(c.id);setSent('');setQuestion('')}}><MessageSquareText size={14}/></Button>}{lane?.owner?.busy&&<Button size="1" color="red" variant="ghost" aria-label={'Stop '+c.title} onClick={()=>{setActionError('');void request('v1/projects/'+(c.project_id||'no-project')+'/sessions/'+c.id+'/stop',{epoch:lane.owner?.epoch}).catch(e=>setActionError(e.message))}}><CircleStop size={14}/></Button>}<Button size="1" variant="soft" onClick={()=>open(c.id)}>Open <ChevronRight size={13}/></Button></div></article>})}</div>
 {board?.workers.some(w=>all||w.project===project)&&<><div className={s.laneHeader}><h2>External workers</h2></div>{board.workers.filter(w=>all||w.project===project).map(({project,worker})=><article key={project+worker.name} className={s.sessionRow}><strong>{worker.name}</strong><div>{worker.assignment}<p>{worker.checkpoint}</p></div><span>{worker.deadline||'No deadline'}</span></article>)}</>}
 {project&&<details><summary>Check GitHub queue</summary><form onSubmit={async e=>{e.preventDefault();setChecking(true);setActionError('');try{await request('projects/'+project+'/release-check',{target:branch})}catch(err){setActionError((err as Error).message)}finally{setChecking(false)}}}><Flex gap="2" py="2"><TextField.Root aria-label="Target branch" value={branch} onChange={e=>setBranch(e.target.value)}/><Button size="1" disabled={checking||!branch.trim()}>{checking?'Checking…':'Check queue'}</Button></Flex></form></details>}
 {recipient&&<form onSubmit={e=>{e.preventDefault();void ask()}}><Flex direction="column" gap="2" my="2"><Text size="2">From {source?.title} to {merged.get(recipient)?.title}</Text><TextArea autoFocus aria-label="Question for the session" maxLength={4000} value={question} onChange={e=>setQuestion(e.target.value)}/><Flex gap="2"><Button size="1" disabled={sending||!question.trim()}>Send question</Button><Button type="button" size="1" variant="ghost" disabled={sending} onClick={()=>setRecipient(undefined)}>Cancel</Button></Flex></Flex></form>}
 {sent&&<Text role="status" size="2">{sent}</Text>}
 {!visible.length&&<Text size="2">{search?'No matching sessions.':'No sessions in this project.'}</Text>}</section></WorkspaceSection>;
}
