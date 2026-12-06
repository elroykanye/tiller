'use client';

import { Box, Button, Code, Flex, Switch, Text } from '@radix-ui/themes';
import { Activity } from 'lucide-react';
import { FormattedMarkdown } from './markdown';
import { SessionExchangeCard } from './session-directory';
import { running, type Chat, type Run } from './workspace';

export function RunActivity({run,font,verbose,onVerbose,onOpenPath,source,onOpenPeer}:{
  run:Run; source?:Chat; onOpenPeer:(id:string)=>void; font:number; verbose:boolean; onVerbose:(value:boolean)=>void; onOpenPath?:(path:string)=>void;
}) {
  const exchanges=new Map(source?.messages.flatMap(message=>{
    const exchange=message.exchange;
    return exchange?.run_id===run.id&&!exchange.incoming&&exchange.run_event!=null?[[exchange.run_event,message] as const]:[];
  }));
  return <Flex direction="column" p="2" gap="2" aria-label="Run activity">
    <Flex align="center" justify="between" gap="2">
      <Text size="1" weight="medium">Activity</Text>
      <Text as="label" size="1" color="gray">
        <Flex as="span" align="center" gap="2">Verbose <Switch size="1" checked={verbose} onCheckedChange={onVerbose}/></Flex>
      </Text>
    </Flex>
    {run.events.map((event,index)=>{
      const message=exchanges.get(index);
      if(message?.exchange)return <SessionExchangeCard key={index} exchange={message.exchange} font={font}
        onOpen={message.related_chat?()=>onOpenPeer(message.related_chat!):undefined}/>;
      const tool=run.tool_activity?.[index];
      const action=tool&&({read:'Read',edit:'Edit',write:'Write'}[tool.tool]||tool.tool);
      const result=tool?.failed===true?'Failed':tool?.failed===false?'Done':running(run)?'In progress':'Interrupted';
      return <Flex key={index} gap="2" align="start">
        <Activity size={13} aria-hidden="true" style={{flexShrink:0,marginTop:3,color:'var(--accent-10)'}}/>
        {tool?<Box minWidth="0" style={{overflowWrap:'anywhere'}}>
          <Flex align="baseline" gap="1" wrap="wrap">
            <Text size="1" weight="medium">{action}</Text>
            {tool.path?(onOpenPath&&tool.failed===false
              ?<Button size="1" variant="ghost" type="button" style={{margin:0,maxWidth:'100%',height:'auto',minHeight:19,whiteSpace:'normal',textAlign:'left'}}
                onClick={()=>onOpenPath(tool.path!)}><Code size="1">{tool.path}</Code></Button>
              :<Code size="1">{tool.path}</Code>)
              :<Text size="1" color="gray">Path unavailable</Text>}
            {tool.failed!==false&&<Text size="1" color={tool.failed?'red':'gray'}>{result}</Text>}
          </Flex>
          {verbose&&<Text as="div" size="1" color="gray">
            {[tool.model&&('Pi · '+tool.model),tool.started_at_ms?'Started '+new Date(tool.started_at_ms).toLocaleTimeString()
              :tool.finished_at_ms&&'Ended '+new Date(tool.finished_at_ms).toLocaleTimeString(),
              tool.failed===false&&result,tool.duration_ms!=null&&tool.duration_ms+' ms',
              tool.offset!=null&&'From line '+tool.offset,tool.limit!=null&&'Up to '+tool.limit+' lines'].filter(Boolean).join(' · ')}
          </Text>}
        </Box>:<FormattedMarkdown text={event} size={font}/>}
      </Flex>;
    })}
  </Flex>;
}
