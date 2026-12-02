'use client';

import { useState, type FormEvent } from 'react';
import { Button, Callout, Flex, ScrollArea, Text, TextArea } from '@radix-ui/themes';
import { Play } from 'lucide-react';
import { Dialog, ProviderPicker, type Provider, type Run } from './workspace';

export function proposalFor(run: Run) {
  if (run.mode !== 'Plan' || run.status !== 'Completed') return '';
  return run.plan || run.events.flatMap(event => {
    const match = event.match(/^Plan finished with (?:Claude|GPT)\. ([\s\S]+)$/);
    return match ? [match[1]] : [];
  }).at(-1) || '';
}

export function PlanApproval({plan,model:initial,onClose,onApprove}:{
  plan:string; model:Provider; onClose:()=>void; onApprove:(plan:string,model:Provider)=>Promise<void>;
}) {
  const [edited,setEdited] = useState(plan);
  const [model,setModel] = useState(initial);
  const [saving,setSaving] = useState(false);
  const [error,setError] = useState('');
  async function submit(event:FormEvent) {
    event.preventDefault();
    if(saving||!edited.trim())return;
    setSaving(true);setError('');
    try {await onApprove(edited.trim(),model);onClose();}
    catch(failure){setError((failure as Error).message);setSaving(false);}
  }
  return <Dialog title="Approve plan" maxWidth="700px" onClose={onClose}>
    <form onSubmit={event=>void submit(event)}>
      <Flex direction="column" gap="3">
        <Text size="2" color="gray">Edit the plan before sending it to an isolated build.</Text>
        <TextArea aria-label="Approved plan" value={edited} onChange={event=>setEdited(event.target.value)}
          rows={12} resize="vertical" maxLength={7000} autoFocus/>
        <Flex gap="2" align="center"><Text size="2">Build with</Text><ProviderPicker label="Build model" value={model} onChange={setModel}/></Flex>
        {error&&<Callout.Root color="red" size="1" role="alert"><Callout.Text>{error}</Callout.Text></Callout.Root>}
        <Flex justify="end" gap="2">
          <Button size="1" type="button" color="gray" variant="soft" onClick={onClose}>Cancel</Button>
          <Button size="1" disabled={saving||!edited.trim()}><Play size={13}/> Approve and build</Button>
        </Flex>
      </Flex>
    </form>
  </Dialog>;
}

export function SavedReplies({chats,onOpen,onClose}:{
  chats:{id:string;title:string;messages:{speaker:string;text:string;saved?:boolean}[]}[];
  onOpen:(chat:string,index:number)=>void; onClose:()=>void;
}) {
  const entries = chats.flatMap(chat=>chat.messages.flatMap((message,index)=>
    message.saved?[{chat,index,message}]:[])).reverse();
  return <Dialog title="Saved replies" maxWidth="560px" onClose={onClose}>
    <ScrollArea style={{maxHeight:'min(55vh, 460px)'}}>
      <Flex direction="column" gap="2">
        {entries.map(({chat,index,message})=><Button key={chat.id+':'+index} variant="soft" color="gray"
          style={{height:'auto',justifyContent:'start',whiteSpace:'normal',padding:'8px 10px'}}
          onClick={()=>{onClose();onOpen(chat.id,index);}}>
          <Flex direction="column" gap="1" align="start">
            <Text size="1" weight="bold">{chat.title} · {message.speaker}</Text>
            <Text size="2">{message.text.length>160?message.text.slice(0,160)+'…':message.text}</Text>
          </Flex>
        </Button>)}
        {entries.length===0&&<Text size="2" color="gray">Use the bookmark beside a model reply to save it here.</Text>}
      </Flex>
    </ScrollArea>
  </Dialog>;
}
