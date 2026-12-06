'use client';

import {useEffect,useState} from 'react';
import {Button,Flex,Text,TextArea,TextField} from '@radix-ui/themes';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import {Choice,request} from './workspace';

const modes = {
  tutor:'Coach me step by step. Ask what I have tried before offering a hint.',
  explain:'Explain the concept with a worked example, then ask a short comprehension question.',
  quiz:'Give me one practice question. Wait for my attempt before showing the solution.',
  outline:'Help me outline the supplied material. Distinguish the source’s argument from your own interpretation.',
  essay:'Coach structure, clarity and citations. Give feedback on my writing and let me write the submission.',
};
export function StudyTools({project,chat,provider,onReply,material}:{material?:{path:string;first:number;last:number};project:string;chat:string;provider:string;onReply:()=>void}){
  const [mode,setMode]=useState<keyof typeof modes>('tutor'),[question,setQuestion]=useState(''),[deadline,setDeadline]=useState(''),[topic,setTopic]=useState('');
  const [formula,setFormula]=useState(''),[code,setCode]=useState(''),[output,setOutput]=useState(''),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const selected=material?JSON.stringify([project,material.path,material.first,material.last]):'';
  const [preview,setPreview]=useState<{selection:string;text:string;version:string;source?:string}>();
  const [previewError,setPreviewError]=useState('');
  const previewCurrent=!!selected&&preview?.selection===selected;
  async function previewMaterial(){
    if(!material)return;
    setPreviewError('');
    try{
      const query=new URLSearchParams({path:material.path,start_line:String(material.first),end_line:String(material.last)});
      const passage=await request<{version:string;text:string;source?:string}>('projects/'+project+'/reference?'+query);
      setPreview({...passage,selection:selected});
    }catch(error){setPreviewError((error as Error).message)}
  }
  async function askTutor(){
    const references=[];
    if(material){
      if(!previewCurrent||!preview)throw Error('Preview the selected passage first.');
      const ref={path:material.path,start_line:material.first,end_line:material.last,version:preview.version};
      if(preview.source==='pdf')await request('projects/'+project+'/reference',ref);
      references.push(ref);
    }
    await request('chats/'+chat+'/messages',{text:modes[mode]+'\n\n'+question,mode:'Plan',auto:false,manual:false,chat_model:provider,run_model:provider,references});
    onReply();
  }
  const storage='tiller.study.'+project;
  useEffect(()=>{try{const saved=JSON.parse(localStorage.getItem(storage)||'{}');setCode(saved.code||'');setFormula(saved.formula||'');if(Object.hasOwn(modes,saved.mode))setMode(saved.mode)}catch{}},[storage]);
  function save(change:object){try{localStorage.setItem(storage,JSON.stringify({formula,code,mode,...change}))}catch{}}
  async function perform(work:()=>Promise<void>){setBusy(true);setNotice('');try{await work()}catch(e){setNotice((e as Error).message)}finally{setBusy(false)}}
  const formulaView=katex.renderToString(formula,{output:'mathml',displayMode:true,throwOnError:false,trust:false,maxExpand:256,maxSize:12});
  return <Flex direction="column" gap="3">
    <details><summary>Study with a tutor</summary><Flex direction="column" gap="2" py="2">
      <Choice label="Coaching style" value={mode} items={[[ 'tutor','Make me think'],['explain','Explain with an example'],['quiz','Quiz me'],['outline','Outline a reading'],['essay','Coach my writing']]} onChange={v=>{setMode(v as keyof typeof modes);save({mode:v})}}/>
      <TextArea aria-label="Study question or reading" value={question} maxLength={7000} placeholder="What are you working on?" onChange={e=>setQuestion(e.target.value)}/>
      {material&&<><Button variant="soft" disabled={busy} onClick={()=>void previewMaterial()}>Preview attached passage</Button>
        {previewCurrent&&<blockquote>{preview.text}</blockquote>}{previewError&&<Text role="alert">{previewError}</Text>}</>}
      <Button disabled={!chat||busy||!question.trim()||!!material&&!previewCurrent} onClick={()=>void perform(askTutor)}>Ask in this conversation</Button>
    </Flex></details>
    <details><summary>Study planner</summary><Flex direction="column" gap="2" py="2">
      <TextField.Root value={topic} aria-label="Review topic" placeholder="Exam, assignment or topic" maxLength={300} onChange={e=>setTopic(e.target.value)}/>
      <label>Remind me at (local time)<TextField.Root type="datetime-local" value={deadline} onChange={e=>setDeadline(e.target.value)}/></label>
      <Button disabled={!chat||busy||!deadline||!topic.trim()} onClick={()=>void perform(async()=>{const at=new Date(deadline),delta=at.getTime()-Date.now();if(!(delta>0&&delta<365*86400000))throw Error('Choose a future time within the next year.');await request('chats/'+chat+'/schedules',{action:'create',cron:[at.getUTCMinutes(),at.getUTCHours(),at.getUTCDate(),at.getUTCMonth()+1,'*'].join(' '),timezone:'UTC',recurring:false,prompt:'Study reminder: '+topic});setNotice('Reminder saved for '+at.toLocaleString()+'.');setDeadline('');setTopic('')})}>Schedule reminder</Button>
    </Flex></details>
    <details><summary>Math and Python scratchpad</summary><Flex direction="column" gap="2" py="2">
      <TextField.Root value={formula} aria-label="LaTeX formula" placeholder="LaTeX formula" maxLength={2000} onChange={e=>{setFormula(e.target.value);save({formula:e.target.value})}}/>
      {formula&&<div aria-label="Rendered formula" dangerouslySetInnerHTML={{__html:formulaView}}/>}
      <TextArea value={code} rows={5} aria-label="Python snippet" placeholder="Enter Python" maxLength={8000} onChange={e=>{setCode(e.target.value);save({code:e.target.value})}}/>
      <Button disabled={busy||!code.trim()} onClick={()=>void perform(async()=>{const r=await request<{code:number|null;output:string;truncated:boolean}>('projects/'+project+'/scratchpad',{code});setOutput('Exit '+(r.code??'by signal')+'\n'+r.output+(r.truncated?'\nOutput limited to 16 KiB.':''))})}>Run Python</Button>
      {output&&<pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{output}</pre>}
    </Flex></details>
    {notice&&<Text size="2" role="status">{notice}</Text>}
  </Flex>
}
