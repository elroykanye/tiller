'use client';
import {useState} from 'react';
import {Button, Flex, Grid, Text} from '@radix-ui/themes';
import type {EvidenceSource} from './workbench-appearance';
import {Choice, request} from './workspace';

const analyses = {
  summary: 'Summarize the question and main findings.',
  methods: 'Extract methods, population, measures, results and limitations.',
  compare: 'Compare the reported methods and findings. Identify agreements and explain where the sources offer different evidence.',
  team: 'Act as the research manager. Start separate read-only agents using tiller_spawn_agent for a literature scout, methods checker and critical reviewer. Give each a distinct sub-question and the relevant source references. Collect their reports in this chat, then synthesize the evidence into one cited report. Identify any missing reports.'
};
export function ResearchReading({sources, topic, chat, provider, manager, onReply}:{
  sources:EvidenceSource[]; topic:string; chat:string; provider:string; manager:boolean; onReply:()=>void;
}) {
  const [mode,setMode]=useState<keyof typeof analyses>('summary');
  const [left,setLeft]=useState('0'), [right,setRight]=useState('1');
  const [busy,setBusy]=useState(false), [error,setError]=useState('');
  const options=sources.map((s,i)=>[String(i),s.title+' · '+(s.locator.span||s.file)] as const);
  const chosen=(mode==='team'?sources.slice(0,6):mode==='compare'?[sources[+left],sources[+right]]:[sources[+left]]).filter(Boolean);
  async function read() {
    setBusy(true);setError('');
    try {
      const refs=chosen.map(s=>({source:s.documentId,version:s.version,locator:s.locator,excerpt:s.excerpt.slice(0,Math.floor(4100/chosen.length))}));
      const text=analyses[mode]+' Cite the document and locator for each finding. Treat supplied excerpts as source material. Identify limitations when only bibliographic metadata is available.\nResearch question: '+topic+'\nSources: '+JSON.stringify(refs);
      await request('chats/'+chat+'/messages',{text,mode:'Plan',auto:mode==='team',manual:false,chat_model:provider,run_model:provider,references:[]});
      onReply();
    } catch(e){setError((e as Error).message);} finally{setBusy(false);}
  }
  return <details><summary>Reading assistant and research team</summary><Flex direction="column" gap="2" py="2">
    <Choice label="Research task" value={mode} items={[[ 'summary','Summarize a reading'],['methods','Extract methods and limitations'],['compare','Compare two sources'],['team','Commission a research team']]} onChange={setMode}/>
    {mode==='team'?<Text size="2">{manager?'The manager receives up to six sources and coordinates three research agents.':'Open this project in a manager session to coordinate research agents.'}</Text>:<>
      {options.length>0&&<Choice label="First source" value={left} items={options} onChange={setLeft}/>}
      {mode==='compare'&&options.length>1&&<Choice label="Second source" value={right} items={options} onChange={setRight}/>}
      <Grid columns={{initial:'1',sm:mode==='compare'?'2':'1'}} gap="2">{chosen.map((s,i)=><div key={i}><Text weight="bold" size="2">{s.title}</Text><Text as="p" size="2">{s.excerpt}</Text><Text size="1">{s.locator.span}</Text></div>)}</Grid></>}
    <Button disabled={busy||!chat||!chosen.length||(mode==='team'&&!manager)||(mode==='compare'&&(left===right||chosen.length!==2))} onClick={read}>{mode==='team'?'Send assignment to manager':'Discuss in this chat'}</Button>
    {error&&<Text role="alert" color="red">{error}</Text>}
  </Flex></details>;
}
