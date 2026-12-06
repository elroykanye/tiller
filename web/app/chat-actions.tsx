'use client';

import { useState, type FormEvent } from 'react';
import { Archive, ArchiveRestore, Ellipsis, Pencil, Pin, PinOff } from 'lucide-react';
import { Button, Callout, DropdownMenu, Flex, IconButton, TextField } from '@radix-ui/themes';
import { Dialog, type Chat, type SessionRole } from './workspace';

export type ChatAction = {action:'role';role:SessionRole} | {action:'rename';title:string} | {action:'pin';pinned:boolean} | {action:'archive';archived:boolean};

export function ChatActions({chat,rename,change}:{
  chat:Chat;
  rename:()=>void;
  change:(action:ChatAction)=>void;
}) {
  return <DropdownMenu.Root>
    <DropdownMenu.Trigger>
      <IconButton type="button" size="1" variant="ghost" color="gray" data-chat-actions={chat.id} aria-label={'Actions for '+chat.title}><Ellipsis size={15}/></IconButton>
    </DropdownMenu.Trigger>
    <DropdownMenu.Content size="1" align="end">
      <DropdownMenu.Item aria-label="Rename chat" onSelect={rename}><Pencil size={13}/> Rename chat</DropdownMenu.Item>
      {!chat.archived&&<DropdownMenu.Item onSelect={()=>change({action:'pin',pinned:!chat.pinned})}>
        {chat.pinned?<PinOff size={13}/>:<Pin size={13}/>} {chat.pinned?'Unpin chat':'Pin chat'}
      </DropdownMenu.Item>}
      {!chat.archived&&<DropdownMenu.Sub>
        <DropdownMenu.SubTrigger>Session role</DropdownMenu.SubTrigger>
        <DropdownMenu.SubContent><DropdownMenu.RadioGroup value={chat.role||'Independent'} onValueChange={role=>change({action:'role',role:role as SessionRole})}>
          {(['Independent','Manager','Lane'] as const).map(role=><DropdownMenu.RadioItem key={role} value={role}>{role}</DropdownMenu.RadioItem>)}
        </DropdownMenu.RadioGroup></DropdownMenu.SubContent>
      </DropdownMenu.Sub>}
      <DropdownMenu.Separator/>
      <DropdownMenu.Item onSelect={()=>change({action:'archive',archived:!chat.archived})}>
        {chat.archived?<ArchiveRestore size={13}/>:<Archive size={13}/>} {chat.archived?'Restore chat':'Archive chat'}
      </DropdownMenu.Item>
    </DropdownMenu.Content>
  </DropdownMenu.Root>;
}

export function RenameChat({chat,onClose,onSave}:{chat:Chat;onClose:()=>void;onSave:(title:string)=>Promise<void>}) {
  const [title,setTitle]=useState(chat.title);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  async function submit(event:FormEvent) {
    event.preventDefault();
    if(saving||!title.trim())return;
    setSaving(true);setError('');
    try {await onSave(title.trim());onClose();}
    catch(failure){setError((failure as Error).message);}
    finally{setSaving(false);}
  }
  return <Dialog title="Rename chat" onClose={onClose}>
    <form onSubmit={(event)=>void submit(event)}>
      <Flex direction="column" gap="3">
        <TextField.Root aria-label="Chat name" value={title} required maxLength={100}
          onChange={(event)=>setTitle(event.target.value)}
          onFocus={(event)=>event.currentTarget.select()} autoFocus/>
        {error&&<Callout.Root color="red" size="1"><Callout.Text>{error}</Callout.Text></Callout.Root>}
        <Flex gap="2" justify="end">
          <Button type="button" variant="soft" color="gray" size="1" onClick={onClose}>Cancel</Button>
          <Button size="1" disabled={saving||!title.trim()}>Save name</Button>
        </Flex>
      </Flex>
    </form>
  </Dialog>;
}
