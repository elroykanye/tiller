'use client';
import {useState,useEffect} from 'react';
import {Button,Flex,Text,TextField} from '@radix-ui/themes';
import {Choice,request} from './workspace';
type Config={access:{context:string;namespace:string;enabled:boolean}|null;installed:boolean};
export function ProjectCluster({project}:{project:string}){
 const url='projects/'+project+'/cluster';
 const [config,setConfig]=useState<Config>(),[context,setContext]=useState(''),[ns,setNs]=useState('default'),[resource,setResource]=useState('pods'),[busy,setBusy]=useState(false),[error,setError]=useState(''),[rows,setRows]=useState<{name:string;created:string}[]>(),[at,setAt]=useState(0);
 useEffect(()=>{const c=new AbortController();request<Config>(url,{action:'status'},undefined,c.signal).then(r=>{if(c.signal.aborted)return;setConfig(r);setContext(r.access?.context||'');setNs(r.access?.namespace||'default')}).catch(e=>{if(!c.signal.aborted)setError(e.message)});return()=>c.abort()},[url]);
 async function configure(enabled:boolean){setBusy(true);setError('');try{setConfig(await request<Config>(url,{action:'configure',enabled,context,namespace:ns}));setRows(undefined)}catch(e){setError((e as Error).message)}finally{setBusy(false)}}
 async function read(){setBusy(true);setError('');try{const r=await request<{observed_at:number;rows:{name:string;created:string}[]}>(url,{action:'list',resource});setRows(r.rows);setAt(r.observed_at)}catch(e){setError((e as Error).message)}finally{setBusy(false)}}
 return <details><summary>Kubernetes · project access</summary><Flex direction="column" gap="2" p="2">
 <Text size="2">Allow project sessions to read resource names and creation times in one namespace using your kubeconfig.</Text>
 {config&&!config.installed&&<Text color="amber" size="2">kubectl is unavailable on this computer.</Text>}
 <Flex gap="2"><TextField.Root aria-label="Cluster context" placeholder="Kubeconfig context" value={context} onChange={e=>setContext(e.target.value)}/><TextField.Root aria-label="Namespace" value={ns} onChange={e=>setNs(e.target.value)}/></Flex>
 <Flex gap="2"><Button size="1" disabled={busy||!context||!ns} onClick={()=>configure(true)}>Allow project reads</Button>
 {config?.access?.enabled&&<Button variant="ghost" size="1" disabled={busy} onClick={()=>configure(false)}>Revoke access</Button>}</Flex>
 {config?.access?.enabled&&<><Text size="1">{config.access.context} / {config.access.namespace}</Text><Flex gap="2"><Choice label="Kubernetes resource" value={resource} items={['pods','services','deployments','statefulsets','jobs','cronjobs'].map(s=>[s,s] as const)} onChange={s=>{setResource(s);setRows(undefined)}}/><Button disabled={busy} size="1" onClick={read}>Read inventory</Button></Flex></>}
 {rows&&<><Text size="1">{rows.length} resources · {new Date(at).toLocaleString()}</Text>{rows.map(r=><Text size="2" key={r.name}>{r.name} · {r.created}</Text>)}</>}
 {error&&<Text color="red" role="alert">{error}</Text>}</Flex></details>
}
