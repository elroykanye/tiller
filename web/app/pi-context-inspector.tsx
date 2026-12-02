'use client';

import { useEffect, useState } from 'react';
import { Badge, Button, Flex, ScrollArea, Text } from '@radix-ui/themes';
import { Gauge } from 'lucide-react';
import { Choice, Dialog, request } from './workspace';

type PiMessage = {role:string;text:string;truncated:boolean};
type PiRequest = {request:number;model?:string;provider?:string;messages:PiMessage[];omitted_messages:number};
const roleNames:Record<string,string> = {
  system:'System and tools', user:'User', assistant:'Assistant', toolResult:'Tool result', custom:'Extension message',
};

export function PiContextInspector({id,model,compact}:{id:string;model:string;compact?:boolean}) {
  const [open,setOpen]=useState(false);
  return <>
    <Button size="1" variant={compact?'ghost':'soft'} color="gray" onClick={()=>setOpen(true)}
      aria-label="Inspect Pi context" title="Inspect Pi context">{compact?<Gauge size={13}/>:'Inspect Pi context'}</Button>
    {open&&<Snapshot key={id} id={id} model={model} onClose={()=>setOpen(false)}/>}
  </>;
}

function Snapshot({id,model,onClose}:{id:string;model:string;onClose:()=>void}) {
  const [snapshots,setSnapshots]=useState<PiRequest[]>();
  const [selected,setSelected]=useState('');
  const [problem,setProblem]=useState('');
  useEffect(()=>{
    let current=true;
    void request<{requests:PiRequest[]}>(`pi-context/${id}`,{}).then(value=>{
      if(current)setSnapshots(value.requests);
    }).catch(error=>{if(current)setProblem((error as Error).message);});
    return ()=>{current=false;};
  },[id]);
  const snapshot=snapshots?.find(value=>String(value.request)===selected)??snapshots?.at(-1);
  const missingRequests=snapshots?.length&&snapshots.at(-1)!.request-snapshots.length;
  return <Dialog title="Pi request context" subtitle={model} maxWidth="780px" onClose={onClose}>
    <Flex direction="column" gap="2" role="region" aria-label="Pi assembled request">
      <Text size="2" color="gray">Pi’s assembled messages and tools before provider conversion. Image bytes, reasoning blocks, and provider transport fields are omitted.</Text>
      {problem?<Text size="2" role="alert" color="red">{problem}</Text>
        : !snapshot&&<Text size="2" color="gray">{snapshots?'No assembled request was retained.':'Loading Pi context…'}</Text>}
      {snapshot&&<>
        <Flex justify="between" gap="2" align="center" wrap="wrap">
          <Choice label="Pi request number" value={String(snapshot.request)} items={snapshots!.map(value=>[String(value.request),`Request ${value.request}`])} onChange={setSelected}/>
          {snapshot.model&&<Badge color="gray">{snapshot.model}</Badge>}
          {Boolean(missingRequests)&&<Text size="1" color="gray">{missingRequests} middle requests omitted</Text>}
          {snapshot.omitted_messages>0&&<Badge color="amber">{snapshot.omitted_messages} older messages omitted</Badge>}
        </Flex>
        <ScrollArea style={{maxHeight:'min(52vh, 550px)',border:'1px solid var(--gray-a6)',borderRadius:'var(--radius-2)'}}>
          <Flex direction="column" gap="3" p="2">
            {snapshot.messages.map((message,index)=><Flex key={index} direction="column" gap="1">
              <Flex align="center" gap="2">
                <Text size="2" weight="medium">{roleNames[message.role]??'Other message'}</Text>
                {message.truncated&&<Badge color="amber">Truncated</Badge>}
              </Flex>
              <pre style={{margin:0,whiteSpace:'pre-wrap',overflowWrap:'anywhere',fontSize:12}}>{message.text}</pre>
            </Flex>)}
          </Flex>
        </ScrollArea>
      </>}
    </Flex>
  </Dialog>;
}
