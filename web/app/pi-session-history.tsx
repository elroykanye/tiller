'use client';

import { useEffect, useState } from 'react';
import { Badge, Button, Flex, ScrollArea, Text, TextField } from '@radix-ui/themes';
import { GitFork, Tag } from 'lucide-react';
import { Dialog, request, type Chat } from './workspace';
import { FormattedMarkdown } from './markdown';

type Entry={id:string;parent:string|null;kind:string;role?:string;label?:string;text?:string;when?:string;model?:string;tokens_before?:number};
type Usage={input:number;output:number;cacheRead:number;cacheWrite:number};
type Compaction={id:string;summary:string;tokens_before?:number;first_kept_entry:string;usage?:Usage;system_instructions?:string;
  retained_count:number;retained_offset:number;retained:{id:string;role:string;speaker?:string;tool?:string;text?:string}[]};
type Snapshot={rows:Entry[];leaf?:string;truncated:boolean;
  cache?:{refreshes:number;usage:Usage;replies_with_cache_reads?:number;miss_count?:number;missed_tokens?:number};compaction?:Compaction};

export function PiSessionHistory({chat,onClose,onFork}:{chat:Chat;onClose:()=>void;onFork:(chat:Chat)=>void}) {
  const [history,setHistory]=useState<Snapshot>();
  const [problem,setProblem]=useState('');
  const [busy,setBusy]=useState(false);
  const [revision,setRevision]=useState(0);
  const [selected,setSelected]=useState<Entry>();
  const [label,setLabel]=useState('');
  const [filter,setFilter]=useState('');
  const [retainedOffset,setRetainedOffset]=useState(0);
  const endpoint=`chats/${chat.id}/context/history`;
  useEffect(()=>{
    const cancel=new AbortController();
    void request<Snapshot>(endpoint,{action:'tree',retained_offset:retainedOffset},undefined,cancel.signal)
      .then(value=>{if(!cancel.signal.aborted)setHistory(value);})
      .catch(error=>{if(!cancel.signal.aborted)setProblem((error as Error).message);});
    return ()=>cancel.abort();
  },[endpoint,revision,retainedOffset]);
  async function act(action:object){
    setBusy(true);setProblem('');
    try{
      const result=await request<{chat?:Chat}>(endpoint,action);
      if(result.chat){onFork(result.chat);return;}
      setSelected(undefined);setRevision(previous=>previous+1);
    }catch(error){setProblem((error as Error).message);}
    finally{setBusy(false);}
  }
  const query=filter.trim().toLowerCase();
  const rows=history?.rows.filter(row=>!query||[row.kind,row.role,row.label,row.text,row.model].some(value=>value?.toLowerCase().includes(query)));
  const cache=history?.cache;
  const compaction=history?.compaction;
  return <Dialog title="Pi session history" subtitle={chat.title} maxWidth="770px" onClose={onClose}>
    <Flex direction="column" gap="3">
      <Flex gap="2" wrap="wrap" align="center" justify="between">
        <TextField.Root aria-label="Filter Pi session history" placeholder="Filter labels, events, or text" value={filter} onChange={event=>setFilter(event.target.value)}/>
        <Button type="button" size="1" variant="soft" color="gray" onClick={()=>{setProblem('');setRevision(previous=>previous+1);}}>Refresh history</Button>
      </Flex>
      {problem&&<Text role="alert" color="red" size="2">{problem}</Text>}
      {!history&&!problem&&<Text size="2" color="gray">Opening Pi’s stored history…</Text>}
      {cache&&<details>
        <summary><Text size="2">Prompt cache for this branch</Text></summary>
        <Flex direction="column" gap="1" mt="2">
          <Text size="1" color="gray">{cache.refreshes.toLocaleString()} completed refreshes · {cache.usage.cacheRead.toLocaleString()} cache-read tokens · {cache.usage.cacheWrite.toLocaleString()} cache-write tokens</Text>
          <Text size="1" color="gray">{(cache.replies_with_cache_reads??0).toLocaleString()} model responses with cache reads · {(cache.miss_count??0).toLocaleString()} cache misses estimated by Pi</Text>
          {!!cache.missed_tokens&&<Text size="1" color="gray">Pi estimates {cache.missed_tokens.toLocaleString()} prompt tokens were billed again.</Text>}
        </Flex>
      </details>}
      {history?.truncated&&<Text size="1" color="gray">Showing the latest Pi entries.</Text>}
      {selected&&<Flex gap="2" align="center" wrap="wrap">
        <TextField.Root aria-label="Checkpoint label" placeholder="Name this checkpoint" value={label} maxLength={160} onChange={event=>setLabel(event.target.value)} autoFocus/>
        <Button type="button" size="2" disabled={busy} onClick={()=>void act({action:'label',entry:selected.id,label})}>Save label</Button>
        <Button type="button" size="2" variant="ghost" color="gray" onClick={()=>setSelected(undefined)}>Cancel</Button>
      </Flex>}
      <ScrollArea style={{maxHeight:'50vh'}}><Flex direction="column" gap="2" p="1">
        {compaction&&!query&&<Flex direction="column" gap="2" className="tiller-session-record" role="region" aria-label="Current compaction checkpoint">
          <Flex align="center" gap="2" wrap="wrap">
            <Text size="2" weight="medium">Current compaction checkpoint</Text>
            {compaction.tokens_before!=null&&<Badge color="gray">{compaction.tokens_before.toLocaleString()} context tokens before</Badge>}
          </Flex>
          {compaction.usage&&<Text size="1" color="gray">
            Summary usage · {compaction.usage.input.toLocaleString()} input · {compaction.usage.output.toLocaleString()} output
            {!!compaction.usage.cacheRead&&` · ${compaction.usage.cacheRead.toLocaleString()} cache read`}
            {!!compaction.usage.cacheWrite&&` · ${compaction.usage.cacheWrite.toLocaleString()} cache write`}
          </Text>}
          <FormattedMarkdown text={compaction.summary} size={13}/>
          {compaction.system_instructions&&<details key={`${compaction.id}-system`}>
            <summary><Text size="2">Preserved system instructions</Text></summary>
            <Text as="div" mt="2" size="2" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{compaction.system_instructions}</Text>
          </details>}
          <details key={compaction.id}>
            <summary><Text size="2">Retained messages ({compaction.retained_count})</Text></summary>
            <Flex direction="column" gap="2" mt="2">
              {compaction.retained.map(message=><Flex key={message.id} direction="column" gap="1" className="tiller-session-record">
                <Text size="1" weight="medium">{message.speaker||message.tool||(message.role==='toolResult'?'Tool result':message.role)}</Text>
                {message.text&&<Text size="2" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{message.text}</Text>}
              </Flex>)}
              {compaction.retained_count>compaction.retained.length&&<Flex align="center" justify="between" gap="2" wrap="wrap">
                <Text size="1" color="gray">{compaction.retained_offset+1}–{compaction.retained_offset+compaction.retained.length} of {compaction.retained_count}</Text>
                <Flex gap="2">
                  <Button size="1" variant="soft" disabled={compaction.retained_offset===0} onClick={()=>setRetainedOffset(Math.max(0,compaction.retained_offset-24))}>Previous</Button>
                  <Button size="1" variant="soft" disabled={compaction.retained_offset+compaction.retained.length>=compaction.retained_count} onClick={()=>setRetainedOffset(compaction.retained_offset+compaction.retained.length)}>Next</Button>
                </Flex>
              </Flex>}
            </Flex>
          </details>
        </Flex>}
        {rows?.toReversed().map(row=><Flex direction="column" gap="1" key={row.id} className="tiller-session-record">
          <Flex gap="2" justify="between" align="center" wrap="wrap">
            <Flex gap="2" align="center" wrap="wrap"><Text size="2" weight="medium">{row.role||row.kind.replaceAll('_',' ')}</Text>
              {row.id===history?.leaf&&<Badge color="green">Current</Badge>}
              {row.label&&<Badge>{row.label}</Badge>}
              {row.model&&<Text size="1" color="gray">{row.model}</Text>}
            </Flex>
            <Flex gap="2">
              <Button type="button" size="1" variant="ghost" color="gray" aria-label={`Label Pi entry ${row.id}`} disabled={busy||chat.busy||chat.archived}
                onClick={()=>{setSelected(row);setLabel(row.label||'');}}><Tag size={13}/></Button>
              <Button type="button" size="1" variant="soft" disabled={busy||chat.busy||chat.archived}
                onClick={()=>void act({action:'fork',entry:row.id})}><GitFork size={13}/> Fork here</Button>
            </Flex>
          </Flex>
          {row.text&&(query||row.id!==compaction?.id)&&(row.kind==='compaction'||row.kind==='branch_summary'
            ? <FormattedMarkdown text={row.text} size={13}/>
            : <Text size="2" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{row.text}</Text>)}
          <Text size="1" color="gray">{row.id}{row.parent&&` · Parent ${row.parent}`}{row.tokens_before!==undefined&&` · ${row.tokens_before.toLocaleString()} tokens before compaction`}</Text>
        </Flex>)}
      </Flex></ScrollArea>
    </Flex>
  </Dialog>;
}
