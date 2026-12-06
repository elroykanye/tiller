'use client';

import {useEffect,useRef,useState} from 'react';
import {Button,Flex,Table,Text,TextField} from '@radix-ui/themes';
import {Choice,request} from './workspace';

type Snapshot = {kind:'api';routes:{path:string;method:string;summary:string}[]} |
  {kind:'database';tables:string[];columns?:string[];rows?:(string|number|null)[][]};

export function ProjectInspector({project}:{project:string}) {
  const [path,setPath]=useState(''),[table,setTable]=useState(''),[filter,setFilter]=useState('');
  const [snapshot,setSnapshot]=useState<Snapshot>(),[problem,setProblem]=useState(''),[busy,setBusy]=useState(false);
  const active=useRef<AbortController|null>(null);
  useEffect(()=>()=>active.current?.abort(),[]);
  async function inspect(name?:string){
    active.current?.abort();
    const controller=new AbortController();
    active.current=controller;setProblem('');setBusy(true);
    try{
      const result=await request<Snapshot>('projects/'+project+'/inspect',{path:path.trim(),table:name},undefined,controller.signal);
      if(!controller.signal.aborted){setSnapshot(result);setTable(name||'')}
    }catch(e){if(!controller.signal.aborted){setProblem((e as Error).message);setSnapshot(undefined)}}
    finally{if(!controller.signal.aborted)setBusy(false)}
  }
  return <details><summary>API and database explorer</summary><Flex direction="column" gap="2" py="2">
    <form onSubmit={e=>{e.preventDefault();void inspect()}}><Flex gap="2">
      <TextField.Root aria-label="Project API or database path" placeholder="openapi.json or snapshot.db" value={path} onChange={e=>{
        active.current?.abort();setBusy(false);setProblem('');setPath(e.target.value);setSnapshot(undefined);setFilter('');setTable('');
      }}/>
      <Button size="1" disabled={busy||!path.trim()}>Inspect</Button>
    </Flex></form>
    {problem&&<Text role="alert">{problem}</Text>}
    {snapshot?.kind==='api'&&<><TextField.Root aria-label="Filter API operations" value={filter} onChange={e=>setFilter(e.target.value)} placeholder="Method, path or summary"/>
      {snapshot.routes.filter(r=>[r.method,r.path,r.summary].join(' ').toLowerCase().includes(filter.toLowerCase())).map(r=><Text size="2" key={r.method+r.path}><strong>{r.method}</strong> {r.path} · {r.summary}</Text>)}</>}
    {snapshot?.kind==='database'&&(snapshot.tables.length?<><Choice label="Database table" value={String(table?snapshot.tables.indexOf(table):-1)} items={[['-1','Choose table'],...snapshot.tables.map((v,i):[string,string]=>[String(i),v])]} onChange={v=>{if(Number(v)>=0)void inspect(snapshot.tables[Number(v)])}}/>
      {snapshot.columns&&<div style={{overflow:'auto',maxHeight:320}}><Table.Root><Table.Header><Table.Row>{snapshot.columns.map(c=><Table.ColumnHeaderCell key={c}>{c}</Table.ColumnHeaderCell>)}</Table.Row></Table.Header>
        <Table.Body>{snapshot.rows?.map((row,index)=><Table.Row key={index}>{row.map((cell,i)=><Table.Cell key={i}>{String(cell??'NULL')}</Table.Cell>)}</Table.Row>)}</Table.Body></Table.Root></div>}</>:<Text>No tables in this snapshot.</Text>)}
  </Flex></details>;
}
