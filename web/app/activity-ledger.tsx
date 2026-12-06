'use client';
import {memo, useCallback, useEffect, useRef, useState} from 'react';
import {Button, Flex, Text, TextField} from '@radix-ui/themes';
import {useVirtualizer} from '@tanstack/react-virtual';
import {request} from './workspace';
type Entry = {offset:number; at:number; entity:string; id:string; action:string; chat?:string; fields?:string[]};
type Page = {entries:Entry[]; before:number|null;pending:{at:number;title:string;chat:string;question:string}[];deadlines:{project:string;worker:{name:string;assignment:string;deadline:string}}[]};

export function ActivityLedger({project,onEntry}:{project?:string;onEntry?:(kind:"chat"|"run",id:string)=>void}={}) {
  const [query,setQuery]=useState(''),[filter,setFilter]=useState('');
  const route='activity?'+new URLSearchParams({...project&&{project},...filter&&{q:filter}})+'&';
  return <Flex direction="column" gap="2">
    <form onSubmit={event=>{event.preventDefault();setFilter(query.trim());}}><Flex gap="2"><TextField.Root aria-label="Search activity records" placeholder="Event type, ticket, chat or run ID" value={query} onChange={event=>setQuery(event.target.value)}/><Button size="1">Search</Button></Flex></form>
    <LedgerPages key={route} route={route} onEntry={onEntry}/>
  </Flex>;
}

function LedgerPages({route,onEntry}:{route:string;onEntry?:(kind:'chat'|'run',id:string)=>void}) {
  const viewport=useRef<HTMLDivElement>(null);
  const [data,setData]=useState<Page>(), [error,setError]=useState('');
  const [before,setBefore]=useState<number|null>(null), [page,setPage]=useState(0);
  const [loading,setLoading]=useState(false);
  const entries=data?.entries;
  const keyAt=useCallback((index:number)=>entries![index].offset,[entries]);
  const list=useVirtualizer({
    count:data?.entries.length??0,getScrollElement:()=>viewport.current,
    estimateSize:()=>42,overscan:8,getItemKey:keyAt,
  });
  useEffect(()=>{
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const result=await request<Page>(route+(before===null?'':'before='+before),undefined,undefined,controller.signal);
        if(!controller.signal.aborted){
          setData(previous=>before===null || !previous ? result :
            {...result,entries:[...previous.entries,...result.entries.filter(r=>r.offset<before)]});
          setError('');
        }
      } catch(e){if(!controller.signal.aborted)setError((e as Error).message);}
      finally{if(!controller.signal.aborted)setLoading(false);if(before===null && !controller.signal.aborted)timer=setTimeout(load,5000);}
    }
    setLoading(true);
    void load();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[route,before,page]);

  return <Flex direction="column" gap="2">
    <Text weight="medium">Waiting on you · {data?.pending.length??'…'}</Text>
    {data?.pending.map(d=><Flex gap="2" key={d.chat}><Text size="2">{d.title} · {d.question}</Text>{onEntry&&<Button size="1" variant="ghost" onClick={()=>onEntry('chat',d.chat)}>Open chat</Button>}</Flex>)}
    <Text weight="medium">Worker deadlines · {data?.deadlines.length??'…'}</Text>
    {data?.deadlines.map(({project,worker})=><Text size="2" key={project+worker.name}>{worker.deadline} · {project} · {worker.name} · {worker.assignment}</Text>)}
    <Flex gap="2"><Button size="1" variant="soft" onClick={()=>{viewport.current?.scrollTo(0,0);setBefore(null);setPage(p=>p+1);}}>Latest activity</Button>
      {data?.before!=null&&<Button size="1" variant="soft" disabled={loading} onClick={()=>setBefore(data.before)}>Older activity</Button>}</Flex>
    {!!data?.entries.length&&<div ref={viewport} role="region" data-loaded-entries={data.entries.length} aria-label="Activity records" tabIndex={0}
      style={{height:'min(42vh, 360px)',overflowY:'auto'}} onScroll={e=>{
        const el=e.currentTarget;
        if(!error && !loading && data.before!=null && el.scrollTop>0 && el.scrollHeight-el.scrollTop-el.clientHeight<180)setBefore(data.before);
      }}>
      <div style={{height:list.getTotalSize(),position:'relative'}}>{list.getVirtualItems().map(item=>{
        const row=data.entries[item.index];
        return <div key={item.key} ref={list.measureElement} data-index={item.index}
          style={{position:'absolute',top:0,width:'100%',transform:'translateY('+item.start+'px)',overflowWrap:'anywhere',paddingBlock:4}}>
          <LedgerRow row={row} onEntry={onEntry}/>
        </div>;
      })}</div>
    </div>}
    {data?.entries.length===0 && <Text size="2">No activity recorded yet.</Text>}
    {error && <Text color="red" role="alert">{error}</Text>}
  </Flex>;
}

// Virtual scrolling repositions existing rows every frame. Format dates and
// build the row controls only when the underlying record changes.
const LedgerRow=memo(function LedgerRow({row,onEntry}:{row:Entry;onEntry?:(kind:'chat'|'run',id:string)=>void}){
  const time=new Date(row.at);
  const local=time.toLocaleString();
  return <><Text size="2"><time title={local+' · '+time.toISOString()}>{local}</time> · {row.entity} · {row.id?.slice(0,8)||'Workspace'} · {row.action}{row.fields?.length?' · '+row.fields.join(', '):''} </Text>
          {onEntry&&row.entity==='runs'?<Button size="1" variant="ghost" onClick={()=>onEntry('run',row.id)}>Run evidence</Button>:onEntry&&row.chat?<Button size="1" variant="ghost" onClick={()=>onEntry('chat',row.chat!)}>Chat history</Button>:null}</>;
});
