'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { Badge, Button, Callout, Code, Flex, Text, TextArea, TextField } from '@radix-ui/themes';
import { Play } from 'lucide-react';
import { Choice, CloseControl, Dialog, ProviderPicker, deliveryChoices, referenceLabel, request, type DeliveryMode, type IntegrationReference, type Mode, type Project, type Provider } from './workspace';
import { PreparedRunText } from './run-prepared-inputs';
import { VerificationPreflight, type VerificationReport } from './verification-preflight';

export type ProjectRunInput={task:string;model:Provider;mode:Mode;review_model?:Provider;base_revision?:string;delivery?:DeliveryMode;preview_version?:string;integration_records?:IntegrationReference[]};
type GitContext={revision:string;branch:string;dirty_count:number;dirty:string[];branches:string[]};
type Preview={text:string;version:string;base_revision:string};

export function ProjectRunDialog({project,model:initial,review,delivery:initialDelivery,onClose,onStart,records,onRemoveRecord}:{
  project:Project; model:Provider; review:Provider|'Off'; delivery:DeliveryMode;
  records:IntegrationReference[]; onRemoveRecord:(index:number)=>void;
  onClose:()=>void; onStart:(input:ProjectRunInput)=>Promise<void>;
}) {
  const [task,setTask]=useState('');
  const [model,setModel]=useState(initial);
  const [mode,setMode]=useState<Mode>('Build');
  const [reviewer,setReviewer]=useState(review);
  const [delivery,setDelivery]=useState(initialDelivery);
  const [revision,setRevision]=useState('');
  const [git,setGit]=useState<GitContext>();
  const [gitError,setGitError]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [reviewing,setReviewing]=useState(false);
  const [preview,setPreview]=useState<{value:Preview;key:string}>();
  const input:ProjectRunInput={task:task.trim(),model,mode,review_model:mode==='Build'&&reviewer!=='Off'?reviewer:undefined,
    base_revision:revision.trim()||git?.revision,delivery:mode==='Build'?delivery:undefined,integration_records:records.length?records:undefined};
  const key=JSON.stringify(input);
  const prepared=preview?.key===key?preview.value:undefined;
  useEffect(()=>{
    let current=true;
    void request<GitContext>(`projects/${project.id}/git`).then(value=>{if(current)setGit(value);})
      .catch(failure=>{if(current)setGitError((failure as Error).message);});
    return ()=>{current=false;};
  },[project.id]);
  async function start(event:FormEvent) {
    event.preventDefault();
    if(!input.task||busy||reviewing&&!prepared)return;
    setBusy(true);setError('');
    try {
      await onStart({...input,preview_version:prepared?.version});
      onClose();
    } catch (failure) {setError((failure as Error).message);setPreview(undefined);setBusy(false);}
  }
  async function inspectInput(){
    if(busy||!input.task)return;
    setBusy(true);setReviewing(true);setError('');
    try{
      const value=await request<Preview>(`projects/${project.id}/runs/preview`,input);
      setPreview({value,key});
    }catch(failure){setPreview(undefined);setError((failure as Error).message);}
    finally{setBusy(false);}
  }
  return <Dialog title="New project run" subtitle={project.name} maxWidth="550px" onClose={onClose}>
    <form onSubmit={event=>void start(event)}>
      <Flex direction="column" gap="3">
        <Text as="label" size="2">Task<TextArea mt="1" aria-label="Run task" value={task}
            rows={5} maxLength={8000} onChange={event=>setTask(event.target.value)} autoFocus/></Text>
        {records.length>0&&<Flex gap="2" wrap="wrap" align="center" aria-label="Run integration attachments">
          {records.map((reference,index)=><Badge key={reference.version} color="gray" size="2">
            <Text truncate title={referenceLabel(reference)}>{referenceLabel(reference)}</Text>
            <CloseControl size="1" label={'Remove attachment '+referenceLabel(reference)} disabled={busy} onClick={()=>onRemoveRecord(index)}/>
          </Badge>)}
        </Flex>}
        <Flex align="center" gap="2" wrap="wrap">
          <Text size="2">Run with</Text><ProviderPicker label="Run model" value={model} onChange={setModel}/>
          <Choice label="Run mode" value={mode} items={[[ 'Build','Build' ],[ 'Plan','Plan only' ],[ 'Review','Review' ]]} onChange={setMode}/>
        </Flex>
        <Flex direction="column" gap="1">
          <Text as="label" size="2" htmlFor="run-base">Base revision</Text>
          <TextField.Root id="run-base" value={revision} onChange={event=>setRevision(event.target.value)} maxLength={256}
            placeholder={git?`${git.branch==='HEAD'?'Detached HEAD':git.branch} · ${git.revision.slice(0,8)}`:'Current HEAD'} list="project-branches"/>
          <datalist id="project-branches">{git?.branches.map(branch=><option key={branch} value={branch}/>)}</datalist>
          <Text size="1" color={gitError?'red':'gray'}>{gitError||'Enter a branch, tag, or commit to choose the run’s starting point.'}</Text>
          {!!git?.dirty_count&&<details>
            <Text asChild size="1" color="amber"><summary>{git.dirty_count} changed {git.dirty_count===1?'file stays':'files stay'} in your working folder</summary></Text>
            <Flex direction="column" gap="1" style={{maxHeight:120,overflow:'auto'}}>
              {git.dirty.map(path=><Code key={path} size="1">{path}</Code>)}
              {git.dirty_count>git.dirty.length&&<Text size="1" color="gray">And {git.dirty_count-git.dirty.length} more</Text>}
            </Flex>
          </details>}
        </Flex>
        {mode==='Build'&&<>
          <Flex align="center" gap="2" wrap="wrap"><Text size="2">Edit delivery</Text>
            <Choice label="Edit delivery" value={delivery} items={deliveryChoices} onChange={setDelivery}/>
          </Flex>
          <Text size="1" color="gray">Destination <Code size="1" style={{overflowWrap:'anywhere'}}>{project.root}</Code></Text>
          <Flex align="center" gap="2" wrap="wrap"><Text size="2">Model review</Text>
            <Choice label="Model reviewer" value={reviewer} items={[[ 'Off','Off' ],[ 'Claude','Claude' ],[ 'GPT','GPT' ]]} onChange={setReviewer}/>
          </Flex>
          <Text size="1" color="gray">{project.check?'Tiller runs the project tests before any model review.':'This project has no test command. Model review can inspect the diff.'}</Text>
          {project.check&&project.verification_setup&&<Text size="1" color="gray">Dependency setup runs offline before tests.</Text>}
          <VerificationPreflight path={project.root} revision={input.base_revision} command={project.check} pins={project.verification_runtimes}
            load={input=>request<VerificationReport>('verification/preflight',input)}/>
        </>}
        {error&&<Callout.Root color="red" size="1" role="alert"><Callout.Text>{error}</Callout.Text></Callout.Root>}
        {reviewing&&<Flex direction="column" gap="2">
          {prepared&&<>
            <Text size="1" color="gray">First input for {model} · Base {prepared.base_revision.slice(0,12)}. Pi adds system instructions and available tools.</Text>
            <PreparedRunText text={prepared.text}/>
          </>}
          {!prepared&&!busy&&!error&&<Text size="1" color="gray">Run settings changed. Preview the updated input.</Text>}
        </Flex>}
        <Flex justify="end" gap="2">
          <Button type="button" variant="soft" color="gray" size="1" onClick={onClose}>Cancel</Button>
          <Button type="button" variant="soft" color="gray" size="1" disabled={busy||!input.task} onClick={()=>void inspectInput()}>{reviewing?'Refresh run preview':'Preview run input'}</Button>
          <Button size="1" disabled={busy||!input.task||reviewing&&!prepared}><Play size={13}/> {reviewing?'Start reviewed run':'Start project run'}</Button>
        </Flex>
      </Flex>
    </form>
  </Dialog>;
}
