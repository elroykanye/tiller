'use client';
import {useEffect,useState} from 'react';
import {Button,Flex,Text,TextField} from '@radix-ui/themes';
import {Choice,request} from './workspace';

const fields=[
  ['compaction.enabled','Automatic compaction'],['compaction.reserveTokens','Reserve tokens'],
  ['compaction.keepRecentTokens','Recent tokens to retain'],['retry.enabled','Automatic retries'],
  ['retry.maxRetries','Agent retry limit'],['retry.baseDelayMs','Agent initial delay (ms)'],
  ['retry.maxAgentDelayMs','Agent maximum delay (ms)'],['retry.provider.maxRetries','Provider retry limit'],
  ['retry.provider.maxRetryDelayMs','Provider maximum delay (ms)'],['retry.provider.timeoutMs','Provider timeout (ms)'],
  ['transport','Transport'],['httpIdleTimeoutMs','HTTP idle timeout (ms)'],['websocketConnectTimeoutMs','WebSocket connect timeout (ms)']
] as const;
type Field=typeof fields[number][0];
type Receipt={value:string|number|boolean|null;version:string};
export function ProjectPiSetting({projectId}:{projectId:string}){
  const [field,setField]=useState<Field>('compaction.enabled');
  const [model,setModel]=useState('');
  const [saved,setSaved]=useState<Receipt>();
  const [draft,setDraft]=useState('');
  const [writing,setWriting]=useState(false);
  const [message,setMessage]=useState('');
  const [refresh,setRefresh]=useState(0);
  const allowsModel=field==='compaction.reserveTokens'||field==='compaction.keepRecentTokens';
  const target=allowsModel?model.trim():'';
  const endpoint=`projects/${projectId}/pi/setting`;
  useEffect(()=>{
    const controller=new AbortController();
    setSaved(undefined);setDraft('');setMessage('');
    const timer=setTimeout(()=>{
      void request<Receipt>(endpoint,{key:field,model:target||null},undefined,controller.signal)
        .then(result=>{if(!controller.signal.aborted){setSaved(result);setDraft(String(result.value??''));}})
        .catch(error=>{if(!controller.signal.aborted)setMessage(error.message);});
    },target?200:0);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[endpoint,field,target,refresh]);
  const bool=field.endsWith('.enabled');
  const options=bool?['true','false']:['auto','sse','websocket','websocket-cached'];
  async function save(reset:boolean){
    if(!saved||writing)return;
    setWriting(true);setMessage('');
    try{
      const value=reset?null:bool?draft==='true':field==='transport'?draft:Number(draft);
      const result=await request<Receipt>(endpoint,{key:field,model:target||null,version:saved.version,value});
      setSaved(result);setDraft(String(result.value??''));setMessage('Saved in .pi/settings.json. Inspect the next Pi turn for its effective value.');
    }catch(error){setMessage((error as Error).message);}finally{setWriting(false);}
  }
  return <details><summary>Edit project runtime settings</summary>
    <Flex direction="column" gap="2" mt="2">
      <Text size="1" color="gray">These values live in the open project’s .pi/settings.json. Pi applies them according to project trust, model-specific budgets, and Tiller overrides.</Text>
      <Choice label="Project Pi setting" value={field} onChange={setField} items={fields} disabled={writing}/>
      {allowsModel&&<TextField.Root size="1" aria-label="Project budget model" placeholder="All models, or enter provider/model" value={model} disabled={writing} onChange={e=>setModel(e.target.value)}/>}
      <Flex gap="2" align="center" wrap="wrap">
        {bool||field==='transport'?<Choice label="Project setting value" value={draft||'inherit'} disabled={!saved||writing} onChange={v=>setDraft(v==='inherit'?'':v)} items={[[ 'inherit','Inherit' ],...options.map(v=>[v,v] as const)]}/>:
          <TextField.Root size="1" type="number" min={0} step={1} disabled={!saved||writing} placeholder="Inherit" aria-label="Project setting value" value={draft} onChange={e=>setDraft(e.target.value)}/>}
        <Button size="1" variant="soft" disabled={!saved||writing||draft===String(saved.value??'')} onClick={()=>void save(draft==='')}>Save project value</Button>
        <Button size="1" variant="ghost" disabled={saved?.value==null||writing} onClick={()=>void save(true)}>Reset field</Button>
        <Button size="1" color="gray" variant="ghost" disabled={writing} onClick={()=>setRefresh(n=>n+1)}>Reload</Button>
      </Flex>
      {message&&<Text size="1" role="status">{message}</Text>}
    </Flex>
  </details>;
}
