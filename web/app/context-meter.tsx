'use client';

import { Badge, Box, Button, Flex, Popover, Progress, Text } from '@radix-ui/themes';
import { Gauge } from 'lucide-react';
import type { Provider, TokenContext } from './workspace';
import { PiContextInspector } from './pi-context-inspector';

const tokens = (count:number) => count.toLocaleString();

function ContextDetails({sample}:{sample:TokenContext}) {
  const used=sample.context_tokens;
  const limit=sample.context_window;
  const response=sample.turn_usage;
  return <Flex direction="column" gap="2" aria-label="Context usage">
    <Flex align="center" justify="between" gap="2" wrap="wrap">
      <Text size="2" weight="medium">{sample.stage&&`${sample.stage} · `}{sample.model}</Text>
      <Badge color="gray">{sample.resumed?'Continued Pi session':'Fresh Pi session'}</Badge>
    </Flex>
    <Box>
      <Text as="div" size="2">{used==null?'Context estimate unavailable':`≈ ${tokens(used)} tokens in context`}</Text>
      {limit!=null&&<Text as="div" size="1" color="gray">{tokens(limit)} token window reported to Pi</Text>}
      {used!=null&&limit!=null&&limit>0&&<Progress mt="2" size="2" aria-label="Context window used" value={Math.min(100,100*used/limit)}/>}
    </Box>
    {sample.compactions>0&&<Text size="1" color="gray">Pi compacted history {sample.compactions} {sample.compactions===1?'time':'times'} during this turn.</Text>}
    {response&&<Box>
      <Text as="div" size="1" weight="medium">Pi-metered usage this turn</Text>
      <Text as="div" size="1" color="gray">{tokens(response.input)} input · {tokens(response.output)} output</Text>
      <Text as="div" size="1" color="gray">{tokens(response.cacheRead)} cache read · {tokens(response.cacheWrite)} cache write</Text>
    </Box>}
    {sample.capture_id&&<Flex><PiContextInspector id={sample.capture_id} model={sample.model}/></Flex>}
  </Flex>;
}

export function ChatContextMeter({samples,selection}:{samples:TokenContext[];selection:Provider}) {
  const sample=samples.at(-1);
  const used=sample?.context_tokens;
  const limit=sample?.context_window;
  const measuredProvider=sample?.provider==='openai-codex'?'GPT':sample?.provider==='claude-code-cli'?'Claude':undefined;
  const percent=used!=null&&limit!=null&&limit>0?100*used/limit:undefined;
  const changed=measuredProvider!==undefined&&measuredProvider!==selection;
  return <Popover.Root>
    <Popover.Trigger>
      <Button type="button" size="2" variant="soft" color="gray" aria-label="Chat context usage" title="Context after the last measured reply">
        <Gauge size={16}/> {changed?'Previous context':percent===undefined?'Context':`Context ${percent>0&&percent<1?'<1':Math.round(percent)}%`}
      </Button>
    </Popover.Trigger>
    <Popover.Content width="290px" align="end" style={{maxHeight:'min(420px, 75vh)',overflowY:'auto'}}>
      {!sample?<Text size="2" color="gray">Context usage appears after the first measured reply.</Text>:<>
        {changed&&<Text as="div" size="1" color="gray" mb="2">Showing the last reply on {measuredProvider}. {selection} gets earlier turns when Pi can continue the same session. Its usage appears after the next reply.</Text>}
        <RunContextMeter samples={samples.slice(-8)}/>
      </>}
    </Popover.Content>
  </Popover.Root>;
}

export function RunContextMeter({samples}:{samples:TokenContext[]}) {
  const latest=samples.at(-1);
  if(!latest)return <Text size="2" color="gray">Context usage appears when Pi finishes a measured model turn.</Text>;
  return <Flex direction="column" gap="3">
    <Text size="1" color="gray">Last measured turn</Text>
    <ContextDetails sample={latest}/>
    {samples.length>1&&<Box asChild><details>
      <Text as="span" size="2" asChild><summary>Earlier model turns ({samples.length-1})</summary></Text>
      <Flex direction="column" gap="3" mt="2">
        {samples.slice(0,-1).toReversed().map((sample,index)=><ContextDetails key={index} sample={sample}/>)}
      </Flex>
    </details></Box>}
  </Flex>;
}
