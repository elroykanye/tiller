'use client';
import {useEffect,useState} from 'react';
import {Button,Flex,Text,TextField} from '@radix-ui/themes';
import {Choice,request} from './workspace';
type Watch={target?:string;id:string;number:number;repository:string;kind:string;outcome?:string;observed?:number;next:number;source_at?:string;problem?:string};
export function GitHubWatches({chat}:{chat:string}){
 const url='chats/'+chat+'/watchers';
 const [items,setItems]=useState<Watch[]>([]),[kind,setKind]=useState('review'),[number,setNumber]=useState(''),[target,setTarget]=useState(''),[minutes,setMinutes]=useState(60),[busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{const c=new AbortController();let timer:ReturnType<typeof setTimeout>;async function load(){try{const r=await request<{watches:Watch[]}>(url,{action:'list'},undefined,c.signal);if(!c.signal.aborted)setItems(r.watches)}catch(e){if(!c.signal.aborted)setError((e as Error).message)}finally{if(!c.signal.aborted)timer=setTimeout(load,5000)}}void load();return()=>{c.abort();clearTimeout(timer)}},[url]);
 async function act(data:object){setBusy(true);setError('');try{setItems((await request<{watches:Watch[]}>(url,data)).watches)}catch(e){setError((e as Error).message)}finally{setBusy(false)}}
 return <details><summary>Repository and bucket watches</summary><Flex direction="column" gap="2" p="2">
 <Choice label="Watch event" value={kind} onChange={setKind} items={[[ 'review','New pull request review'],['workflow','Workflow run finished'],['dev_version','Package version on dev'],['s3','S3 object appeared']]}/>
 <Flex gap="2">{['s3','dev_version'].includes(kind)?<label>{kind==='s3'?'S3 object address':'package.json version'}<TextField.Root placeholder={kind==='s3'?'s3://bucket/path':'1.2.3'} value={target} onChange={e=>setTarget(e.target.value)}/></label>:<label>{kind==='review'?'PR number':'Workflow run ID'}<TextField.Root min="1" type="number" value={number} onChange={e=>setNumber(e.target.value)}/></label>}
 <label>Timeout (minutes)<TextField.Root type="number" min="1" max="1440" value={minutes} onChange={e=>setMinutes(Number(e.target.value))}/></label></Flex>
 <Button size="1" disabled={busy||(!number&&['review','workflow'].includes(kind))||(!target&&['s3','dev_version'].includes(kind))} onClick={()=>act({action:'start',kind,target:['s3','dev_version'].includes(kind)?target.trim():'',number:Number(number),timeout_minutes:minutes,poll_seconds:60})}>Watch in this chat</Button>
 {items.map(w=><Flex direction="column" gap="1" key={w.id}><Text size="2">{w.repository} {w.target||'#'+w.number} · {w.outcome||'Watching'}</Text><Text size="1">{w.source_at&&'Source '+w.source_at+' · '}{w.observed&&'Observed '+new Date(w.observed).toLocaleString()}{w.problem&&' · '+w.problem}</Text>{!w.outcome&&<Button variant="ghost" size="1" disabled={busy} onClick={()=>act({action:'stop',id:w.id})}>Stop watch</Button>}</Flex>)}
 {error&&<Text role="alert" color="red">{error}</Text>}</Flex></details>
}
