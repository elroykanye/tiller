'use client';

import { useEffect, useState } from 'react';
import { Badge, Button, Flex, ScrollArea, Text } from '@radix-ui/themes';
import { Gauge } from 'lucide-react';
import { Choice, Dialog, request } from './workspace';

type PiMessage = {role:string;text:string;truncated:boolean};
const evidenceFields=[['rule_paths','Rule paths in prompt'],['advertised_skills','Advertised skills'],['read_skills','Skill files read'],
  ['declared_tools','Tools declared in request'],['active_tools','Active Pi tools'],['called_tools','Tools called earlier in the turn'],
  ['completed_tools','Successful tool results'],['failed_tools','Failed tool results']] as const;
type RuleText={path:string;text:string;digest:string;truncated:boolean};
type Observations=Partial<Record<typeof evidenceFields[number][0],string[]>>&{rule_text?:RuleText[];runtime_settings?:Record<string,boolean|number|string|null>};
type PiRequest = {request:number;model?:string;provider?:string;messages:PiMessage[];omitted_messages:number;observations?:Observations};
const roleNames:Record<string,string> = {
  system:'System and tools', user:'User', assistant:'Assistant', toolResult:'Tool result', custom:'Extension message',
};

type CaptureChoice={id:string;label:string};

export function PiContextInspector({id,model,compact,earlier,choices}:{id:string;model:string;compact?:boolean;earlier?:string;choices?:CaptureChoice[]}) {
  const [open,setOpen]=useState(false);
  return <>
    <Button size="1" variant={compact?'ghost':'soft'} color="gray" onClick={()=>setOpen(true)}
      aria-label="Inspect Pi context" title="Inspect Pi context">{compact?<Gauge size={13}/>:'Inspect Pi context'}</Button>
    {open&&<Snapshot key={id} id={id} model={model} earlier={earlier} choices={choices} onClose={()=>setOpen(false)}/>}
  </>;
}

function Snapshot({id,model,onClose,earlier,choices}:{id:string;model:string;onClose:()=>void;earlier?:string;choices?:CaptureChoice[]}) {
  const [snapshots,setSnapshots]=useState<PiRequest[]>();
  const [selected,setSelected]=useState('');
  const alternatives=choices?.filter(choice=>choice.id!==id)??[];
  const [baseline,setBaseline]=useState(earlier??alternatives.at(-1)?.id);
  const [comparison,setComparison]=useState<PiRequest>();
  const [compareProblem,setCompareProblem]=useState('');
  const [comparing,setComparing]=useState(false);
  const [problem,setProblem]=useState('');
  useEffect(()=>{
    let current=true;
    void request<{requests:PiRequest[]}>(`pi-context/${id}`,{}).then(value=>{
      if(current)setSnapshots(value.requests);
    }).catch(error=>{if(current)setProblem((error as Error).message);});
    return ()=>{current=false;};
  },[id]);
  const snapshot=snapshots?.find(value=>String(value.request)===selected)??snapshots?.at(-1);
  async function compare(){
    if(comparing)return;
    setComparing(true);setCompareProblem('');setComparison(undefined);
    try{
      const previous=baseline
        ?(await request<{requests:PiRequest[]}>(`pi-context/${baseline}`,{})).requests.at(-1)
        :snapshots?.findLast(value=>value.request<(snapshot?.request??0));
      if(previous)setComparison(previous);
      else setCompareProblem('There is no earlier retained capture for this request.');
    }catch(error){setCompareProblem((error as Error).message);}
    finally{setComparing(false);}
  }
  const missingRequests=snapshots?.length&&snapshots.at(-1)!.request-snapshots.length;
  const previousRules=new Map(comparison?.observations?.rule_text?.map(rule=>[rule.path,rule]));
  const changedRules=(snapshot?.observations?.rule_text??[]).flatMap(rule=>{
    const previous=previousRules.get(rule.path);
    return previous&&previous.digest!==rule.digest?[{before:previous,after:rule}]:[];
  });
  return <Dialog title="Pi request context" subtitle={model} maxWidth="780px" onClose={onClose}>
    <Flex direction="column" gap="2" role="region" aria-label="Pi assembled request">
      <Text size="2" color="gray">Pi’s assembled messages and tools before provider conversion. Image bytes, reasoning blocks, and provider transport fields are omitted.</Text>
      {problem?<Text size="2" role="alert" color="red">{problem}</Text>
        : !snapshot&&<Text size="2" color="gray">{snapshots?'No assembled request was retained.':'Loading Pi context…'}</Text>}
      {snapshot&&<>
        <Flex justify="between" gap="2" align="center" wrap="wrap">
          <Choice label="Pi request number" value={String(snapshot.request)} items={snapshots!.map(value=>[String(value.request),`Request ${value.request}`])} onChange={value=>{setSelected(value);setComparison(undefined);setCompareProblem('');}}/>
          {snapshot.model&&<Badge color="gray">{snapshot.model}</Badge>}
          {Boolean(missingRequests)&&<Text size="1" color="gray">{missingRequests} middle requests omitted</Text>}
          {snapshot.omitted_messages>0&&<Badge color="amber">{snapshot.omitted_messages} older messages omitted</Badge>}
        </Flex>
        {snapshot.observations&&<Flex gap="2" wrap="wrap">
          {evidenceFields.map(([key,label])=>{
            const values=snapshot.observations?.[key];
            if(!values)return null;
            return <details key={key}><Text size="1" asChild><summary>{label} ({values.length})</summary></Text>
              {values.map(value=><Text as="div" key={value} size="1" style={{overflowWrap:'anywhere'}}>{value}</Text>)}
            </details>;
          })}
        </Flex>}
        {snapshot.observations?.runtime_settings&&<details><summary>Runtime settings for this request</summary>
          {Object.entries(snapshot.observations.runtime_settings).map(([key,value])=><Text as="div" size="1" key={key}>{key.replaceAll('_',' ')} · {String(value??'Provider default')}</Text>)}
        </details>}
        {!!snapshot.observations?.rule_text?.length&&<details>
          <Text size="2" asChild><summary>Instruction text in this request</summary></Text>
          <Flex direction="column" gap="2" mt="2">
            {snapshot.observations.rule_text.map(rule=><details key={rule.path}>
              <Text size="1" asChild><summary style={{overflowWrap:'anywhere'}}>{rule.path}</summary></Text>
              <RuleExcerpt rule={rule}/>
            </details>)}
          </Flex>
        </details>}
        {(baseline||snapshots!.length>1)&&<Flex gap="2" align="start" direction="column">
          {alternatives.length>0&&baseline&&<Choice label="Compare against chat reply" value={baseline} items={alternatives.map(choice=>[choice.id,choice.label])}
            onChange={value=>{setBaseline(value);setComparison(undefined);setCompareProblem('');}} disabled={comparing}/>}
          <Button size="1" variant="soft" color="gray" disabled={comparing} onClick={()=>void compare()}>
            {baseline?(baseline===earlier?'Compare with previous turn':'Compare with selected turn'):'Compare with previous request'}
          </Button>
          {compareProblem&&<Text size="1" role="alert" color="red">{compareProblem}</Text>}
          {comparison&&<Flex gap="1" direction="column" aria-label="Pi request comparison">
            <Text size="2">{comparison.model||'Previous model'} → {snapshot.model||'Current model'}</Text>
            <Text size="1" color="gray">{comparison.messages.length} → {snapshot.messages.length} retained messages</Text>
            {comparison.observations?.runtime_settings&&snapshot.observations?.runtime_settings&&
              Object.entries(snapshot.observations.runtime_settings).filter(([key,value])=>comparison.observations?.runtime_settings?.[key]!==value)
                .map(([key,value])=><Text size="1" key={key}>{key.replaceAll('_',' ')} · {String(comparison.observations?.runtime_settings?.[key]??'Provider default')} → {String(value??'Provider default')}</Text>)}
            {evidenceFields.map(([key,label])=>{
              const before=comparison.observations?.[key];
              const after=snapshot.observations?.[key];
              if(!before||!after)return null;
              const added=after.filter(value=>!before.includes(value));
              const removed=before.filter(value=>!after.includes(value));
              if(!added.length&&!removed.length)return null;
              return <Flex key={key} gap="1" direction="column">
                <Text size="1" weight="medium">{label}</Text>
                {added.map(value=><Text size="1" color="green" key={value} style={{overflowWrap:'anywhere'}}>Added {value}</Text>)}
                {removed.map(value=><Text size="1" color="amber" key={value} style={{overflowWrap:'anywhere'}}>Removed {value}</Text>)}
              </Flex>;
            })}
            {changedRules.map(({before,after})=><details key={after.path}>
              <Text size="1" asChild><summary style={{overflowWrap:'anywhere'}}>Instruction text changed in {after.path}</summary></Text>
              <Text as="div" size="1" weight="medium">Previous request</Text>
              <RuleExcerpt rule={before}/>
              <Text as="div" size="1" weight="medium">Selected request</Text>
              <RuleExcerpt rule={after}/>
            </details>)}
          </Flex>}
        </Flex>}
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

function RuleExcerpt({rule}:{rule:RuleText}){
  return <Flex direction="column" gap="1" py="1">
    {rule.text&&<pre style={{margin:0,whiteSpace:'pre-wrap',overflowWrap:'anywhere',fontSize:12}}>{rule.text}</pre>}
    {rule.truncated&&<Text size="1" color="gray">{rule.text?'Excerpt truncated':'Only the instruction digest was retained.'}</Text>}
  </Flex>;
}
