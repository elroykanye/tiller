'use client';
import {useEffect,useRef,useState} from 'react';
import {Button,Flex,Text} from '@radix-ui/themes';
import {request} from './workspace';

type ActionRow={id:string;title:string;detail:string};
export function GitHubActions({project}:{project:string}){
  const [rows,setRows]=useState<ActionRow[]>([]),[trail,setTrail]=useState<string[]>([]);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const active=useRef<AbortController|null>(null);
  useEffect(()=>()=>active.current?.abort(),[]);
  async function load(next:string[]){
    active.current?.abort();
    const controller=new AbortController();
    active.current=controller;setBusy(true);setError('');
    try{
      const data=await request<{entries:ActionRow[]}>('integrations/github',{action:'list',project_id:project,channel:next.at(-1)},undefined,controller.signal);
      if(!controller.signal.aborted){setRows(data.entries);setTrail(next)}
    }catch(e){if(!controller.signal.aborted)setError((e as Error).message)}
    finally{if(!controller.signal.aborted)setBusy(false)}
  }
  const log=trail.at(-1)?.startsWith('log/');
  return <details><summary>GitHub Actions</summary><Flex direction="column" gap="2" py="2">
    <Flex gap="2"><Button variant="soft" size="1" disabled={busy} onClick={()=>void load(['runs'])}>Load workflow runs</Button>
    {trail.length>1&&<Button size="1" variant="ghost" disabled={busy} onClick={()=>void load(trail.slice(0,-1))}>Back</Button>}</Flex>
    {rows.map(row=><div key={row.id}><Text size="2" weight="medium">{row.title}</Text>
      {log?<pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:320,overflowY:'auto'}}>{row.detail}</pre>:<Flex align="center" gap="2" wrap="wrap"><Text size="1">{row.detail}</Text>
      <Button size="1" variant="ghost" disabled={busy} onClick={()=>void load([...trail,(trail.length===1?'jobs/':'log/')+row.id])}>{trail.length===1?'View jobs':'Read step log'}</Button></Flex>}</div>)}
    {trail.length>0&&!rows.length&&<Text size="2">No entries returned.</Text>}
    {error&&<Text color="red" role="alert">{error}</Text>}
  </Flex></details>;
}
