'use client';

import { Badge, Box, Button, Flex, Text } from '@radix-ui/themes';
import { Dialog, RunStatus, running, type Run, type Workspace } from './workspace';

export function RunQueue({workspace,onClose,onOpen}:{
  workspace:Workspace; onClose:()=>void; onOpen:(run:Run)=>void;
}) {
  const waiting=workspace.runs.filter(run=>run.status==='Queued')
    .sort((left,right)=>(left.queue_order??Number.MAX_SAFE_INTEGER)-(right.queue_order??Number.MAX_SAFE_INTEGER));
  const active=workspace.runs.filter(run=>run.status!=='Queued'&&(running(run)||run.status==='Delivering'));
  const paused=workspace.runs.filter(run=>run.status==='Paused').toReversed();
  const entries=[...active,...waiting,...paused];

  return <Dialog title="Run queue" maxWidth="650px" onClose={onClose}>
    <Flex direction="column" gap="3">
      <Flex gap="2" wrap="wrap" aria-label="Run queue totals">
        <Badge color="green">{active.length} active</Badge>
        <Badge color="blue">{waiting.length} queued</Badge>
        <Badge color="gray">{paused.length} paused</Badge>
      </Flex>
      {entries.length===0?<Text color="gray" size="2">No active, queued, or paused runs.</Text>:<Box aria-label="Runs across projects" tabIndex={0} style={{maxHeight:'52vh',overflow:'auto'}}>
        {entries.map(run=>{
          const project=workspace.projects.find(project=>project.id===run.project_id);
          return <Flex key={run.id} gap="2" align="center" justify="between" py="2" style={{borderBottom:'1px solid var(--gray-a4)'}}>
            <Flex direction="column" gap="1" minWidth="0">
              <Text size="2" weight="medium" truncate title={run.goal}>{run.goal}</Text>
              <Text size="1" color="gray" truncate>{project?.name||'Calendar fixture'} · {run.model}</Text>
            </Flex>
            <Flex align="center" gap="2" flexShrink="0"><RunStatus run={run}/><Button size="1" variant="soft" color="gray" onClick={()=>onOpen(run)}>Open run</Button></Flex>
          </Flex>;
        })}
      </Box>}
    </Flex>
  </Dialog>;
}
