'use client';

import { useEffect, useState } from 'react';
import { Badge, Button, Code, Flex, ScrollArea, Text } from '@radix-ui/themes';
import { request } from './workspace';

type Turn = { sequence:number; model:string; stage:string; cwd:string; recorded_at_ms:number; text:string; truncated:boolean };

export function PreparedRunText({text}:{text:string}) {
  return <ScrollArea style={{maxHeight:'min(40vh, 420px)', border:'1px solid var(--gray-a6)', borderRadius:'var(--radius-2)'}}>
    <pre aria-label="Prepared run input" style={{margin:0,padding:10,whiteSpace:'pre-wrap',overflowWrap:'anywhere',fontSize:12}}>{text}</pre>
  </ScrollArea>;
}

export function RunPreparedInputs({id,status,count}:{id:string;status:string;count:number}) {
  const [turns,setTurns]=useState<Turn[]>();
  const [error,setError]=useState('');
  const [reload,setReload]=useState(0);
  useEffect(()=>{
    if(window.location.protocol!=='tiller:'){
      setError('Run input records are available in the desktop app.');
      return;
    }
    let current=true;
    void request<{turns:Turn[]}>(`runs/${id}/inputs`,{}).then(value=>{
      if(current){setTurns(value.turns);setError('');}
    }).catch(failure=>{if(current)setError((failure as Error).message);});
    return ()=>{current=false;};
  },[id,status,count,reload]);

  return <Flex direction="column" gap="2" role="region" aria-label="Run model inputs">
    <Flex justify="between" align="center" gap="2">
      <Text size="2" weight="medium">Prepared model inputs</Text>
      <Button size="1" variant="ghost" color="gray" onClick={()=>setReload(value=>value+1)}>Refresh inputs</Button>
    </Flex>
    <Text size="1" color="gray">Text Tiller prepared for Pi. Pi adds its own session history, system instructions, and tools.</Text>
    {error ? <Text size="2" role="alert" color="red">{error}</Text>
      : !turns?.length && <Text size="2" color="gray">{turns?'No run inputs were recorded.':'Loading prepared inputs…'}</Text>}
    {turns?.slice().reverse().map(turn=><details key={turn.sequence}>
      <Text asChild size="2"><summary>Turn {turn.sequence} · {turn.stage} · {turn.model}</summary></Text>
      <Flex direction="column" gap="2" my="2">
        <Code size="1" style={{whiteSpace:'normal',overflowWrap:'anywhere'}}>{turn.cwd}</Code>
        {turn.truncated&&<Badge color="amber">Showing the first 64 KiB</Badge>}
        <PreparedRunText text={turn.text}/>
      </Flex>
    </details>)}
  </Flex>;
}
