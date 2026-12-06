'use client';
import {useEffect,useState} from 'react';
import {Button,Code,Flex,Text,TextField} from '@radix-ui/themes';
import {GitHubWatches} from './github-watches';
import {Dialog,request,type Chat} from './workspace';

type Task={phase:string;task_id:string;script:string;project_dir:string;output_file:string;elapsed_ms:number;status:null|{code:number|null;signal:number|null;stopped:boolean}};
export function BackgroundTasks({chat,onClose}:{chat:Chat;onClose:()=>void}){
  const route='chats/'+chat.id+'/background';
  const [tasks,setTasks]=useState<Task[]>([]),[command,setCommand]=useState(''),[problem,setProblem]=useState(''),[busy,setBusy]=useState(false);
  const [output,setOutput]=useState<{id:string;text:string;truncated:boolean}>();
  const [path,setPath]=useState(''),[interval,setIntervalSeconds]=useState(5),[timeout,setTimeoutSeconds]=useState(600);
  const outputId=output?.id;
  const [revision,setRevision]=useState(0);
  useEffect(()=>{
    const cancel=new AbortController();let timer:ReturnType<typeof setTimeout>;
    async function poll(){
      try{const result=await request<{tasks:Task[]}>(route,undefined,undefined,cancel.signal);if(!cancel.signal.aborted)setTasks(result.tasks);
        if(outputId&&!cancel.signal.aborted){const tail=await request<{text:string;truncated:boolean}>(route,{action:'output',task_id:outputId},undefined,cancel.signal);if(!cancel.signal.aborted)setOutput({id:outputId,...tail});}}
      catch(e){if(!cancel.signal.aborted)setProblem((e as Error).message);}
      finally{if(!cancel.signal.aborted)timer=setTimeout(poll,1200);}
    }
    void poll();return ()=>{cancel.abort();clearTimeout(timer);};
  },[route,revision,outputId]);
  async function act(data:object){
    setBusy(true);setProblem('');
    try{await request(route,data);setRevision(n=>n+1);return true;}
    catch(e){setProblem((e as Error).message);return false;}finally{setBusy(false);}
  }
  return <Dialog title="Background tasks" subtitle={chat.title} onClose={onClose} maxWidth="620px">
    <Flex direction="column" gap="3" style={{overflowY:'auto',maxHeight:'68vh'}}>
      <Text size="2">Commands run in a read-only mount of this project. This chat receives the exit status when it is idle.</Text>
      <form onSubmit={async e=>{e.preventDefault();if(await act({action:'start',command}))setCommand('');}}>
        <Flex gap="2"><TextField.Root aria-label="Background command" placeholder="Enter a project command" value={command} maxLength={8000} style={{flex:1}} onChange={e=>setCommand(e.target.value)}/><Button disabled={busy||!command.trim()}>Start task</Button></Flex>
      </form>
      <GitHubWatches chat={chat.id}/>
      <details><summary>Watch for a project file</summary><form onSubmit={async e=>{e.preventDefault();if(await act({action:'watch',path,interval_seconds:interval,timeout_seconds:timeout}))setPath('');}}>
        <Flex direction="column" gap="2" mt="2"><TextField.Root aria-label="Watched project path" required placeholder="build/report.pdf" value={path} onChange={e=>setPath(e.target.value)}/>
        <Flex wrap="wrap" gap="2"><label>Poll seconds<TextField.Root type="number" min="1" max="300" required value={interval} onChange={e=>setIntervalSeconds(Number(e.target.value))}/></label>
        <label>Timeout seconds<TextField.Root type="number" min="1" max="86400" required value={timeout} onChange={e=>setTimeoutSeconds(Number(e.target.value))}/></label></Flex>
        <Button size="1" disabled={busy||!path.trim()}>Watch file</Button></Flex></form></details>
      {problem&&<Text role="alert" color="red" size="2">{problem}</Text>}
      {[...tasks].reverse().map(t=><Flex key={t.task_id} direction="column" gap="1">
        <Code style={{overflowWrap:'anywhere'}}>{t.script}</Code><Text size="1">{t.status?(t.status.stopped?'Stopped':t.status.code!=null?'Exit '+t.status.code:'Signal '+t.status.signal):t.phase==='starting'?'Awaiting first output':'Running'} · {(t.elapsed_ms/1000).toFixed(1)} s · {t.project_dir}</Text>
        <Flex gap="2"><Button size="1" variant="ghost" onClick={async()=>{try{const result=await request<{text:string;truncated:boolean}>(route,{action:'output',task_id:t.task_id});setOutput({id:t.task_id,...result});}catch(e){setProblem((e as Error).message);}}}>{output?.id===t.task_id?'Refresh output':'View output'}</Button></Flex>
        {output?.id===t.task_id&&<div>{output.truncated&&<Text size="1">Last 16 KiB</Text>}<pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{output.text||(t.status?'Task finished without output.':'Waiting for output…')}</pre></div>}
        {!t.status&&<Button variant="ghost" color="red" style={{alignSelf:'start'}} disabled={busy} onClick={()=>void act({action:'stop',task_id:t.task_id})}>Stop task</Button>}
      </Flex>)}
    </Flex>
  </Dialog>;
}
