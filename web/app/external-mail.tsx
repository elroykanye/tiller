'use client';
import {useEffect,useState} from 'react';
import {Badge,Button,Flex,Heading,Text,TextArea,TextField} from '@radix-ui/themes';
import {request} from './workspace';
type Entry={id:string;time:string;from:string;to:string;kind:string;ticket:string;text:string};
type Worker={name:string;assignment:string;deadline:string;checkpoint:string};
type Mail={entries:Entry[];seen:string;workers:Record<string,Worker>;folder:string};
const names=['W1','W2','W3','Reviewer'];
export function ExternalMailbox({chat,filter}:{chat:string;filter:string}){
 const route='chats/'+chat+'/external-mail';
 const [mail,setMail]=useState<Mail>(),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const [reply,setReply]=useState<Entry>(),[draft,setDraft]=useState(''),[worker,setWorker]=useState<Worker>();
 const [revision,setRevision]=useState(0);
 useEffect(()=>{
    if(busy)return;
    const cancel=new AbortController();let timer:ReturnType<typeof setTimeout>;
    async function load(){
        try{const data=await request<Mail>(route,{action:'inbox'},undefined,cancel.signal);if(!cancel.signal.aborted)setMail(data);}
        catch(e){if(!cancel.signal.aborted)setError((e as Error).message);}
        finally{if(!cancel.signal.aborted)timer=setTimeout(load,5000);}
    }
    void load();return ()=>{cancel.abort();clearTimeout(timer);};
 },[route,busy,revision]);
 async function mutate(data:object){
    setBusy(true);setError('');
    try{setMail(await request<Mail>(route,data));setRevision(r=>r+1);return true;}
    catch(e){setError((e as Error).message);return false;}finally{setBusy(false);}
 }
 return <Flex direction="column" gap="2" py="3">
 <Heading size="3">External agent mailbox</Heading>
 {error&&<Text color="red" role="alert" size="2">{error}</Text>}
 {mail&&<><Text size="1" color="gray">MGR · {mail.folder} · UTC</Text>
 {!!mail.entries.length&&<Button size="1" variant="ghost" disabled={busy||mail.entries.at(-1)!.id<=mail.seen} onClick={()=>void mutate({action:'read',id:mail.entries.at(-1)!.id})}>Mark through latest as read</Button>}
 {!mail.entries.length&&<Text size="2">No messages today or yesterday.</Text>}
 {[...mail.entries].reverse().filter(m=>[m.from,m.to,m.kind,m.ticket,m.text].join(' ').toLowerCase().includes(filter.trim().toLowerCase())).map(m=><Flex key={m.id} direction="column" gap="1" className="tiller-session-record">
 <Flex gap="2" align="center" wrap="wrap"><Badge color={m.kind==='BLOCKED'?'red':m.kind==='ASK'?'amber':'gray'}>{m.kind}</Badge><Text size="2" weight="medium">{m.from} → {m.to}</Text><Text size="1">{m.ticket} · {m.time}</Text>{m.from!=='MGR'&&m.id>mail.seen&&<Badge>Unread</Badge>}</Flex>
 <Text size="2" style={{overflowWrap:'anywhere'}}>{m.text}</Text>
 {m.from!=='MGR'&&<Button size="1" variant="ghost" style={{alignSelf:'start'}} disabled={busy} onClick={()=>{setReply(m);setDraft('')}}>Reply to {m.from}</Button>}</Flex>)}
 {reply&&<form onSubmit={async e=>{e.preventDefault();if(await mutate({action:'reply',kind:'ANSWER',text:draft.trim(),to:reply.from,ticket:reply.ticket})){setReply(undefined);setDraft('')}}}>
 <TextArea aria-label={'Answer to '+reply.from} value={draft} maxLength={700} onChange={e=>setDraft(e.target.value)} autoFocus/>
 <Flex gap="2" mt="2"><Button size="1" disabled={busy||!draft.trim()}>Send to {reply.from}</Button><Button type="button" size="1" variant="ghost" onClick={()=>setReply(undefined)}>Cancel</Button></Flex></form>}
 <Heading size="2">Worker roster</Heading>{names.map(name=><Flex key={name} align="center" justify="between" gap="2"><Text size="2">{name} · {mail.workers[name]?.assignment||'Unassigned'} {mail.workers[name]?.deadline} {mail.workers[name]?.checkpoint}</Text><Button size="1" variant="ghost" onClick={()=>setWorker(mail.workers[name]||{name,assignment:'',deadline:'',checkpoint:''})}>Edit {name}</Button></Flex>)}
 {worker&&<form onSubmit={async e=>{e.preventDefault();if(await mutate({action:'worker',worker}))setWorker(undefined)}}>
 <Flex gap="2" direction="column">{(['assignment','deadline','checkpoint'] as const).map(k=><label key={k}><Text size="2">{k}</Text><TextField.Root value={worker[k]} maxLength={700} onChange={e=>setWorker({...worker,[k]:e.target.value})}/></label>)}<Button size="1" disabled={busy}>Save {worker.name}</Button></Flex></form>}</>}
 </Flex>;
}
