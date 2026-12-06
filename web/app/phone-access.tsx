'use client';
import {useEffect,useState} from 'react';
import {Button,Flex,Text,TextField} from '@radix-ui/themes';
import {request} from './workspace';
type Status={enabled:boolean;paired?:boolean;url?:string;code?:string;expires?:number};
export function PhoneAccess(){
 const [s,setStatus]=useState<Status>(),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 useEffect(()=>{const c=new AbortController();let timer:ReturnType<typeof setTimeout>;
 async function load(){try{const r=await request<Status>('phone',{action:'status'},undefined,c.signal);if(!c.signal.aborted)setStatus(r)}catch(e){if(!c.signal.aborted)setError((e as Error).message)}finally{if(!c.signal.aborted)timer=setTimeout(load,5000)}}void load();return()=>{c.abort();clearTimeout(timer)}},[]);
 async function act(action:string){setBusy(true);setError('');try{setStatus(await request<Status>('phone',{action}))}catch(e){setError((e as Error).message)}finally{setBusy(false)}}
 return <details><summary>Phone access{ s?.enabled?' · On':''}</summary><Flex direction="column" align="start" gap="2" p="2"><Text size="2">Connect your phone and computer to the same Tailscale network. A paired phone can read chats and send messages.</Text>
 {s?.enabled?<><Text size="2">{s.paired?'Phone paired':s.code?'Waiting for your phone':'Pairing link expired'}</Text>
 {s.code&&<><label>One-time pairing link<TextField.Root readOnly value={s.url+'/#'+s.code} onFocus={e=>e.target.select()}/></label><Text size="1">Expires {new Date(s.expires!).toLocaleTimeString()}</Text></>}
 <Flex gap="2"><Button size="1" variant="soft" disabled={busy} onClick={()=>act('pair')}>Replace pairing</Button><Button size="1" color="red" variant="soft" disabled={busy} onClick={()=>act('disable')}>Disconnect and turn off</Button></Flex></>:<Button size="1" variant="soft" disabled={!s||busy} onClick={()=>act('enable')}>Turn on phone access</Button>}
 {error&&<Text color="red" role="alert">{error}</Text>}</Flex></details>
}
