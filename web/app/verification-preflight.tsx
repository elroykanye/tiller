'use client';

import {useState} from 'react';
import {Button, Callout, Code, Flex, Text} from '@radix-ui/themes';

type Input={path:string;revision?:string;command:string};
type Preset={label:string;command:string;note:string;missing:string[]};
export type VerificationReport={
  revision:string|null;sandbox_ready:boolean;runtimes:Record<string,string>;presets:Preset[];missing:string[];recognized:boolean;
};

export function VerificationPreflight({path,revision,command,load,onSelect,pins,onPin}:Input&{
  load:(input:Input)=>Promise<VerificationReport>;onSelect?:(value:string)=>void;
  pins?:Record<string,string>;onPin?:(tool:string,version:string|undefined)=>void;
}) {
  const key=JSON.stringify([path.trim(),revision?.trim()]);
  const [result,setResult]=useState<{key:string;command:string;report:VerificationReport}>();
  const [failure,setFailure]=useState<{key:string;message:string}>();
  const [busy,setBusy]=useState(false);
  const report=result?.key===key?result.report:undefined;
  const preset=report?.presets.find(item=>item.command===command.trim());
  const measured=result?.command===command.trim();
  const missing=preset?.missing??(measured?report?.missing:undefined);
  const recognized=!!preset||(measured&&report?.recognized);

  async function inspect(){
    setBusy(true);setFailure(undefined);setResult(undefined);
    try {
      const report=await load({path:path.trim(),revision:revision?.trim()||undefined,command:command.trim()});
      setResult({key,command:command.trim(),report});
    } catch(error){setFailure({key,message:(error as Error).message});}
    finally{setBusy(false);}
  }

  return <Flex direction="column" gap="2" mt="1">
    <Flex><Button type="button" size="1" variant="soft" color="gray" disabled={busy||!path.trim()} onClick={()=>void inspect()}>
      {busy?'Checking sandbox…':onSelect?'Suggest test commands':'Check test setup'}
    </Button></Flex>
    {failure?.key===key&&<Callout.Root size="1" color="red" role="alert"><Callout.Text>{failure.message}</Callout.Text></Callout.Root>}
    {report&&<Flex role="region" aria-label="Test setup" direction="column" gap="2">
      <Text size="1" color="gray">{report.revision?<>Committed files at <Code size="1">{report.revision.slice(0,12)}</Code></>:'Files in the working folder'}</Text>
      {report.sandbox_ready?<Text size="1" color="gray">Test sandbox ready.</Text>:
        <Callout.Root size="1" color="amber"><Callout.Text>The test sandbox could not start. Check Bubblewrap in Connections.</Callout.Text></Callout.Root>}
      {Object.keys(report.runtimes).length>0&&<Flex gap="1" wrap="wrap">
        {Object.entries(report.runtimes).map(([tool,version])=>onPin
          ?<Button size="1" type="button" variant={pins?.[tool]===version?'solid':'soft'} key={tool}
            aria-label={'Pin '+tool+' version'} aria-pressed={pins?.[tool]===version}
            onClick={()=>onPin(tool,pins?.[tool]===version?undefined:version)}>{tool} {version}</Button>
          :<Code size="1" key={tool}>{tool} {version}</Code>)}
      </Flex>}
      {report.sandbox_ready&&Object.entries(pins??{}).filter(([tool,version])=>report.runtimes[tool]!==version)
        .map(([tool,version])=><Text key={tool} size="1" color="amber">{tool} is pinned to {version}. Found {report.runtimes[tool]||'no available runtime'}.</Text>)}
      {report.sandbox_ready&&!!command.trim()&&(missing?.length
        ?<Text size="1" color="amber">Missing from the test sandbox · {missing.join(', ')}</Text>
        :<Text size="1" color="gray">{recognized?'The required runtimes are available.':'For a custom command, review its tools and dependencies before running.'}</Text>)}
      {recognized&&!preset&&<Text size="1" color="amber">{report.revision?'The selected commit':'The working folder'} has no matching test files or manifest for this preset.</Text>}
      {onSelect&&report.presets.map(item=><Flex key={item.command} align="start" gap="2">
        <Button size="1" type="button" variant={preset===item?'solid':'soft'} onClick={()=>onSelect(item.command)}>
          Use {item.label}
        </Button>
        <Text size="1" color="gray">{item.note}{report.sandbox_ready&&item.missing.length?' Missing '+item.missing.join(', ')+'.':''}</Text>
      </Flex>)}
      {onSelect&&!report.presets.length&&<Text size="1" color="gray">No matching preset. Add a custom command or leave it blank.</Text>}
    </Flex>}
  </Flex>;
}
