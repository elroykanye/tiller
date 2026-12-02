'use client';

import { useEffect, useState } from 'react';
import { Badge, Box, Button, Card, Code, Flex, Text } from '@radix-ui/themes';
import { FileText } from 'lucide-react';
import { request, type Run } from './workspace';

type Handoff = {
  cwd:string; project:string|null; checkout_available:boolean; checks:string;
  test_command:string|null; model_review:string|null; output_count:number;
  outputs:{path:string;readable:boolean;matches_project:boolean}[];
};

export function RunHandoff({run,revision,compact,onFile,onChanges}:{
  run:Run;revision:number;compact?:boolean;onFile?:(path:string,working?:boolean)=>void;onChanges:()=>void;
}) {
  const [info,setInfo]=useState<Handoff>();
  const [failure,setFailure]=useState(false);
  useEffect(()=>{
    let current=true;
    void request<Handoff>(`runs/${run.id}/handoff`).then(value=>{
      if(current){setInfo(value);setFailure(false);}
    }).catch(()=>{if(current)setFailure(true);});
    return ()=>{current=false;};
  },[run.id,run.status,revision]);
  if(!info)return <Text size="2" color="gray">{failure?'Run details are unavailable.':'Loading run details…'}</Text>;
  const outputs=compact?info.outputs.slice(0,4):info.outputs;
  return <Card size="1" style={{maxWidth:'100%',width:'100%',overflowWrap:'anywhere'}}>
    <Flex direction="column" gap="2" aria-label="Run handoff">
      <Box><Text as="div" size="2" weight="medium">Agent working folder</Text><Code size="1" style={{whiteSpace:'normal'}}>{info.cwd}</Code>
        {!info.checkout_available&&<Text as="div" size="1" color="gray">Checkout unavailable</Text>}
      </Box>
      {info.project&&<Box><Text as="div" size="2" weight="medium">Working project</Text><Code size="1" style={{whiteSpace:'normal'}}>{info.project}</Code></Box>}
      {outputs.map(output=><Flex key={output.path} align="center" gap="2" wrap="wrap">
        {output.readable&&onFile
          ?<Button size="2" variant="ghost" type="button" style={{margin:0,maxWidth:'100%'}} onClick={()=>onFile(output.path)}>
            <FileText size={15}/><Text truncate>{output.path}</Text>
          </Button>
          :<Text size="2">{output.path}</Text>}
        {output.readable&&output.matches_project&&onFile
          ?<Button size="1" variant="soft" color="gray" onClick={()=>onFile(output.path,true)}>Open in working project</Button>
          :<Badge color="gray">{output.matches_project?'Matches working project':output.readable?'In run checkout':'Preview unavailable'}</Badge>}
      </Flex>)}
      {info.output_count>outputs.length&&<Text size="1" color="gray">{info.output_count-outputs.length} more changed files</Text>}
      {(info.checks||info.model_review)&&<Box>
        <Text as="div" size="2" weight="medium">Verification</Text>
        {info.checks&&<Text as="div" size="1" color="gray">{info.checks}</Text>}
        {info.test_command&&<Code size="1" style={{whiteSpace:'normal'}}>{info.test_command}</Code>}
        {!info.test_command&&info.checks.startsWith('Checks')&&<Text as="div" size="1" color="gray">The test command was not recorded for this run.</Text>}
        {info.model_review&&<Text as="div" size="1" color="gray">Model review · {info.model_review}</Text>}
      </Box>}
      {info.project&&info.output_count>0&&run.status==='Completed'&&<Flex><Button size="2" variant="soft" onClick={onChanges}>Review and apply</Button></Flex>}
    </Flex>
  </Card>;
}
