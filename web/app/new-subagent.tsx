'use client';
import {useEffect,useState} from 'react';
import {Button,Checkbox,Flex,Text,TextArea,TextField} from '@radix-ui/themes';
import {Choice,request} from './workspace';

export function NewSubagent({chat,onCreated}:{chat:string;onCreated:()=>void}){
 const [name,setName]=useState(''),[brief,setBrief]=useState(''),[kind,setKind]=useState('explore'),[model,setModel]=useState('inherit'),[fork,setFork]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 type Profile={name:string;kind:string;instructions:string;model?:string;exact_model?:string;tools?:string[]};
 const [profiles,setProfiles]=useState<Profile[]>([]),[profile,setProfile]=useState(''),[profileName,setProfileName]=useState(''),[instructions,setInstructions]=useState('');
 const [exactModel,setExactModel]=useState('');
 const [toolText,setToolText]=useState(''),[restrict,setRestrict]=useState(false);
 const [isolated,setIsolated]=useState(false);
 const endpoint='chats/'+chat+'/agent-profiles';
 useEffect(()=>{const c=new AbortController();setProfile('');setProfiles([]);request<{profiles:Profile[]}>(endpoint,undefined,undefined,c.signal).then(b=>{if(!c.signal.aborted)setProfiles(b.profiles)}).catch(e=>{if(!c.signal.aborted)setError(e.message)});return()=>c.abort()},[endpoint]);
 function chooseProfile(value:string){setProfile(value);const p=profiles.find(p=>p.name===value);setExactModel(p?.exact_model??'');if(p){setKind(p.kind);setProfileName(p.name);setInstructions(p.instructions);setModel(p.model||'inherit');setToolText(p.tools?.join(', ')||'');setRestrict(Array.isArray(p.tools))}else{setProfileName('');setInstructions('');setRestrict(false);setToolText('');setModel('inherit')}}
 async function editProfile(remove:boolean){setBusy(true);setError('');try{const b=await request<{profiles:Profile[]}>(endpoint,remove?{action:'delete',name:profile}:{action:'save',name:profileName.trim(),instructions,kind,exact_model:exactModel.trim()||undefined,model:model==='inherit'?undefined:model,tools:restrict?toolText.split(',').map(v=>v.trim()).filter(Boolean):undefined});setProfiles(b.profiles);setProfile(remove?'':profileName.trim());if(remove){setProfileName('');setInstructions('')}}catch(e){setError((e as Error).message)}finally{setBusy(false)}}
 async function submit(){setBusy(true);setError('');try{await request('chats/'+chat+'/agents',{name,brief,kind,isolated,profile:profile||null,model:model==='inherit'?null:model,fork:kind!=='reviewer'&&fork});onCreated()}catch(e){setError((e as Error).message)}finally{setBusy(false)}}
 return <Flex direction="column" gap="3" py="3"><TextField.Root aria-label="Agent name" placeholder="Agent name" value={name} maxLength={80} onChange={e=>setName(e.target.value)}/>
 <Choice label="Project agent profile" value={profile?':'+profile:'@builtin'} onChange={v=>chooseProfile(v==='@builtin'?'':v.slice(1))} items={[[ '@builtin','Built-in role'],...profiles.map(p=>[':'+p.name,p.name] as [string,string])]} />
 <details><summary>Configure project profiles</summary><Flex direction="column" gap="2" py="2">
 <TextField.Root aria-label="Profile name" value={profileName} maxLength={64} placeholder="Profile name" onChange={e=>setProfileName(e.target.value)} />
 <TextField.Root aria-label="Exact Pi model ID" placeholder="Exact Pi model ID (optional)" maxLength={160} value={exactModel} onChange={e=>setExactModel(e.target.value)}/>
 <TextArea aria-label="Profile instructions" value={instructions} maxLength={4000} placeholder="Instructions for every agent started with this profile" onChange={e=>setInstructions(e.target.value)} />
 <label><Checkbox checked={restrict} onCheckedChange={v=>setRestrict(v===true)}/> Restrict tools for this profile</label>
 {restrict&&<TextField.Root aria-label="Allowed Pi tools" value={toolText} placeholder="read, grep, ls" onChange={e=>setToolText(e.target.value)}/>}
 <Text size="1">Saving uses the role and provider selected below. Each new assignment receives a copy of these instructions.</Text>
 <Flex gap="2"><Button size="1" disabled={busy||!profileName.trim()||!instructions.trim()} onClick={()=>void editProfile(false)}>Save profile</Button>{profile&&<Button size="1" variant="soft" disabled={busy} onClick={()=>void editProfile(true)}>Delete profile</Button>}</Flex></Flex></details>
 <Flex gap="2"><Choice label="Agent type" value={kind} onChange={v=>{setKind(v);setProfile('')}} items={[[ 'explore','Explore' ],['planner','Plan'],['web-fetch','Public web reader'],['reviewer','Independent review'],['general','Build']]}/>
 <Choice label="Agent provider" value={model} onChange={setModel} items={[[ 'inherit','Manager provider'],['GPT','GPT'],['Claude','Claude']]}/></Flex>
 <TextArea aria-label="Agent brief" value={brief} onChange={e=>setBrief(e.target.value)} rows={5} maxLength={7000} placeholder="What should this agent return?"/>
 {kind==='reviewer'?<Text size="2">The reviewer starts with fresh context.</Text>:<label><Checkbox checked={fork} onCheckedChange={v=>setFork(v===true)}/> Inherit this conversation</label>}
 <label><Checkbox checked={isolated} onCheckedChange={v=>setIsolated(v===true)}/> Use a separate Git worktree from the committed HEAD</label>
 <Button disabled={busy||!name.trim()||!brief.trim()} onClick={submit}>Start background agent</Button>{error&&<Text role="alert" color="red">{error}</Text>}</Flex>
}
