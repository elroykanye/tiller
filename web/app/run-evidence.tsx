'use client';

import { useState } from 'react';
import { Badge, Box, Button, Callout, Flex, Text } from '@radix-ui/themes';
import { Download } from 'lucide-react';
import { request, type Run } from './workspace';

const phases={
  queued:'Queue',preparing:'Checkout',model:'Model',output:'Collecting output',
  verification:'Verification',review:'Model review',preparing_delivery:'Preparing delivery',delivery:'Delivery',
} as const;
const failures={
  checkout:'Checkout preparation',model:'Model turn',output:'Run output',checks:'Verification failed',
  verification_setup:'Verification setup',verification_timeout:'Verification timed out',review:'Model review',delivery:'Delivery',worker:'Run worker',interrupted:'Interrupted',
} as const;

export type Evidence = {
  spans:{phase:keyof typeof phases;started_at_ms:number;ended_at_ms:number|null;
    end:'completed'|'failed'|'paused'|'cancelled'|'interrupted'|null;failure?:keyof typeof failures}[];
  failure?:keyof typeof failures;
};

function duration(milliseconds:number) {
  if(milliseconds<1000)return Math.max(0,milliseconds)+' ms';
  const seconds=Math.floor(milliseconds/1000);
  if(seconds<60)return seconds+' s';
  return Math.floor(seconds/60)+' min '+seconds%60+' s';
}

export function RunEvidencePanel({run}:{run:Run}) {
  const [writing,setWriting]=useState(false);
  const [message,setMessage]=useState('');
  const [problem,setProblem]=useState('');
  const evidence=run.evidence;
  const spans=evidence?.spans||[];
  const now=Date.now();
  const elapsed=(span:Evidence['spans'][number])=>
    span.ended_at_ms??(span.end===null?now:null);
  const work=spans.filter(span=>span.phase!=='queued');
  const measured=work.flatMap(span=>{
    const end=elapsed(span);
    return end===null?[]:[Math.max(0,end-span.started_at_ms)];
  });
  const total=measured.reduce((sum,time)=>sum+time,0);
  const headline=measured.length
    ? 'Measured work · '+duration(total)+(measured.length<work.length?' · partial':'')
    : work.length?'Work duration unknown':run.status==='Queued'&&spans.length?'Waiting for a worker':'No timing recorded';

  async function save(receipt:boolean){
    const action=receipt?'export-receipt':'export-run';
    setWriting(true);setProblem('');setMessage('');
    try {
      const result=await request<{saved:boolean}>('desktop/'+action,{run_id:run.id},{'x-tiller-desktop':action});
      if(result.saved)setMessage(receipt?'Run receipt saved.':'Run evidence saved.');
    } catch(error){setProblem((error as Error).message);}
    finally{setWriting(false);}
  }

  return <Box px="3" py="2" role="region" aria-label="Run evidence" style={{borderBottom:'1px solid var(--gray-a5)'}}>
    <Flex align="center" justify="between" gap="2" wrap="wrap">
      <Text size="2" weight="medium">{headline}</Text>
      <Flex gap="1" wrap="wrap">{(['receipt','evidence'] as const).map(kind=>location.protocol==='tiller:'
        ? <Button key={kind} size="1" variant="soft" color="gray" disabled={writing} onClick={()=>void save(kind==='receipt')}><Download size={13}/> Export {kind}</Button>
        : <Button key={kind} size="1" variant="soft" color="gray" asChild><a download href={'/api/runs/'+encodeURIComponent(run.id)+'/'+kind}><Download size={13}/> Export {kind}</a></Button>)}</Flex>
    </Flex>
    {evidence?.failure&&<Badge mt="2" color="amber">{failures[evidence.failure]}</Badge>}
    {spans.length>0&&<Box mt="2">
      <details>
        <summary>Run timeline</summary>
        <Flex direction="column" gap="1" mt="2">
          {spans.map((span,index)=>{
            const end=elapsed(span);
            return <Flex key={index} align="center" justify="between" gap="2">
              <Text size="1">{phases[span.phase]}{span.failure?' · '+failures[span.failure]:span.end==='paused'?' · Paused':span.end==='cancelled'?' · Cancelled':''}</Text>
              <Text size="1" color="gray">{end===null?'Duration unknown':duration(Math.max(0,end-span.started_at_ms))+(span.end===null?' · in progress':'')}</Text>
            </Flex>;
          })}
        </Flex>
      </details>
    </Box>}
    {problem&&<Callout.Root color="red" size="1" mt="2" role="alert"><Callout.Text>{problem}</Callout.Text></Callout.Root>}
    {message&&<Text size="1" color="gray" role="status">{message}</Text>}
  </Box>;
}
