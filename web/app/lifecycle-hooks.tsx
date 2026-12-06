'use client';
import {useEffect,useState} from 'react';
import {Box,Button,Card,Flex,Heading,Switch,Text,TextArea,TextField} from '@radix-ui/themes';
import {Choice,request} from './workspace';

const events=['SessionStart','UserPromptSubmit','PreToolUse','PostToolUse','PostToolUseFailure','PermissionRequest','PreCompact','PostCompact','Stop','Notification'];
type Hook={name:string,event:string,kind:string,body:string,enabled:boolean,tool:string|null};
type Registry={hooks:Hook[],history:{at:number,event:string,name:string,outcome:string}[]};

export function LifecycleHooks(){
  const [registry,setRegistry]=useState<Registry>();
  const [draft,setDraft]=useState<Hook[]>([]);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  useEffect(()=>{
    const abort=new AbortController();
    request<Registry>('settings/hooks',undefined,undefined,abort.signal).then(r=>{
      if(!abort.signal.aborted){setRegistry(r);setDraft(r.hooks);}
    }).catch(e=>{if(!abort.signal.aborted)setError(e.message);});
    return ()=>abort.abort();
  },[]);
  function edit(index:number,patch:Partial<Hook>){setDraft(current=>current.map((h,i)=>i===index?{...h,...patch}:h));}
  async function save(){
    setError('');setBusy(true);
    try{const next=await request<Registry>('settings/hooks',{hooks:draft});setRegistry(next);setDraft(next.hooks);}
    catch(e){setError((e as Error).message);}finally{setBusy(false);}
  }
  return <Flex direction="column" gap="3" mt="6">
    <Heading size="4">Lifecycle hooks</Heading>
    <Text size="2" color="gray">Attach instructions or a sandboxed command to a Pi event. Commands run in an empty working directory, receive event JSON on stdin and return JSON on stdout.</Text>
    {draft.map((h,index)=><Card key={index}><Flex direction="column" gap="2">
      <Flex gap="2" align="center"><Switch aria-label={'Enable '+(h.name||'hook')} checked={h.enabled} disabled={busy} onCheckedChange={enabled=>edit(index,{enabled})}/>
      <TextField.Root aria-label="Hook name" value={h.name} placeholder="Hook name" disabled={busy} onChange={e=>edit(index,{name:e.target.value})}/>
      <Button size="1" variant="ghost" color="red" disabled={busy} onClick={()=>setDraft(d=>d.filter((_,i)=>i!==index))}>Remove</Button></Flex>
      <Flex gap="2" wrap="wrap"><Choice label="Event" value={h.event} items={events.map(e=>[e,e])} disabled={busy} onChange={event=>edit(index,{event})}/>
      <Choice label="Action" value={h.kind} items={[[ 'prompt','Add instructions'],['command','Run command'],['agent','Evaluate with current model']]} disabled={busy} onChange={kind=>edit(index,{kind})}/>
      {['PreToolUse','PostToolUse','PostToolUseFailure','PermissionRequest'].includes(h.event)&&<TextField.Root aria-label="Tool name filter" placeholder="All tools" disabled={busy} value={h.tool||''} onChange={e=>edit(index,{tool:e.target.value||null})}/>}</Flex>
      {h.kind==='agent'&&<Text size="1" color="gray">Each matching event makes a separate request to the active model. The evaluator receives the event and these instructions and has no tools.</Text>}
      <TextArea aria-label="Hook content" placeholder={h.kind==='command'?'Shell command':'Instructions for the session'} value={h.body} disabled={busy} onChange={e=>edit(index,{body:e.target.value})}/>
    </Flex></Card>)}
    <Flex gap="2"><Button variant="soft" disabled={!registry||busy} onClick={()=>setDraft([...draft,{name:'',event:'SessionStart',kind:'prompt',enabled:true,body:'',tool:null}])}>Add hook</Button>
    <Button disabled={busy||!registry||JSON.stringify(draft)===JSON.stringify(registry.hooks)} onClick={save}>Save hooks</Button></Flex>
    {error&&<Text color="red" role="alert">{error}</Text>}
    {!!registry?.history.length&&<Box><Heading size="2">Recent hook activity</Heading>{registry.history.map((row,i)=><Text as="p" size="2" key={i}>{new Date(row.at).toLocaleString()} · {row.name} · {row.event} · {row.outcome}</Text>)}</Box>}
  </Flex>;
}
