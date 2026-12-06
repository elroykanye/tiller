'use client';
import {useState,useEffect} from 'react';
import {Badge,Button,Flex,Text} from '@radix-ui/themes';
import {request} from './workspace';
type State={team?:string;name?:string;account?:string;private?:boolean;public_channel?:boolean};
type Policy={repo:string;state:State};
type Board={items:Row[];standing:Policy|null};
type Row={unsourced_lines?:number[];files?:{path:string;size:number;sha256:string;inline:boolean}[];authority?:string;before?:State;id:string;chat:string;created:number;approved?:number;status:string;message:{action:string;target:string;text:string;subject?:string;thread?:string};rules?:{name:string;body:string}[];result?:unknown};
export function ProjectOutbox({chat}:{chat:string}){
 const [standing,setStanding]=useState<Policy|null>(null);
 const url='chats/'+chat+'/outbox';
 const [items,setItems]=useState<Row[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{const c=new AbortController();let timer:ReturnType<typeof setTimeout>;async function load(){try{const r=await request<Board>(url,{action:'list'},undefined,c.signal);if(!c.signal.aborted){setItems(r.items);setStanding(r.standing)}}catch(e){if(!c.signal.aborted)setError((e as Error).message)}finally{if(!c.signal.aborted)timer=setTimeout(load,4000)}}void load();return()=>{c.abort();clearTimeout(timer)}},[url]);
 async function action(id:string,kind:string){setBusy(true);setError('');try{const r=await request<Board>(url,{id,action:kind});setItems(r.items);setStanding(r.standing)}catch(e){setError((e as Error).message)}finally{setBusy(false)}}
 return <Flex direction="column" gap="3" pt="2" style={{maxHeight:'60vh',overflowY:'auto'}}>{standing&&<Flex align="center" gap="2"><Text size="2">Standing approval · bare {standing.repo} PR links in #{standing.state.name}</Text><Button size="1" variant="soft" disabled={busy} onClick={()=>action('','revoke_pr_links')}>Revoke rule</Button></Flex>}{!items.length&&<Text size="2">Ask a chat to prepare a Slack message, Gmail message or Jira comment. Its exact destination and contents will appear here for approval.</Text>}
 {items.map(r=><Flex key={r.id} direction="column" gap="1"><Text size="2" weight="medium">{r.message.action.replaceAll('_',' ')} · {r.message.target}</Text>
 <Text size="1">From chat {r.chat.slice(0,8)} · {new Date(r.created).toLocaleString()}{r.message.thread?' · thread '+r.message.thread:''}</Text>
 {r.authority&&<Text size="1">{r.authority} · {r.approved&&new Date(r.approved).toLocaleString()}</Text>}
 {r.files?.map(f=><Text size="1" key={f.path} style={{overflowWrap:'anywhere'}}>{f.inline?'Inline image':'Attachment'} · {f.path} · {f.size} bytes · SHA-256 {f.sha256}</Text>)}
 {r.before&&<details><summary>Account and destination at approval</summary><pre style={{whiteSpace:'pre-wrap'}}>{JSON.stringify(r.before,null,2)}</pre></details>}
 {r.rules?.map(rule=><details key={rule.name}><summary>Applicable memory · {rule.name}</summary><Text size="2" style={{whiteSpace:'pre-wrap'}}>{rule.body}</Text></details>)}
 {!!r.unsourced_lines?.length&&<Text size="2" color="amber">Check the source and observation time for figures on lines {r.unsourced_lines.join(', ')}.</Text>}
 {r.message.subject&&<Text size="2">Subject · {r.message.subject}</Text>}<Text as="p" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{r.message.text}</Text><Flex gap="2"><Badge>{r.status}</Badge>
 {r.status==='waiting'&&<><Button disabled={busy} size="1" onClick={()=>action(r.id,'approve')}>Approve exact action</Button>{r.message.action==='slack_post'&&r.before?.public_channel&&!r.message.thread&&/^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/[1-9]\d*$/.test(r.message.text)&&<Button size="1" disabled={busy} variant="soft" onClick={()=>action(r.id,'allow_pr_links')}>Approve and allow future project PR links here</Button>}<Button disabled={busy} variant="ghost" size="1" onClick={()=>action(r.id,'decline')}>Decline</Button></>}</Flex>
 {r.result!=null&&<Text size="1">{JSON.stringify(r.result)}</Text>}{r.status==='sending'&&<Text size="1">If delivery was interrupted, check the destination before creating another draft.</Text>}</Flex>)}
 {error&&<Text color="red" role="alert">{error}</Text>}</Flex>
}
