'use client';

import {useEffect,useState} from 'react';
import {Box,Button,Flex,Text} from '@radix-ui/themes';
import {FormattedMarkdown} from './markdown';
import {request} from './workspace';

type Entry={inherited_from?:string;calls?:{name:string;path?:string}[];entry:string;provider?:string;model?:string;origin?:string;origin_entry?:string;role:string|null;tool:string|null;error:boolean|null;text:string};
type Approval={id:string;path:string;epoch:string;tool:string;patch?:string;input:unknown};
type LiveInputReceipt={id:string;action:'steer'|'follow_up';text:string;epoch:string;status:'queued'|'interrupted'};
type SessionView={unresolved?:{entry:string;call:string;tool:string;path?:string}[];held:{key:string;text:string;delivery:{summary:string}}[];revision:string;session:string;owner:{surface:string;epoch:string;busy?:boolean;active_tools?:{id:string;name:string}[];active_tool_count?:number}|null;entries:Entry[];approvals:Approval[];live_inputs?:LiveInputReceipt[]};
type Catalog={sessions:{id:string}[]};

export function useNativeSessions(project:string|undefined,session:string|undefined) {
  const base=project?'v1/projects/'+project+'/sessions':undefined;
  const [catalog,setCatalog]=useState<{base:string;data:Catalog}>();
  const [selected,setSelected]=useState<{base:string;data:SessionView}>();
  const [failure,setFailure]=useState('');
  useEffect(()=>{
    if(!base)return;
    let active=true;
    let renewAfter=0;
    let prior:SessionView|undefined;
    let timer:ReturnType<typeof setTimeout>;
    async function refresh(){
      try {
        const data=await request<Catalog>(base!);
        if(!active)return;
        setCatalog({base:base!,data});
        if(session&&data.sessions.some(item=>item.id===session)){
          if(document.visibilityState==='visible' && Date.now()>renewAfter){
            await request(base+'/'+session+'/activate',{});renewAfter=Date.now()+30000;
          }
          const view=await request<SessionView>(base+'/'+session+(prior?'?revision='+encodeURIComponent(prior.revision):''));
          prior={...view,entries:view.entries??prior?.entries??[],unresolved:view.unresolved??prior?.unresolved,
            live_inputs:view.live_inputs??prior?.live_inputs};
          if(active)setSelected({base:base!,data:prior});
        }
        if(active)setFailure('');
      }catch(e){if(active)setFailure((e as Error).message);}
      if(active)timer=setTimeout(refresh,1500);
    }
    void refresh();
    return ()=>{active=false;clearTimeout(timer)};
  },[base,session]);
  const items=base&&catalog?.base===base?catalog.data.sessions:undefined;
  const view=base&&selected?.base===base&&selected.data.session===session?selected.data:undefined;
  return {base,items,view,failure};
}

export function NativeEntries({view,font,image,openOrigin}:{openOrigin:(session:string,entry?:string)=>void;view:SessionView;font:number;image:(url:string)=>string|undefined}){
  return <>{view.entries.map(row=>{
    const original=row.inherited_from&&<Button size="1" variant="ghost" onClick={()=>openOrigin(row.inherited_from!,row.entry)}>Open original entry</Button>;
    if(row.role==='toolResult')return <details id={"pi-entry-"+row.entry} tabIndex={-1} key={row.entry}><summary>{row.tool} · {row.error?'Failed':'Finished'}</summary><Text as="div" size="2" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{row.text}</Text>{original}</details>;
    if(!row.text&&!row.calls?.length)return null;
    const user=row.role==='user';
    return <Flex id={"pi-entry-"+row.entry} tabIndex={-1} key={row.entry} justify={user?'end':'start'}><Box maxWidth={user?'82%':'100%'} minWidth="0">
      <Text as="div" size="1" color="gray">{user?'You':row.role==='assistant'?(row.provider==='claude-code-cli'?'Claude':row.provider==='openai-codex'?'GPT':row.model||'Pi'):'Session event'}</Text>
      {original}
      {row.calls?.map((call,i)=><Text as="div" key={i} size="2">{call.name}{call.path&&" · "+call.path}</Text>)}
      {row.origin&&/^[a-f0-9-]{36}$/.test(row.origin)&&<Button size="1" variant="ghost" onClick={()=>openOrigin(row.origin!,row.origin_entry)}>Open source session</Button>}
      {user?<Text as="div" data-user-message="" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{row.text}</Text>
        :<FormattedMarkdown text={row.text} size={font} resolveImage={image}/>}
    </Box></Flex>;
  })}</>;
}

export function NativeControls({view,base,onError,onRecoverInput}:{view:SessionView;base:string;onError:(e:unknown)=>void;onRecoverInput?:(input:LiveInputReceipt)=>void}){
  const [pending,setPending]=useState('');
  async function act(key:string,path:string,body:object){
    setPending(key);
    try{await request(base+'/'+view.session+'/'+path,body);}catch(e){onError(e);setPending('');}
  }
  return <>{view.owner?.surface==='terminal'&&<Flex px="3" py="2" align="center" gap="2">
    <Text size="2">Terminal owns this session · Read-only</Text>
    <Button size="1" disabled={pending===view.owner.epoch} onClick={()=>void act(view.owner!.epoch,'release',{epoch:view.owner!.epoch})}>
      {pending===view.owner.epoch?'Waiting for terminal to finish':'Take over'}</Button>
  </Flex>}
  {view.owner?.surface==='headless'&&<Flex px="3" py="2" align="center" gap="2">
    <Text size="2">Pi is handling a session notification</Text>
    <Button size="1" color="red" variant="soft" disabled={pending===view.owner.epoch}
      onClick={()=>void act(view.owner!.epoch,'stop',{epoch:view.owner!.epoch})}>
      {pending===view.owner.epoch?'Stop requested':'Stop notification turn'}
    </Button>
  </Flex>}
  {!!view.owner?.active_tools?.length&&<Box px="3" py="2" aria-label="Active Pi tools">
    <Text size="2" weight="medium">{view.owner.active_tool_count??view.owner.active_tools.length} active Pi tools</Text>
    <ul>{view.owner.active_tools.map(tool=><li key={tool.id}><Text size="2">{tool.name}</Text></li>)}</ul>
  </Box>}
  {view.live_inputs?.filter(input=>input.status==='interrupted'||input.epoch!==view.owner?.epoch||!view.owner?.busy)
    .map(input=><details key={input.id} style={{padding:'4px 12px'}}>
      <summary>Interrupted {input.action==='steer'?'steering instruction':'follow-up'}</summary>
      <Text as="div" size="2" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{input.text}</Text>
      {onRecoverInput&&<Button size="1" variant="soft" onClick={()=>onRecoverInput(input)}>Resume instruction</Button>}
    </details>)}
  {!view.owner && view.unresolved?.map(call=><Text as="div" key={call.call} mx="3" my="2" size="2" color="amber">Interrupted {call.tool}{call.path?' · '+call.path:''}. Pi recorded the request. Inspect the destination before retrying because the result is unknown.</Text>)}
  {view.held?.map(mail=><Box px="3" py="2" key={mail.key}><Text size="2" weight="bold">Session question held for review</Text><details><summary>{mail.delivery.summary}</summary><Text size="2">{mail.text}</Text></details><Flex gap="2">{[true,false].map(approved=><Button size="1" key={String(approved)} disabled={pending===mail.key} onClick={()=>void act(mail.key,'mail/'+encodeURIComponent(mail.key),{approved})}>{approved?'Deliver question':'Refuse'}</Button>)}</Flex></Box>)}
  {view.approvals.map(a=><Box key={a.id} px="3" py="2"><Text weight="bold" size="2">Review {a.tool} · {a.path}</Text>
    <details><summary>Proposed change</summary><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{a.patch||JSON.stringify(a.input,null,2)}</pre></details>
    <Flex gap="2">{[true,false].map(approved=><Button key={String(approved)} size="1" disabled={pending===a.id} onClick={()=>void act(a.id,'edits/'+a.id,{epoch:a.epoch,approved})}>{approved?'Approve edit':'Deny'}</Button>)}</Flex>
  </Box>)}</>;
}
