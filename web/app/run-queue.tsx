'use client';

import { useState } from 'react';
import { Badge, Box, Button, Flex, Tabs, Text, TextField } from '@radix-ui/themes';
import { Search } from 'lucide-react';
import { proposalFor } from './plan-approval';
import { Choice, Dialog, RunStatus, running, type Run, type Workspace } from './workspace';

type QueueView = 'queue'|'attention'|'results';
type RunAction = 'open'|'plan'|'changes'|'failure'|'result';

export function attentionRuns(workspace:Workspace) {
  const plansWithBuilds=new Set(workspace.runs.flatMap(run=>run.source_plan?[run.source_plan]:[]));
  const archivedChats=new Set(workspace.chats.filter(chat=>chat.archived).map(chat=>chat.id));
  const archivedProjects=new Set(workspace.projects.filter(project=>project.archived).map(project=>project.id));
  return workspace.runs.filter(run=>!archivedChats.has(run.chat_id)&&!archivedProjects.has(run.project_id||'')
    &&(run.status==='Ready to apply'||run.status==='Blocked'||(!plansWithBuilds.has(run.id)&&!!proposalFor(run)))).toReversed();
}

const emptyViews:Record<QueueView,string>={
  queue:'No active, queued, or paused runs.',
  attention:'No runs need your attention.',
  results:'No completed results.',
};

const actions:Record<RunAction,string>={
  open:'Open run', plan:'Review plan', changes:'Review changes', failure:'Inspect failure', result:'Open result',
};

export function RunQueue({workspace,onClose,onOpen,initialView='queue'}:{
  workspace:Workspace;onClose:()=>void;onOpen:(run:Run,action:RunAction)=>void;initialView?:QueueView;
}) {
  const [view,setView]=useState<QueueView>(initialView);
  const [projectId,setProjectId]=useState('all');
  const [query,setQuery]=useState('');
  const projects=new Map(workspace.projects.map(project=>[project.id,project.name]));
  const waiting=workspace.runs.filter(run=>run.status==='Queued')
    .sort((left,right)=>(left.queue_order??Number.MAX_SAFE_INTEGER)-(right.queue_order??Number.MAX_SAFE_INTEGER));
  const active=workspace.runs.filter(run=>run.status!=='Queued'&&(running(run)||run.status==='Delivering'));
  const paused=workspace.runs.filter(run=>run.status==='Paused').toReversed();
  const attention=attentionRuns(workspace);
  const results=workspace.runs.filter(run=>run.status==='Completed').toReversed();
  const groups:Record<QueueView,Run[]>={queue:[...active,...waiting,...paused],attention,results};
  const needle=query.trim().toLowerCase();
  const entries=groups[view].filter(run=>{
    if(projectId!=='all'&&projectId!==(run.project_id||'fixture'))return false;
    const projectName=projects.get(run.project_id||'')||'Calendar fixture';
    return !needle||[run.goal,run.model,projectName,...(run.verified_files||[]),...Object.keys(run.delivery_files||{})]
      .some(value=>value.toLowerCase().includes(needle));
  });

  return <Dialog title="Run queue" subtitle="Watch runs, review pending work, and open results across projects." maxWidth="760px" onClose={onClose}>
    <Tabs.Root value={view} onValueChange={value=>setView(value as QueueView)}>
      <Tabs.List size="2" aria-label="Run queue views">
        <Tabs.Trigger value="queue" aria-label="In progress"><Flex gap="2" align="center">In progress <Badge color="gray" size="1">{groups.queue.length}</Badge></Flex></Tabs.Trigger>
        <Tabs.Trigger value="attention" aria-label="Needs attention"><Flex gap="2" align="center">Needs attention <Badge color={attention.length?'amber':'gray'} size="1">{attention.length}</Badge></Flex></Tabs.Trigger>
        <Tabs.Trigger value="results" aria-label="Results">Results</Tabs.Trigger>
      </Tabs.List>
      <Tabs.Content value={view}>
        <Flex direction="column" gap="3" pt="3">
          {view==='queue'&&<Flex gap="2" wrap="wrap" aria-label="Run queue totals">
            <Badge color="green">{active.length} active</Badge>
            <Badge color="blue">{waiting.length} queued</Badge>
            <Badge color="gray">{paused.length} paused</Badge>
          </Flex>}
          <Flex gap="2" wrap="wrap">
            <TextField.Root size="2" aria-label="Filter runs in queue" placeholder="Filter runs" value={query} onChange={event=>setQuery(event.target.value)} style={{flex:1,minWidth:'12rem'}}>
              <TextField.Slot><Search size={14}/></TextField.Slot>
            </TextField.Root>
            <Choice label="Run queue project" value={projectId} onChange={setProjectId} items={[
              ['all','All projects'],...workspace.projects.map(project=>[project.id,project.name] as const),
              ['fixture','Calendar fixture'],
            ]}/>
          </Flex>
          {entries.length===0?<Text color="gray" size="2">{needle||projectId!=='all'?'No matching runs.':emptyViews[view]}</Text>
            :<Box aria-label="Runs across projects" tabIndex={0} style={{maxHeight:'52vh',overflow:'auto'}}>
              {entries.map(run=>{
                const files=run.verified_files?.length?run.verified_files:Object.keys(run.delivery_files||{});
                const action:RunAction=view==='attention'
                  ? run.status==='Ready to apply'?'changes':run.status==='Blocked'?'failure':'plan'
                  : view==='results'?'result':'open';
                return <Flex key={run.id} gap="2" align="center" justify="between" wrap="wrap" py="2"
                  style={{borderBottom:'1px solid var(--gray-a4)'}}>
                  <Flex direction="column" gap="1" minWidth="0" flexGrow="1" style={{flexBasis:'13rem'}}>
                    <Text size="2" weight="medium" truncate title={run.goal}>{run.goal}</Text>
                    <Text size="1" color="gray" truncate>{projects.get(run.project_id||'')||'Calendar fixture'} · {run.model}{run.mode?' · '+run.mode:''}</Text>
                    {!!files.length&&<Text size="1" color="gray" truncate title={files.join(', ')}>
                      {files[0]}{files.length>1?' +'+(files.length-1)+' more':''}
                      {run.verified_files?.length?' · '+run.verified_files.length+' verified':''}
                    </Text>}
                  </Flex>
                  <Flex align="center" gap="2" wrap="wrap"><RunStatus run={run}/>
                    <Button size="1" variant="soft" color="gray" onClick={()=>onOpen(run,action)}>{actions[action]}</Button>
                  </Flex>
                </Flex>;
              })}
            </Box>}
        </Flex>
      </Tabs.Content>
    </Tabs.Root>
  </Dialog>;
}
