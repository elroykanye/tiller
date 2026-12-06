'use client';
import {useEffect,useRef,useState} from 'react';
import {Badge,Button,Flex,Heading,Text,TextField} from '@radix-ui/themes';
import type {Overview} from './command-center';
import styles from './workbench-appearance/workbench-appearance.module.css';
import {ListTodo} from 'lucide-react';
import {Dialog,request,type Chat} from './workspace';
type Question={header:string;question:string;options:string[];multiple:boolean;preview?:string};
type Answer={selected:number[];other:string|null};
type Item={entry?:string;id:string;chat:string;created:number;questions:Question[];answered:number|null;answers:Answer[]|null;delivered:boolean};

function Decision({item,save,stale}:{item:Item;save:()=>void;stale:boolean}){
 const [answers,setAnswers]=useState<Answer[]>(()=>item.questions.map(()=>({selected:[],other:null})));
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 function set(i:number,v:Answer){setAnswers(prev=>prev.map((a,n)=>n===i?v:a));}
 return <form onSubmit={async e=>{e.preventDefault();setBusy(true);setError('');try{await request('decisions',{id:item.id,answers});save();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}}>
 <Flex direction="column" gap="3">{item.questions.map((q,i)=>{
 const a=item.answers?.[i]||answers[i];
 return <fieldset key={i} disabled={stale||busy||item.answered!==null}><legend>{q.header}</legend><Text as="p" size="2">{q.question}</Text>
 {q.preview&&<pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{q.preview}</pre>}
 <div className={styles.options}>{q.options.map((v,n)=><label key={n} className={styles.option}><input type={q.multiple?'checkbox':'radio'} name={item.id+'-'+i} checked={a.selected.includes(n)} onChange={()=>set(i,{selected:q.multiple?(a.selected.includes(n)?a.selected.filter(x=>x!==n):[...a.selected,n]):[n],other:q.multiple?a.other:null})}/> {v} {n===0&&<Badge color="gray">Recommended</Badge>}</label>)}</div>
 <label><input type={q.multiple?'checkbox':'radio'} name={item.id+'-'+i} checked={a.other!==null} onChange={()=>set(i,{selected:q.multiple?a.selected:[],other:a.other===null?'':null})}/> Other</label>
 {a.other!==null&&<TextField.Root aria-label={'Other answer for '+q.header} value={a.other} maxLength={2000} onChange={e=>set(i,{...a,other:e.target.value})}/>}</fieldset>
 })}
 {!stale&&!item.answered&&<Button disabled={busy||answers.some(a=>!a.selected.length&&!a.other?.trim()||a.other!==null&&!a.other.trim())}>Send answer</Button>}
 {error&&<Text role="alert" size="2" color="red">{error}</Text>}</Flex></form>
}
export function DecisionQueue({chats,onOpen,requested}:{chats:Chat[];onOpen:(id:string,entry?:string)=>void;requested:number}){
 const [board,setBoard]=useState<Overview>();
 useEffect(()=>{if(requested){setStale(false);setHistory(false);setOpen(true)}},[requested]);
 const [items,setItems]=useState<Item[]>([]),[open,setOpen]=useState(false),[history,setHistory]=useState(false),[revision,setRevision]=useState(0),[error,setError]=useState('');
 const [stale,setStale]=useState(false);
 const [reviews,setReviews]=useState<{id:string;chat:string;entry?:string;path:string;tool:string;status:string;at:number}[]>([]);
 const seen=useRef(new Set<string>());
 useEffect(()=>{const cancel=new AbortController();let timer:ReturnType<typeof setTimeout>;
 async function poll(){try{const {decisions}=await request<{decisions:Item[]}>('decisions',undefined,undefined,cancel.signal);if(cancel.signal.aborted)return;
 setItems(decisions);setError('');
 if(open&&(history||stale)){const r=await request<{reviews:typeof reviews}>('v1/reviews',undefined,undefined,cancel.signal);if(cancel.signal.aborted)return;setReviews(r.reviews)}
 if(open){const next=await request<Overview>('v1/command-center',undefined,undefined,cancel.signal);if(cancel.signal.aborted)return;setBoard(next);}
 const fresh=decisions.filter(x=>!x.answered&&!seen.current.has(x.id));if(fresh.length&&(open||!document.querySelector('[role="dialog"]'))){fresh.forEach(x=>seen.current.add(x.id));if(!open){setStale(false);setHistory(false);setOpen(true);}}
 }catch(e){if(!cancel.signal.aborted)setError((e as Error).message);}finally{if(!cancel.signal.aborted)timer=setTimeout(poll,3500);}}void poll();return()=>{cancel.abort();clearTimeout(timer);};
 },[revision,open,history,stale]);
 const extra=board?.sessions.flatMap(session=>[...session.edits.map(edit=>({id:edit.id,title:'Review '+edit.tool+' · '+edit.path,entry:edit.entry,chat:session.id})),...session.held.map(m=>({id:m.id,title:m.title||'Review cross-session delivery',entry:undefined,chat:session.id}))])||[];
 const active=new Set(chats.filter(c=>!c.archived).map(c=>c.id));
 const pending=items.filter(x=>!x.answered&&active.has(x.chat));
 const visible=stale?items.filter(x=>!x.answered&&!active.has(x.chat)):history?items.filter(x=>x.answered).reverse():pending;
 const pastReviews=history||stale?reviews.filter(r=>(r.status==='Expired')===stale):[];
 return <><Button size="1" color="gray" variant="ghost" aria-label="Decisions queue" onClick={()=>setOpen(true)}><ListTodo size={16}/>{pending.length>0&&<Badge>{pending.length}</Badge>}</Button>{open&&<Dialog maxWidth="860px" title="Decisions" onClose={()=>setOpen(false)}>
 <div className={styles.liveSurface}><span className={styles.eyebrow}>Across all workspaces</span><nav className={styles.queueTabs} aria-label="Decision state"><Button size="1" variant={history?'ghost':'soft'} onClick={()=>{setStale(false);setHistory(false)}}>Pending · {pending.length+extra.length}</Button><Button size="1" variant={history?'soft':'ghost'} onClick={()=>{setStale(false);setHistory(true)}}>Answered</Button><Button size="1" aria-current={stale?'page':undefined} variant={stale?'soft':'ghost'} onClick={()=>{setStale(true);setHistory(false)}}>Stale</Button></nav>
 {error&&<Text role="alert" color="red">{error}</Text>}{visible.length===0&&!pastReviews.length&&(stale||history||!extra.length)&&<Text size="2">No {stale?'stale':history?'answered':'pending'} decisions.</Text>}
 {!stale&&!history&&extra.map(x=><article className={styles.decisionCard} key={x.chat+x.id}><span className={styles.pendingLabel}>Needs your decision</span><h2>{x.title}</h2><Button size="1" variant="soft" onClick={()=>{setOpen(false);onOpen(x.chat,x.entry)}}>Review in {chats.find(c=>c.id===x.chat)?.title||'source session'}</Button></article>)}
 {pastReviews.map(r=><article className={styles.decisionCard} key={r.chat+r.id}><Badge color={r.status==='Approved'?'green':'gray'}>{r.status}</Badge><h2>{r.tool} · {r.path}</h2><Text size="1">{new Date(r.at).toLocaleString()}</Text> <Button size="1" variant="ghost" onClick={()=>{setOpen(false);onOpen(r.chat,r.entry)}}>Open source session</Button></article>)}
 {visible.map(d=>{const chat=chats.find(c=>c.id===d.chat);return <article className={styles.decisionCard} key={d.id}><Flex align="center" gap="2"><Heading size="2">{chat?.title||'Archived chat'}</Heading>{chat&&<Button size="1" variant="ghost" onClick={()=>{setOpen(false);onOpen(chat.id,d.entry)}}>Open chat</Button>}</Flex><Text size="1" color="gray">{new Date(d.answered||d.created).toLocaleString()} · {d.delivered?'Delivered':d.answered?'Waiting for chat':'Waiting for you'}</Text><Decision item={d} stale={stale} save={()=>setRevision(v=>v+1)}/></article>})}
 </div></Dialog>}</>
}
