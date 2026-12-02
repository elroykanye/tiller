'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { Button, Callout, Flex, ScrollArea, Separator, Switch, Text, TextField } from '@radix-ui/themes';
import { ArrowDown, ArrowUp, FolderOpen } from 'lucide-react';
import { Choice, Dialog, Glyph, request, type Project, type ProjectRouting } from './workspace';

type ProjectAction={action:'rename';name:string}|{action:'relocate';path:string}|{action:'link_backup';project_id:string}|{action:'archive';archived:boolean}|{action:'move';direction:'up'|'down'}|{action:'run_limit';limit:number}|{action:'routing';routing:ProjectRouting};

export function ProjectManager({projects,active,onUpdate,onClose}:{
  projects:Project[];active:string;onUpdate:(projects:Project[])=>void;onClose:()=>void;
}) {
  const [selected,setSelected]=useState(active);
  const current=projects.find(project=>project.id===selected);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const visible=projects.filter(project=>!project.archived);
  const archived=projects.filter(project=>project.archived);

  async function update(id:string,action:ProjectAction) {
    if(busy)return;
    setBusy(true);setError('');
    try {
      const result=await request<{projects:Project[]}>(`projects/${id}`,action);
      onUpdate(result.projects);
    } catch(failure){setError((failure as Error).message);}
    finally{setBusy(false);}
  }

  return <Dialog title="Manage projects" maxWidth="590px" onClose={onClose}>
    <Flex direction="column" gap="2">
      <ScrollArea style={{maxHeight:200}}><Flex direction="column" gap="1" p="1">
        {visible.map((project,index)=><Flex key={project.id} align="center" gap="1">
          <Button variant={selected===project.id?'soft':'ghost'} color="gray" size="1" onClick={()=>setSelected(project.id)}
            style={{flex:1,margin:0,justifyContent:'start',minWidth:0}}><Text truncate>{project.name}</Text></Button>
          <Glyph label={'Move '+project.name+' up'} disabled={busy||index===0} onClick={()=>void update(project.id,{action:'move',direction:'up'})}><ArrowUp size={13}/></Glyph>
          <Glyph label={'Move '+project.name+' down'} disabled={busy||index===visible.length-1} onClick={()=>void update(project.id,{action:'move',direction:'down'})}><ArrowDown size={13}/></Glyph>
        </Flex>)}
        {archived.length>0&&<Text size="1" color="gray" mt="1">Archived projects</Text>}
        {archived.map(project=><Flex key={project.id} gap="2" align="center" justify="between">
          <Text size="1" truncate>{project.name}</Text>
          <Button size="1" variant="soft" disabled={busy} onClick={()=>project.backup_folder!==undefined?setSelected(project.id):void update(project.id,{action:'archive',archived:false})}>{project.backup_folder!==undefined?'Locate':'Restore'} {project.name}</Button>
        </Flex>)}
        {!projects.length&&<Text size="2" color="gray">Add a project to start.</Text>}
      </Flex></ScrollArea>
      {current&&(!current.archived||current.backup_folder!==undefined)&&<><Separator size="4"/><ProjectEditor key={current.id+current.name+current.root} project={current} activeProjects={visible} busy={busy}
        update={action=>update(current.id,action)} report={setError}/></>}
      {error&&<Callout.Root size="1" color="red" role="alert"><Callout.Text>{error}</Callout.Text></Callout.Root>}
    </Flex>
  </Dialog>;
}

function ProjectEditor({project,activeProjects,busy,update,report}:{
  project:Project;activeProjects:Project[];busy:boolean;update:(action:ProjectAction)=>Promise<void>;report:(message:string)=>void;
}) {
  const [link,setLink]=useState('');
  const [name,setName]=useState(project.name);
  const [path,setPath]=useState(project.root);
  const [missing,setMissing]=useState(false);
  const [browsing,setBrowsing]=useState(false);
  const [archive,setArchive]=useState(false);

  useEffect(()=>{
    if(project.backup_folder!==undefined)return;
    let current=true;
    void request(`projects/${project.id}/git`).catch(()=>{if(current)setMissing(true);});
    return ()=>{current=false;};
  },[project.id,project.root,project.backup_folder]);

  async function browse() {
    setBrowsing(true);report('');
    try {
      const result=await request<{path?:string}>('desktop/pick-folder',{}, {'x-tiller-desktop':'pick-folder'});
      if(result.path)setPath(result.path);
    } catch(failure){report((failure as Error).message);}
    finally{setBrowsing(false);}
  }

  function rename(event:FormEvent) {
    event.preventDefault();
    if(name.trim()&&name.trim()!==project.name)void update({action:'rename',name});
  }

  return <Flex direction="column" gap="2">
    {project.backup_folder===undefined&&<form onSubmit={rename}><Flex gap="2" align="center">
      <TextField.Root size="1" value={name} maxLength={80} aria-label="Project name" onChange={event=>setName(event.target.value)} style={{flex:1}}/>
      <Button size="1" variant="soft" disabled={busy||!name.trim()||name.trim()===project.name}>Rename project</Button>
    </Flex></form>}
    {project.backup_folder&&<Text size="1" color="gray" style={{overflowWrap:'anywhere'}}>Previous folder {project.backup_folder}</Text>}
    <Flex gap="2" align="center">
      <TextField.Root size="1" value={path} aria-label="Project folder" onChange={event=>setPath(event.target.value)} style={{flex:1}}/>
      {location.protocol==='tiller:'&&<Button size="1" variant="soft" disabled={browsing} onClick={()=>void browse()}><FolderOpen size={13}/> Browse</Button>}
      <Button size="1" variant="soft" disabled={busy||!path.trim()||path.trim()===project.root} onClick={()=>void update({action:'relocate',path})}>Locate project</Button>
    </Flex>
    {project.backup_folder!==undefined&&activeProjects.length>0&&<Flex gap="2" align="center" wrap="wrap">
      <Choice size="1" label="Existing project" value={link||'choose'} items={[[ 'choose','Choose an existing project' ],...activeProjects.map(entry=>[entry.id,entry.name] as const)]}
        onChange={value=>setLink(value==='choose'?'':value)}/>
      <Button size="1" variant="soft" disabled={busy||!link} onClick={()=>void update({action:'link_backup',project_id:link})}>Link history</Button>
    </Flex>}
    {project.backup_folder===undefined&&<Flex gap="2" align="center">
      <Text size="2">Simultaneous runs</Text>
      <Choice size="1" label="Simultaneous runs" value={String(project.run_limit??2)}
        items={['1','2','3','4'].map(value=>[value,value])}
        onChange={value=>void update({action:'run_limit',limit:Number(value)})}/>
    </Flex>}
    {project.backup_folder===undefined&&<RoutingSettings key={project.id+JSON.stringify(project.routing)} routing={project.routing}
      busy={busy} onSave={routing=>void update({action:'routing',routing})}/>}
    {missing&&<Text size="1" color="amber">Tiller could not read the Git folder. Browse to its current location.</Text>}
    {project.backup_folder===undefined&&<Flex align="center" gap="2">
      {archive?<><Text size="1">Remove this project from the picker and keep its chats and runs?</Text>
        <Button size="1" variant="soft" color="gray" onClick={()=>setArchive(false)}>Cancel</Button>
        <Button size="1" variant="soft" color="red" disabled={busy} onClick={()=>void update({action:'archive',archived:true})}>Confirm archive</Button></>
        :<Button size="1" variant="soft" color="gray" onClick={()=>setArchive(true)}>Archive project</Button>}
    </Flex>}
  </Flex>;
}


function RoutingSettings({routing,busy,onSave}:{routing?:ProjectRouting;busy:boolean;onSave:(routing:ProjectRouting)=>void}) {
  const [fallback,setFallback]=useState(routing?.switch_on_limit??false);
  const [budget,setBudget]=useState(String(routing?.token_budget??''));
  const validBudget=budget===''||(/^\d+$/.test(budget)&&Number(budget)>=1&&Number(budget)<=100_000_000);
  const edited=fallback!==(routing?.switch_on_limit??false)||budget!==String(routing?.token_budget??'');
  return <form onSubmit={event=>{
    event.preventDefault();
    if(validBudget&&edited&&!busy)onSave({switch_on_limit:fallback,token_budget:budget===''?undefined:Number(budget)});
  }}>
    <Flex direction="column" gap="2" aria-label="Model routing" role="group">
      <Text as="label" size="2"><Flex as="span" align="center" gap="2">
        <Switch size="1" checked={fallback} onCheckedChange={setFallback}/> Switch models on a provider limit
      </Flex></Text>
      <Flex align="center" gap="2" wrap="wrap">
        <TextField.Root size="1" inputMode="numeric" aria-label="Per-run token budget" aria-invalid={!validBudget}
          placeholder="Per-run token budget" value={budget} onChange={event=>setBudget(event.target.value)}/>
        <Button type="submit" size="1" variant="soft" disabled={busy||!edited||!validBudget}>Save routing</Button>
      </Flex>
      <Text size="1" color={validBudget?'gray':'red'}>
        {validBudget?'Optional. Tiller checks Pi’s token counts before opening another turn. Counts can include estimates.':'Use a whole number between 1 and 100,000,000.'}
      </Text>
    </Flex>
  </form>;
}
