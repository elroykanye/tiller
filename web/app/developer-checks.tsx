'use client';
import {useEffect,useState} from 'react';
import {Button} from '@radix-ui/themes';
import {DeveloperVerification,type OwnedTask} from './workbench-appearance';
import {request,type Run} from './workspace';

type Handoff={manifest_version:string|null;outputs:{path:string;matches_project:boolean}[];test_command?:string};
type Receipt={receipt:{revision:string};task:{task_id:string;chat_id:string;script:string;project_dir:string;elapsed_ms:number;status?:{code:number|null;signal:number|null;stopped:boolean}}};
export function DeveloperChecks({run,onOpen,onChanges,onOpenChat}:{run:Run;onOpen:(path:string)=>void;onChanges:()=>void;onOpenChat:(id:string)=>void}){
  const [handoff,setHandoff]=useState<Handoff>(),[tasks,setTasks]=useState<OwnedTask[]>([]),[selected,setSelected]=useState(''),[file,setFile]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[refresh,setRefresh]=useState(0);
  const base='runs/'+run.id, background='chats/'+run.chat_id+'/background';
  useEffect(()=>{
    const c=new AbortController();let timer:ReturnType<typeof setTimeout>;
    async function read(){
      try{
        const [h,b]=await Promise.all([request<Handoff>(base+'/handoff',undefined,undefined,c.signal),request<{rows:Receipt[]}>(base+'/verification-tasks',undefined,undefined,c.signal)]);
        const rows:OwnedTask[]=b.rows.filter(row=>row.receipt.revision===h.manifest_version).map(({task:t})=>({id:t.task_id,ownerChatId:t.chat_id,cwd:t.project_dir,command:t.script,elapsedMs:t.elapsed_ms,phase:t.status?(t.status.stopped?'stopped':'finished'):'running',exitCode:t.status?.code??undefined,signal:t.status?.signal??undefined}));
        const inspected=rows.find(row=>row.id===selected);
        if(inspected){const output=await request<{text:string}>(background,{action:'output',task_id:inspected.id},undefined,c.signal);inspected.output=output.text;}
        if(!c.signal.aborted){setHandoff(h);setTasks(rows);}
      }catch(e){if(!c.signal.aborted)setError((e as Error).message)}
      finally{if(!c.signal.aborted)timer=setTimeout(read,3000)}
    }
    void read();return()=>{c.abort();clearTimeout(timer)}
  },[base,background,selected,refresh]);
  async function perform(work:()=>Promise<void>){setBusy(true);setError('');try{await work();setRefresh(n=>n+1)}catch(e){setError((e as Error).message)}finally{setBusy(false)}}
  const patch=handoff?.manifest_version?{id:run.id,revision:handoff.manifest_version,files:handoff.outputs.map(o=>({id:o.path,path:o.path}))}:undefined;
  return <DeveloperVerification scope={{projectId:run.project_id||'',sessionId:run.chat_id}} patch={patch} fileId={file} tasks={tasks} taskId={selected} operation={{pending:busy,error}}
    apply={<Button size="1" variant="soft" onClick={onChanges}>Review changes</Button>}
    onSelectFile={id=>{setFile(id);onOpen(id)}} onSelectTask={setSelected} onOpenChat={onOpenChat}
    onVerify={handoff?.test_command?({revision})=>void perform(async()=>{const result=await request<{task:string}>(base+'/verification-tasks',{revision});setSelected(result.task)}):undefined}
    onStopTask={({taskId})=>void perform(async()=>{await request(background,{action:'stop',task_id:taskId})})}/>;
}
