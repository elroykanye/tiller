'use client';

import { useEffect, useState } from 'react';
import { Button, Callout, Checkbox, Code, Flex, Text } from '@radix-ui/themes';
import { Dialog, Patch, request, type Run } from './workspace';

export function RunChanges({run,wrap,onApplied}:{run:Run;wrap:boolean;onApplied:()=>void}) {
  const [paths,setPaths]=useState<string[]>();
  const [destination,setDestination]=useState('');
  const [selected,setSelected]=useState<string[]>([]);
  const [file,setFile]=useState<string>();
  const [fileDiff,setFileDiff]=useState<{patch:string;truncated:boolean;version?:string|null}>();
  const [versions,setVersions]=useState<Record<string,string>>({});
  const [fileProblem,setFileProblem]=useState('');
  const [problem,setProblem]=useState('');
  const [applied,setApplied]=useState<string[]>(run.verified_files||[]);
  const [confirm,setConfirm]=useState(false);
  const [busy,setBusy]=useState(false);
  const direct=run.delivery==='direct';
  const ready=!direct&&['Ready to apply','Completed'].includes(run.status)&&run.mode==='Build'&&!!run.project_id;
  const endpoint=`runs/${run.id}/changes`;
  useEffect(()=>{
    if(!ready)return;
    let current=true;
    void request<{paths:string[];destination:string}>(endpoint).then(result=>{if(current){setPaths(result.paths);setDestination(result.destination);}})
      .catch(error=>{if(current)setProblem((error as Error).message);});
    return ()=>{current=false;};
  },[endpoint,ready]);
  useEffect(()=>{
    if(!file)return;
    let current=true;
    const query=new URLSearchParams({path:file});
    void request<{patch:string;truncated:boolean;version?:string|null}>(`${endpoint}?${query}`).then(result=>{
      if(!current)return;
      setFileDiff(result);
      if(result.version)setVersions(previous=>({...previous,[file]:result.version!}));
    })
      .catch(error=>{if(current)setFileProblem((error as Error).message);});
    return ()=>{current=false;};
  },[endpoint,file]);

  async function apply() {
    if(busy||!selected.length)return;
    setBusy(true);setProblem('');
    try {
      const reviewed=Object.fromEntries(selected.map(path=>[path,versions[path]]));
      const result=await request<{applied:string[]}>(endpoint,{reviewed,destination});
      setApplied(previous=>Array.from(new Set([...previous,...result.applied])));
      setSelected([]);setConfirm(false);onApplied();
    } catch(error){setConfirm(false);setFile(undefined);setVersions({});setSelected([]);setProblem((error as Error).message);onApplied();}
    finally{setBusy(false);}
  }

  if(direct){
    const paths=[...new Set(Object.values(run.tool_activity||{}).flatMap(activity=>
      (activity.tool==='write'||activity.tool==='edit')&&activity.failed===false&&activity.path?[activity.path]:[]))];
    return <Flex role="region" aria-label="Run changes" direction="column" gap="2" p="2">
      <Text size="2">{paths.length?'Files Pi edited in the working folder':'No successful file edits recorded yet.'}</Text>
      {paths.map(path=><Code key={path} size="1" style={{overflowWrap:'anywhere'}}>{path}</Code>)}
    </Flex>;
  }
  if(!ready)return <Patch run={run} wrap={wrap}/>;
  return <Flex role="region" aria-label="Run changes" direction="column" gap="2" p="2">
    {problem&&<Callout.Root size="1" color="red" role="alert"><Callout.Text>{problem}</Callout.Text></Callout.Root>}
    {!!applied.length&&<Text size="1" color="green" role="status">Applied {applied.length} {applied.length===1?'file':'files'} to the project.</Text>}
    {!!paths?.length&&<Flex direction="column" gap="1">
      {paths.map(path=><Flex align="center" gap="2" key={path}>
        <Checkbox aria-label={'Select '+path} checked={selected.includes(path)} disabled={applied.includes(path)||!Object.hasOwn(versions,path)}
          onCheckedChange={value=>setSelected(previous=>value?[...previous,path]:previous.filter(item=>item!==path))}/>
        <Button type="button" size="1" variant={file===path?'soft':'ghost'} style={{maxWidth:'90%',margin:0,justifyContent:'start',minWidth:0}}
          onClick={()=>{setFileDiff(undefined);setFileProblem('');setFile(previous=>previous===path?undefined:path);}}>
          <Code size="1" truncate>{path}</Code>
        </Button>
      </Flex>)}
      {!selected.length&&<Text size="1" color="gray">Open a file’s diff before selecting it.</Text>}
      <Button size="1" disabled={!selected.length} onClick={()=>setConfirm(true)}>Apply selected files{selected.length?' ('+selected.length+')':''}</Button>
    </Flex>}
    {fileProblem&&<Text size="1" color="red" role="alert">{fileProblem}</Text>}
    {fileDiff?.truncated&&<Text size="1" color="amber">This diff exceeds the preview limit and can’t be applied here.</Text>}
    {file?fileDiff?<Patch run={{...run,patch:fileDiff.patch}} wrap={wrap}/>:!fileProblem&&<Text size="1" color="gray">Loading change…</Text>:<Patch run={run} wrap={wrap}/>}
    {confirm&&<Dialog title="Apply changes to project" onClose={()=>{if(!busy)setConfirm(false);}}>
      <Flex direction="column" gap="2">
        <Text size="2">Apply these changes to the working project. Git keeps the changes unstaged and rejects overlaps.</Text>
        <Code size="1" style={{whiteSpace:'normal',overflowWrap:'anywhere'}}>{destination}</Code>
        {selected.map(path=><Code key={path} size="1" style={{overflowWrap:'anywhere'}}>{path}</Code>)}
        <Flex gap="2" justify="end">
          <Button variant="soft" color="gray" size="1" disabled={busy} onClick={()=>setConfirm(false)}>Cancel</Button>
          <Button size="1" disabled={busy} onClick={()=>void apply()}>{busy?'Applying…':'Apply to project'}</Button>
        </Flex>
      </Flex>
    </Dialog>}
  </Flex>;
}
