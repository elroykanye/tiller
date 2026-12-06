'use client';
import {useEffect,useState} from 'react';
import {Button,Flex,Heading,Text,TextField} from '@radix-ui/themes';
import {PauseCircle} from 'lucide-react';
import {Dialog,request} from './workspace';
import {ScheduleTimeline} from './session-schedules';
import {ActivityLedger} from './activity-ledger';
import {PhoneAccess} from './phone-access';
import {ComputeProfile} from './compute-profile';
type Receipt={title?:string;chat?:string;run?:string;outcome?:string;tasks?:{task:string;stopped:boolean;error?:string}[];errors?:unknown[]};
type Board={policy:{halted:boolean;desktop_alerts?:boolean;mobile_topic?:string;from?:number;until?:number;quiet?:[string,string];reason:string};held:string|null;last_stop:Receipt[]|null};
export function WorkspaceOperations({projectId,onEntry}:{projectId?:string;onEntry:(kind:"run"|"chat",id:string)=>void}){
 const [pushServer,setPushServer]=useState('https://ntfy.sh');
 const [open,setOpen]=useState(false),[board,setBoard]=useState<Board>(),[minutes,setMinutes]=useState(60),[reason,setReason]=useState(''),[from,setFrom]=useState(''),[start,setStart]=useState('22:30'),[end,setEnd]=useState('05:00'),[confirm,setConfirm]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{const c=new AbortController();let timer:ReturnType<typeof setTimeout>;async function poll(){try{const b=await request<Board>('operations',undefined,undefined,c.signal);if(!c.signal.aborted)setBoard(b);}catch(e){if(!c.signal.aborted)setError((e as Error).message);}finally{if(!c.signal.aborted)timer=setTimeout(poll,5000);}}void poll();return()=>{c.abort();clearTimeout(timer)}},[]);
 async function act(data:object){setBusy(true);setError('');try{setBoard(await request<Board>('operations',data));setConfirm(false);}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 return <><Button aria-label="Workspace operations" variant="ghost" size="1" color={board?.held?'amber':'gray'} onClick={()=>setOpen(true)}><PauseCircle size={15}/>{board?.held&&'On hold'}</Button>
 {open&&<Dialog title="Workspace operations" onClose={()=>{setOpen(false);setConfirm(false)}}><Flex direction="column" gap="3" style={{maxHeight:'65vh',overflowY:'auto'}}>
 <Text role="status" size="2">{board?.held||'Dispatch is available.'}</Text>
 <Heading size="2">Freeze new work</Heading><Text size="1" color="gray">Hold run dispatch, background starts, queued wake-ups, release verdicts, pushes and ticket transitions.</Text>
 <TextField.Root aria-label="Freeze reason" placeholder="Reason" value={reason} onChange={e=>setReason(e.target.value)}/>
 <label>Start (local time, optional)<TextField.Root type="datetime-local" value={from} onChange={e=>setFrom(e.target.value)}/></label>{board?.policy.from&&board.policy.from>Date.now()&&<Text size="2">Scheduled for {new Date(board.policy.from).toLocaleString()}</Text>}
 <Flex gap="2"><label>Minutes<TextField.Root aria-label="Freeze minutes" type="number" min="1" max="10080" value={minutes} onChange={e=>setMinutes(Number(e.target.value))}/></label><Button disabled={busy||!reason.trim()} onClick={()=>void act({action:'freeze',minutes,reason,start_ms:from?new Date(from).getTime():null})}>Freeze</Button>{!!board?.policy.until&&<Button variant="ghost" disabled={busy} onClick={()=>void act({action:'lift'})}>Lift freeze</Button>}</Flex>
 <Heading size="2">Daily quiet hours · UTC</Heading><Text size="1">{board?.policy.quiet?.join(' – ')||'Off'}</Text><Flex gap="2" wrap="wrap"><TextField.Root aria-label="Quiet hours start UTC" type="time" value={start} onChange={e=>setStart(e.target.value)}/><TextField.Root aria-label="Quiet hours end UTC" type="time" value={end} onChange={e=>setEnd(e.target.value)}/><Button size="1" disabled={busy} onClick={()=>void act({action:'quiet',hours:[start,end]})}>Save hours</Button><Button size="1" variant="ghost" disabled={busy} onClick={()=>void act({action:'quiet',hours:null})}>Turn off</Button></Flex>
 <label><input type="checkbox" checked={!!board?.policy.desktop_alerts} disabled={busy||!board} onChange={e=>void act({action:'desktop_alerts',enabled:e.target.checked})}/> Desktop notifications for decisions, completed tasks and resumed dispatch</label>
 <Heading size="2">All local sessions</Heading><Text size="2">Stop replies, active runs, background tasks and watchers. Save handovers and hold further dispatch until resumed.</Text>
 {confirm?<Flex gap="2"><Button color="red" disabled={busy} onClick={()=>void act({action:'stop_all'})}>Confirm stop all</Button><Button variant="ghost" onClick={()=>setConfirm(false)}>Back</Button></Flex>:<Button color="red" variant="soft" disabled={busy} onClick={()=>setConfirm(true)}>Stop all…</Button>}
 {board?.policy.halted&&<Button disabled={busy} onClick={()=>void act({action:'resume'})}>Resume dispatch</Button>}
 {projectId&&<ComputeProfile key={projectId} projectId={projectId}/>}
 <ScheduleTimeline/>
 <PhoneAccess/>
 <details><summary>Phone notifications</summary><Flex direction="column" gap="2" py="2"><Text size="2">Tiller sends short status notices to your ntfy server. Subscribe to the private topic in the ntfy phone app. Anyone with the topic URL can subscribe.</Text>
 {board?.policy.mobile_topic?<><label>Subscription URL<TextField.Root type="password" readOnly value={board.policy.mobile_topic} onFocus={e=>e.target.select()}/></label><Button variant="soft" size="1" disabled={busy} onClick={()=>act({action:'mobile_alerts',server:null})}>Turn off notifications</Button></>:<><label>ntfy server<TextField.Root value={pushServer} onChange={e=>setPushServer(e.target.value)}/></label><Button size="1" disabled={!board||busy} onClick={()=>act({action:'mobile_alerts',server:pushServer})}>Enable phone notifications</Button></>}</Flex></details>
 <details><summary>Activity ledger</summary>{open&&<ActivityLedger onEntry={(kind,id)=>{setOpen(false);onEntry(kind,id)}}/>}</details>
 {board?.last_stop&&<details><summary>Last stop receipts</summary>{board.last_stop.map(r=><Text as="p" key={r.chat||r.run} size="2">{r.title||r.run} · {r.outcome||((r.errors?.length||r.tasks?.some(t=>!t.stopped))?'Needs attention':'Handover recorded')} {r.tasks?.length? '· '+r.tasks.length+' background tasks':''}</Text>)}</details>}
 {error&&<Text role="alert" size="2" color="red">{error}</Text>}</Flex></Dialog>}</>
}
