'use client';

import { useEffect, useState } from 'react';
import { Badge, Box, Button, Card, Code, Flex, Text, TextArea } from '@radix-ui/themes';
import { FileText } from 'lucide-react';
import { Dialog, ProviderPicker, request, type Run } from './workspace';
import { RunHtmlPreview } from './run-html-preview';
import { ManageCheckoutButton } from './checkout-storage';

type Handoff = {
  cwd:string; project:string|null; checkout_available:boolean; workspace_run:boolean; checks:string;
  test_command:string|null; model_review:string|null; output_count:number;
  manifest_version:string|null;
  outputs:{path:string;readable:boolean;matches_project:boolean}[];
};

export function RunHandoff({run,revision,compact,onFile,onChanges,onApplied}:{
  run:Run;revision:number;compact?:boolean;onFile?:(path:string,working?:boolean)=>void;onChanges:()=>void;onApplied:()=>void;
}) {
  const [info,setInfo]=useState<Handoff>();
  const [failure,setFailure]=useState(false);
  const [confirm,setConfirm]=useState<Handoff>();
  const [applying,setApplying]=useState(false);
  const [applyProblem,setApplyProblem]=useState('');
  const [revising,setRevising]=useState(false);
  const [feedback,setFeedback]=useState('');
  const [revisionModel,setRevisionModel]=useState(run.model);
  const [htmlPreview,setHtmlPreview]=useState<{path:string;working:boolean}>();
  useEffect(()=>{
    let current=true;
    void request<Handoff>(`runs/${run.id}/handoff`).then(value=>{
      if(current){setInfo(value);setFailure(false);}
    }).catch(()=>{if(current)setFailure(true);});
    return ()=>{current=false;};
  },[run.id,run.status,revision]);
  if(!info)return <Text size="2" color="gray">{failure?'Run details are unavailable.':'Loading run details…'}</Text>;
  const outputs=compact?info.outputs.slice(0,4):info.outputs;
  const direct=run.delivery==='direct';
  const retryChecks=info.workspace_run&&run.status==='Blocked'&&info.checks.startsWith('Project checks failed.')&&run.verified_files?.length===info.output_count;
  const ready=(info.workspace_run||info.checkout_available)&&!!info.project&&info.output_count>0&&(retryChecks||run.status==='Ready to apply'||
    run.status==='Completed'&&!run.delivery&&(!run.verified_files?.length||run.verified_files.length<info.output_count));
  async function apply(){
    if(applying||!confirm)return;
    setApplying(true);setApplyProblem('');
    try{
      await request(`runs/${run.id}/changes`,{all:true,destination:confirm.project,manifest_version:confirm.manifest_version});
      setConfirm(undefined);onApplied();
    }catch(problem){setApplyProblem((problem as Error).message);onApplied();}
    finally{setApplying(false);}
  }
  async function revise(){
    if(applying||!feedback.trim())return;
    setApplying(true);setApplyProblem('');
    try{
      await request(`runs/${run.id}/revise`,{feedback,model:revisionModel});
      setRevising(false);setFeedback('');onApplied();
    }catch(problem){setApplyProblem((problem as Error).message);}
    finally{setApplying(false);}
  }
  return <Card size="1" style={{maxWidth:'100%',width:'100%',overflowWrap:'anywhere'}}>
    <Flex direction="column" gap="2" aria-label="Run handoff">
      <Box><Text as="div" size="2" weight="medium">Agent working folder</Text><Code size="1" style={{whiteSpace:'normal'}}>{info.cwd}</Code>
        {!info.workspace_run&&!info.checkout_available&&<Text as="div" size="1" color="gray">Checkout unavailable</Text>}
      </Box>
      {!info.workspace_run&&<Flex><ManageCheckoutButton runId={run.id} onChanged={onApplied}/></Flex>}
      {info.project&&!info.workspace_run&&<Box><Text as="div" size="2" weight="medium">Working project</Text><Code size="1" style={{whiteSpace:'normal'}}>{info.project}</Code></Box>}
      {outputs.map(output=>{
        const verified=info.workspace_run?output.matches_project:run.verified_files?.includes(output.path);
        return <Flex key={output.path} align="center" gap="2" wrap="wrap">
        {output.readable&&onFile&&!info.workspace_run
          ?<Button size="2" variant="ghost" type="button" style={{margin:0,maxWidth:'100%'}} onClick={()=>onFile(output.path)}>
            <FileText size={15}/><Text truncate>{output.path}</Text>
          </Button>
          :<Text size="2">{output.path}</Text>}
        {(output.matches_project||verified||direct&&output.readable)&&onFile
          ?<Button size="1" variant="soft" color="gray" onClick={()=>onFile(output.path,true)}>Open in working project</Button>
          :<Badge color={verified?'green':'gray'}>{verified?'Verified in working project':output.matches_project?'Matches working project':output.readable?(direct?'Edited in working folder':'In run checkout'):info.workspace_run&&run.status==='Ready to apply'?'Proposed change':'Preview unavailable'}</Badge>}
        {run.project_id&&(output.readable||verified)&&/\.html?$/i.test(output.path)&&
          <>
            <Button size="1" variant="soft" color="gray" aria-label={`Check HTML rendering for ${output.path}`}
              title={direct||output.matches_project||!output.readable?'Check the working project copy':'Check the run checkout copy'}
              onClick={()=>setHtmlPreview({path:output.path,working:direct||output.matches_project||!output.readable})}>Check HTML rendering</Button>
            {verified&&output.readable&&!output.matches_project&&<Button size="1" variant="ghost" color="gray"
              aria-label={`Check working copy rendering for ${output.path}`}
              onClick={()=>setHtmlPreview({path:output.path,working:true})}>Check working copy</Button>}
          </>}
      </Flex>})}
      {info.output_count>outputs.length&&<Text size="1" color="gray">{info.output_count-outputs.length} more changed files</Text>}
      {(info.checks||info.model_review)&&<Box>
        <Text as="div" size="2" weight="medium">Verification</Text>
        {info.checks&&<Text as="div" size="1" color="gray">{info.checks}</Text>}
        {info.test_command&&<Code size="1" style={{whiteSpace:'normal'}}>{info.test_command}</Code>}
        {!info.test_command&&info.checks.startsWith('Checks')&&<Text as="div" size="1" color="gray">The test command was not recorded for this run.</Text>}
        {info.model_review&&<Text as="div" size="1" color="gray">Model review · {info.model_review}</Text>}
      </Box>}
      {!!run.verified_files?.length&&<Text size="2" color="green" role="status">Verified in working project · {run.verified_files.length} of {info.output_count} changed files</Text>}
      {run.project_id&&htmlPreview&&<RunHtmlPreview projectId={run.project_id} runId={run.id} {...htmlPreview} onClose={()=>setHtmlPreview(undefined)}/>}
      {ready&&<Flex gap="2" wrap="wrap">
        <Button size="2" disabled={!info.manifest_version} onClick={()=>{setApplyProblem('');setConfirm(info);}}>{retryChecks?'Retry verification':'Apply to project'}</Button>
        <Button size="2" variant="soft" color="gray" onClick={onChanges}>Review changes</Button>
        {run.status==='Ready to apply'&&!run.verified_files?.length&&
          <Button size="2" variant="ghost" color="gray" onClick={()=>{setApplyProblem('');setRevising(true);}}>Request revision</Button>}
      </Flex>}
      {revising&&<Dialog title="Request a revision" onClose={()=>{if(!applying)setRevising(false);}}>
        <Flex direction="column" gap="2">
          <Text size="2" color="gray">{info.workspace_run?"Send feedback to revise the proposed patch.":"Send feedback to the same run checkout."}</Text>
          <TextArea aria-label="Review feedback" value={feedback} rows={4} maxLength={2000} autoFocus onChange={event=>setFeedback(event.target.value)}/>
          <Flex align="center" justify="between" gap="2">
            <ProviderPicker size="2" label="Revision model" value={revisionModel} onChange={setRevisionModel}/>
            <Button size="2" disabled={applying||!feedback.trim()} onClick={()=>void revise()}>Send revision</Button>
          </Flex>
          {applyProblem&&<Text size="2" role="alert" color="red">{applyProblem}</Text>}
        </Flex>
      </Dialog>}
      {confirm&&<Dialog title={retryChecks?'Retry project verification':'Apply run changes'} onClose={()=>{if(!applying)setConfirm(undefined);}}>
        <Flex direction="column" gap="2">
          <Text size="2">{retryChecks?'Verify':'Apply'} {confirm.output_count} changed {confirm.output_count===1?'file':'files'} to</Text>
          <Code size="1" style={{whiteSpace:'normal',overflowWrap:'anywhere'}}>{confirm.project}</Code>
          {confirm.outputs.slice(0,8).map(output=><Text key={output.path} size="1" style={{overflowWrap:'anywhere'}}>{output.path}</Text>)}
          {confirm.output_count>8&&<Text size="1" color="gray">And {confirm.output_count-8} more files</Text>}
          {applyProblem&&<Text size="2" color="red" role="alert">{applyProblem}</Text>}
          <Flex gap="2" justify="end">
            <Button variant="soft" color="gray" size="2" disabled={applying} onClick={()=>setConfirm(undefined)}>Cancel</Button>
            <Button size="2" disabled={applying} onClick={()=>void apply()}>{applying?'Verifying…':retryChecks?'Verify again':'Apply and verify'}</Button>
          </Flex>
        </Flex>
      </Dialog>}
    </Flex>
  </Card>;
}
