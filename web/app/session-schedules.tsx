'use client';

import { useEffect, useState } from 'react';
import { Badge, Box, Button, Code, Flex, ScrollArea, Switch, Text, TextArea, TextField } from '@radix-ui/themes';
import { CalendarClock, Pause, Play, Trash2 } from 'lucide-react';
import { Dialog, Glyph, request, type Chat } from './workspace';

type Job={pacing_reason?:string;paused:boolean;id:string;cron:string;timezone:string;prompt:string;recurring:boolean;expires_at_ms:number|null;due_at_ms:number|null;last_delivered_at_ms:number|null};
type Board={jobs:Job[];registry:string};

export function SessionSchedules({chat,onClose}:{chat:Chat;onClose:()=>void}){
  const [board,setBoard]=useState<Board>();
  const [cron,setCron]=useState('0 9 * * 1-5');
  const [zone,setZone]=useState(()=>Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC');
  const [recurring,setRecurring]=useState(false);
  const [days,setDays]=useState('7');
  const [prompt,setPrompt]=useState('');
  const [busy,setBusy]=useState(false);
  const [problem,setProblem]=useState('');
  const route='chats/'+chat.id+'/schedules';
  useEffect(()=>{
    const controller=new AbortController();
    request<Board>(route,undefined,undefined,controller.signal).then(setBoard).catch(e=>{if(!controller.signal.aborted)setProblem(e.message);});
    return ()=>controller.abort();
  },[route]);
  async function update(action?:object){
    setBusy(true);setProblem('');
    try{setBoard(await request<Board>(route,action));return true;}
    catch(e){setProblem((e as Error).message);return false;}
    finally{setBusy(false);}
  }
  return <Dialog title="Scheduled prompts" subtitle={chat.title} onClose={onClose} maxWidth="600px">
    <ScrollArea style={{maxHeight:'68vh'}}><Flex direction="column" gap="3" px="1">
      <Text size="2">Tiller delivers prompts when this chat is idle and the app is open. A missed prompt waits until the next eligible turn.</Text>
      {board&&<Flex direction="column" gap="2">
        {board.jobs.map(job=><Box key={job.id} py="1">
          <Flex align="center" justify="between" gap="2"><Flex align="center" gap="2"><CalendarClock size={14}/><Code size="1">{job.cron}</Code><Text size="1">{job.timezone}</Text></Flex>
            <Flex gap="1"><Glyph label={job.paused?'Resume scheduled prompt':'Pause scheduled prompt'} disabled={busy} onClick={()=>void update({action:'pause',id:job.id,paused:!job.paused})}>{job.paused?<Play size={14}/>:<Pause size={14}/>}</Glyph><Glyph label="Delete scheduled prompt" disabled={busy} onClick={()=>void update({action:'delete',id:job.id})}><Trash2 size={14}/></Glyph></Flex></Flex>
          <Text as="div" size="2" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{job.prompt}</Text>{job.pacing_reason&&<Text size="1" color="gray">Next wake · {job.pacing_reason}</Text>}
          <Flex gap="2" align="center" wrap="wrap"><Badge color="gray">{job.recurring?'Recurring':'One-shot'}</Badge>
            <Text size="1" color="gray">{job.paused?'Paused':job.due_at_ms?'Due '+new Date(job.due_at_ms).toLocaleString():job.last_delivered_at_ms?'Delivered':'Expired'}</Text>
            {job.last_delivered_at_ms&&<Text size="1" color="gray">Last delivery {new Date(job.last_delivered_at_ms).toLocaleString()}</Text>}
          </Flex>
        </Box>)}
        {!board.jobs.length&&<Text size="2" color="gray">No scheduled prompts.</Text>}
        <details><summary>Session registry</summary><Code style={{overflowWrap:'anywhere'}}>{board.registry}</Code></details>
      </Flex>}
      <form onSubmit={async e=>{e.preventDefault();if(await update({action:'create',cron,timezone:zone,recurring,expires_after_days:recurring?Number(days):null,prompt}))setPrompt('');}}>
        <Flex direction="column" gap="2"><Text size="2" weight="medium">New scheduled prompt</Text>
          <Flex gap="2" wrap="wrap"><label><Text size="1">Cron expression</Text><TextField.Root size="1" required value={cron} onChange={e=>setCron(e.target.value)}/></label>
            <label><Text size="1">Time zone</Text><TextField.Root size="1" required value={zone} onChange={e=>setZone(e.target.value)}/></label></Flex>
          <TextArea aria-label="Scheduled prompt" placeholder="What should this chat do?" required value={prompt} maxLength={8000} onChange={e=>setPrompt(e.target.value)}/>
          <Flex align="center" gap="2" wrap="wrap"><Switch aria-label="Repeat schedule" checked={recurring} onCheckedChange={setRecurring}/><Text size="2">Repeat</Text>
            {recurring&&<label><Text size="1">Expires after days</Text><TextField.Root type="number" min="1" required size="1" value={days} onChange={e=>setDays(e.target.value)}/></label>}</Flex>
          <Flex gap="2"><Button size="1" disabled={busy||!board||!prompt.trim()}>Schedule prompt</Button>
            <Button type="button" size="1" variant="soft" disabled={busy} onClick={()=>void update()}>Refresh</Button></Flex>
        </Flex>
      </form>
      {problem&&<Text role="alert" color="red" size="2">{problem}</Text>}
    </Flex></ScrollArea>
  </Dialog>;
}

export function ScheduleTimeline(){
 const [open,setOpen]=useState(false),[problem,setProblem]=useState('');
 const [timeline,setTimeline]=useState<{total:number;truncated:boolean;events:{at:number;chat:string;title:string;job:string;prompt:string}[];diagnostics:string[]}>();
 useEffect(()=>{
   if(!open)return;
   const controller=new AbortController();let timer:ReturnType<typeof setTimeout>;
   async function refresh(){try{const t=await request<NonNullable<typeof timeline>>('schedules/timeline',undefined,undefined,controller.signal);if(!controller.signal.aborted){setTimeline(t);setProblem('')}}catch(e){if(!controller.signal.aborted)setProblem((e as Error).message)}finally{if(!controller.signal.aborted)timer=setTimeout(refresh,30000)}}
   void refresh();return()=>{controller.abort();clearTimeout(timer)};
 },[open]);
 return <details onToggle={e=>setOpen(e.currentTarget.open)}><summary>All schedules · next 24 hours</summary><Flex direction="column" gap="2">
 {timeline&&<Text size="1">{timeline.truncated?'First '+timeline.events.length:timeline.total} occurrences including overdue prompts</Text>}
 {timeline?.events.map(e=><Text size="2" key={e.job+e.at}>{new Date(e.at).toLocaleString()} · {e.title} · {e.prompt}</Text>)}
 {timeline?.diagnostics.map(d=><Text color="amber" key={d}>{d}</Text>)}{problem&&<Text role="alert">{problem}</Text>}</Flex></details>;
}
