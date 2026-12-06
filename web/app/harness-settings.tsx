'use client';

import { useEffect, useState } from 'react';
import { Button, Callout, Flex, Heading, Separator, Switch, Text, TextArea, TextField } from '@radix-ui/themes';
import { Choice, ProviderPicker, Setting, request, type Provider } from './workspace';

type Harness = {
  routing_mode:'conversation'|'separate'|'manual'; routing_provider:Provider; routing_model:string|null;
  system_prompt:string; manager_prompt:string; reviewer_prompt:string; lane_prompt:string; router_prompt:string; handoff_prompt:string; run_guidance:string;
  cross_chat:boolean; pause_assignments:boolean; project_only:boolean; question_limit:number; reply_limit:number; reply_timeout_seconds:number;
};
type Snapshot={settings:Harness;defaults:Harness};
type Models={gpt:string[];claude:string[];default_gpt:string;default_claude:string};

const prompts = [
  ['system_prompt','Conversation system prompt','Used by the model answering your chat.'],
  ['manager_prompt','Manager instructions','Added to the conversation prompt in manager sessions.'],
  ['lane_prompt','Lane instructions','Added to the conversation prompt in named work lanes.'],
  ['router_prompt','Dedicated router prompt','Used to decide whether the latest message should start a run.'],
  ['handoff_prompt','Receiving session prompt','Used when another Tiller chat asks this session a question.'],
  ['reviewer_prompt','Independent reviewer instructions','Used by the fresh review session to derive its acceptance criteria.'],
  ['run_guidance','Additional run instructions','Appended to Pi’s system prompt during runs.'],
] as const;

export function HarnessPreferences() {
  const [profile,setProfile]=useState<Snapshot>();
  const [draft,setDraft]=useState<Harness>();
  const [models,setModels]=useState<Models>();
  const [modelsError,setModelsError]=useState('');
  const [problem,setProblem]=useState('');
  const [saved,setSaved]=useState(false);
  const [saving,setSaving]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    void request<Snapshot>('settings/harness',undefined,undefined,controller.signal).then(result=>{
      if(!controller.signal.aborted){setProfile(result);setDraft(result.settings);}
    }).catch(error=>{if(!controller.signal.aborted)setProblem((error as Error).message);});
    return ()=>controller.abort();
  },[]);
  const mode=draft?.routing_mode;
  useEffect(()=>{
    if(mode!=='separate'||models)return;
    const controller=new AbortController();
    void request<Models>('settings/pi/models',undefined,undefined,controller.signal).then(result=>{
      if(!controller.signal.aborted)setModels(result);
    }).catch(error=>{if(!controller.signal.aborted)setModelsError((error as Error).message);});
    return ()=>controller.abort();
  },[mode,models]);
  if(!draft||!profile)return <Text size="2" color={problem?'red':'gray'}>{problem||'Loading harness settings…'}</Text>;
  const dirty=JSON.stringify(draft)!==JSON.stringify(profile.settings);
  const source=draft.routing_provider==='GPT'?'gpt':'claude';
  const ids=Array.from(new Set([...(models?.[source]||[]),...(draft.routing_model?[draft.routing_model]:[])]));
  function change(changes:Partial<Harness>){setSaved(false);setDraft(current=>current&&{...current,...changes});}
  async function save(){
    if(!draft||!dirty||saving)return;
    setSaving(true);setProblem('');setSaved(false);
    try{
      const result=await request<{settings:Harness}>('settings/harness',draft);
      setProfile(current=>current&&{...current,settings:result.settings});
      setDraft(result.settings);setSaved(true);
    }catch(error){setProblem((error as Error).message);}
    finally{setSaving(false);}
  }
  return <form onSubmit={event=>{event.preventDefault();void save();}} aria-label="Harness preferences">
    <fieldset disabled={saving} style={{border:0,padding:0,margin:0,minWidth:0}}>
      <Flex direction="column" gap="3">
        <Heading size="3">Task routing</Heading>
        <Setting label="Routing mode" description="Controls how Auto-run decides whether to start work.">
          <Choice label="Routing mode" value={draft.routing_mode} items={[
            ['conversation','Conversation model'],['separate','Dedicated router'],['manual','Manual only'],
          ]} onChange={routing_mode=>change({routing_mode})}/>
        </Setting>
        {mode==='separate'&&<>
          <Setting label="Routing provider"><ProviderPicker label="Routing provider" value={draft.routing_provider} onChange={routing_provider=>change({routing_provider,routing_model:null})}/></Setting>
          <Setting label="Routing model" description="The router handles intent. Your chat provider handles replies when no task starts.">
            <Choice label="Routing model" value={draft.routing_model||'default'} items={[
              ['default','Use provider default'],...ids.map(id=>[id,id] as const),
            ]} onChange={routing_model=>change({routing_model:routing_model==='default'?null:routing_model})}/>
          </Setting>
          {modelsError&&<Text size="1" color="amber">{modelsError}</Text>}
        </>}
        <Separator size="4"/>
        <Heading size="3">Session messaging</Heading>
        <Setting label="Allow session messaging"><Switch aria-label="Allow session messaging" checked={draft.cross_chat} onCheckedChange={cross_chat=>change({cross_chat})}/></Setting>
        <Setting label="Assign nothing new" description="Pause new manager-to-lane assignments. Queued and running work continues."><Switch aria-label="Assign nothing new" checked={draft.pause_assignments} onCheckedChange={pause_assignments=>change({pause_assignments})}/></Setting>
        <Setting label="Restrict to the same project"><Switch aria-label="Restrict session messaging to the same project" checked={draft.project_only} onCheckedChange={project_only=>change({project_only})}/></Setting>
        {([
          ['question_limit','Questions per model turn',1,3],
          ['reply_timeout_seconds','Seconds to wait for a reply',10,90],
          ['reply_limit','Maximum returned reply characters',500,12000],
        ] as const).map(([field,label,min,max])=><Setting key={field} label={label}>
          <TextField.Root type="number" min={min} max={max} required size="2" aria-label={label}
            value={draft[field]||''} onChange={event=>change({[field]:Number(event.target.value)})} style={{width:120}}/>
        </Setting>)}
        <Separator size="4"/>
        <Heading size="3">Prompts</Heading>
        {prompts.map(([field,label,description])=><Flex key={field} direction="column" gap="2">
          <Flex align="center" justify="between" gap="2"><Text size="2" weight="medium">{label}</Text>
            <Button type="button" size="1" variant="ghost" color="gray" onClick={()=>change({[field]:profile.defaults[field]})}>Restore default</Button></Flex>
          <Text size="1" color="gray">{description}</Text>
          <TextArea aria-label={label} rows={field==='system_prompt'?8:3} resize="vertical" maxLength={12000}
            value={draft[field]} onChange={event=>change({[field]:event.target.value})}/>
        </Flex>)}
        {problem&&<Callout.Root size="1" color="red" role="alert"><Callout.Text>{problem}</Callout.Text></Callout.Root>}
        <Flex gap="2" align="center" wrap="wrap">
          <Button type="submit" size="2" disabled={!dirty||saving}>{saving?'Saving…':'Save harness settings'}</Button>
          <Button type="button" size="2" variant="ghost" color="gray" onClick={()=>{setSaved(false);setDraft(profile.defaults);}}>Restore all defaults</Button>
          {saved&&<Text size="2" color="green" role="status">Saved for future turns</Text>}
        </Flex>
      </Flex>
    </fieldset>
  </form>;
}
