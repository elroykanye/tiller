'use client';

import { useState, type FormEvent } from 'react';
import { Button, Callout, Flex, Text, TextArea } from '@radix-ui/themes';
import { Play } from 'lucide-react';
import { Choice, Dialog, ProviderPicker, type Mode, type Provider } from './workspace';

export type ProjectRunInput={task:string;model:Provider;mode:Mode;review_model?:Provider};

export function ProjectRunDialog({project,model:initial,review,check,onClose,onStart}:{
  project:string; model:Provider; review:Provider|'Off'; check:string;
  onClose:()=>void; onStart:(input:ProjectRunInput)=>Promise<void>;
}) {
  const [task,setTask]=useState('');
  const [model,setModel]=useState(initial);
  const [mode,setMode]=useState<Mode>('Build');
  const [reviewer,setReviewer]=useState(review);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  async function start(event:FormEvent) {
    event.preventDefault();
    if(!task.trim()||busy)return;
    setBusy(true);setError('');
    try {
      await onStart({task:task.trim(),model,mode,review_model:mode==='Build'&&reviewer!=='Off'?reviewer:undefined});
      onClose();
    } catch (failure) {setError((failure as Error).message);setBusy(false);}
  }
  return <Dialog title="New project run" subtitle={project} maxWidth="550px" onClose={onClose}>
    <form onSubmit={event=>void start(event)}>
      <Flex direction="column" gap="3">
        <Text as="label" size="2">Task<TextArea mt="1" aria-label="Run task" value={task}
            rows={5} maxLength={8000} onChange={event=>setTask(event.target.value)} autoFocus/></Text>
        <Flex align="center" gap="2" wrap="wrap">
          <Text size="2">Run with</Text><ProviderPicker label="Run model" value={model} onChange={setModel}/>
          <Choice label="Run mode" value={mode} items={[[ 'Build','Build' ],[ 'Plan','Plan only' ],[ 'Review','Review' ]]} onChange={setMode}/>
        </Flex>
        {mode==='Build'&&<>
          <Flex align="center" gap="2" wrap="wrap"><Text size="2">Model review</Text>
            <Choice label="Model reviewer" value={reviewer} items={[[ 'Off','Off' ],[ 'Claude','Claude' ],[ 'GPT','GPT' ]]} onChange={setReviewer}/>
          </Flex>
          <Text size="1" color="gray">{check?'Tiller runs the project tests before any model review.':'This project has no test command. Model review can inspect the diff.'}</Text>
        </>}
        {error&&<Callout.Root color="red" size="1" role="alert"><Callout.Text>{error}</Callout.Text></Callout.Root>}
        <Flex justify="end" gap="2">
          <Button type="button" variant="soft" color="gray" size="1" onClick={onClose}>Cancel</Button>
          <Button size="1" disabled={busy||!task.trim()}><Play size={13}/> Start project run</Button>
        </Flex>
      </Flex>
    </form>
  </Dialog>;
}
