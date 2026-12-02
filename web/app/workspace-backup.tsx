'use client';

import { useState } from 'react';
import { Button, Callout, Flex, Text } from '@radix-ui/themes';
import { Dialog, request } from './workspace';

type Preview = { token: string; projects: number; chats: number; runs: number };

export function WorkspaceBackup({onClose,onImport,onManage}:{onClose:()=>void;onImport:()=>void;onManage:()=>void}) {
  const [preview,setPreview]=useState<Preview>();
  const [busy,setBusy]=useState(false);
  const [status,setStatus]=useState('');
  const [error,setError]=useState('');
  const [needsFolders,setNeedsFolders]=useState(false);

  async function perform(action:()=>Promise<void>) {
    setBusy(true);setStatus('');setError('');setNeedsFolders(false);
    try{await action();}
    catch(failure){setError((failure as Error).message);}
    finally{setBusy(false);}
  }

  return <Dialog title="Workspace backups" maxWidth="480px" onClose={onClose}>
    <Flex direction="column" gap="3">
      <Text size="2">Save project entries, chats, and run history to a JSON file. Backup text may contain sensitive information.</Text>
      <Flex gap="2" wrap="wrap">
        <Button size="2" variant="soft" disabled={busy} onClick={()=>void perform(async()=>{
          const result=await request<{saved:boolean}>('desktop/export-workspace',{}, {'x-tiller-desktop':'export-workspace'});
          if(result.saved)setStatus('Workspace backup saved.');
        })}>Export backup</Button>
        <Button size="2" variant="soft" disabled={busy} onClick={()=>void perform(async()=>{
          setPreview(undefined);
          const result=await request<Preview|{cancelled:true}>('desktop/import-workspace',{}, {'x-tiller-desktop':'import-workspace'});
          if('token' in result)setPreview(result);
        })}>Choose backup</Button>
      </Flex>
      {preview&&<Callout.Root size="1" color="blue">
        <Callout.Text>{preview.projects} projects, {preview.chats} chats, {preview.runs} runs. Import adds chats and run history to this workspace.</Callout.Text>
        <Flex gap="2">
          <Button size="1" disabled={busy} onClick={()=>void perform(async()=>{
            const result=await request<{unlocated:number}>('workspace/backup/confirm',{token:preview.token});
            setPreview(undefined);setStatus('Backup imported.');setNeedsFolders(result.unlocated>0);onImport();
          })}>Confirm import</Button>
          <Button size="1" variant="soft" color="gray" disabled={busy} onClick={()=>setPreview(undefined)}>Cancel import</Button>
        </Flex>
      </Callout.Root>}
      {status&&<Text size="2" role="status">{status}{needsFolders?' Locate imported project folders before using them.':''}</Text>}
      {needsFolders&&<Button size="1" variant="soft" onClick={onManage}>Manage projects</Button>}
      {error&&<Callout.Root size="1" color="red" role="alert"><Callout.Text>{error}</Callout.Text></Callout.Root>}
    </Flex>
  </Dialog>;
}
