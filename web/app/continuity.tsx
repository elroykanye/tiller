'use client';
import {useEffect,useState} from 'react';
import {Button,Flex,Heading,Text,TextArea,TextField} from '@radix-ui/themes';
import {Choice,request} from './workspace';
type Note={name:string;description:string;kind:string;body:string};
type RecordNote={last_applied?:{at:number;action:string};note:Note;version:string;backlinks:string[]};
type Transfer={id:string;source:string;author:string;reason:string;created:number;taken_by:string|null;taken_at:number|null;body:string};
type Board={notes:RecordNote[];handovers:Transfer[]};
const empty:Note={name:'',description:'',kind:'project',body:''};
export function Continuity({chat}:{chat:string}){
 const route='chats/'+chat+'/continuity';const [board,setBoard]=useState<Board>(),[edit,setEdit]=useState<Note>(),[version,setVersion]=useState<string>(),[q,setQ]=useState(''),[body,setBody]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 useEffect(()=>{const c=new AbortController();request<Board>(route,{action:'list'},undefined,c.signal).then(setBoard).catch(e=>{if(!c.signal.aborted)setError(e.message)});return()=>c.abort()},[route]);
 async function act(data:object){setBusy(true);setError('');try{setBoard(await request<Board>(route,data));return true}catch(e){setError((e as Error).message);return false}finally{setBusy(false)}}
 return <Flex direction="column" gap="2" py="2" style={{maxHeight:'60vh',overflowY:'auto'}}>
 <Heading size="2">Project memory</Heading><Flex gap="2"><TextField.Root aria-label="Search memories" placeholder="Search notes and rules" value={q} onChange={e=>setQ(e.target.value)}/><Button size="1" onClick={()=>{setEdit(empty);setVersion(undefined)}}>New note</Button></Flex>
 {board?.notes.filter(r=>(r.note.name+' '+r.note.description+' '+r.note.body).toLowerCase().includes(q.toLowerCase())).map(r=><details key={r.note.name}><summary>{r.note.name} · {r.note.description}</summary><Text as="p" size="2" style={{whiteSpace:'pre-wrap'}}>{r.note.body}</Text><Text size="1">{r.last_applied&&'Applied to '+r.last_applied.action+' · '+new Date(r.last_applied.at).toLocaleString()+' · '}Linked from {r.backlinks.join(', ')||'no other notes'}</Text><Button size="1" variant="ghost" onClick={()=>{setEdit(r.note);setVersion(r.version)}}>Edit</Button></details>)}
 {edit&&<form onSubmit={async e=>{e.preventDefault();if(await act({action:'save',...edit,version}))setEdit(undefined)}}><Flex direction="column" gap="2">
 <TextField.Root aria-label="Memory name" placeholder="rules-release" disabled={!!version} required value={edit.name} onChange={e=>setEdit({...edit,name:e.target.value})}/>
 <TextField.Root aria-label="Memory description" placeholder="Short description" required value={edit.description} onChange={e=>setEdit({...edit,description:e.target.value})}/>
 <Choice label="Memory type" value={edit.kind} onChange={kind=>setEdit({...edit,kind})} items={['project','feedback','reference','user'].map(s=>[s,s] as const)}/>
 <TextArea aria-label="Memory body" value={edit.body} required onChange={e=>setEdit({...edit,body:e.target.value})}/><Button size="1" disabled={busy}>Save note</Button></Flex></form>}
 <Heading size="2">Session handovers</Heading>
 {board?.handovers.map(h=><details key={h.id}><summary>{h.reason} · {h.author} · {new Date(h.created).toLocaleString()}</summary><Text as="p" size="2" style={{whiteSpace:'pre-wrap'}}>{h.body}</Text>{h.taken_by?<Text size="1">Taken over by {h.taken_by} · {new Date(h.taken_at!).toLocaleString()}</Text>:<Button size="1" disabled={busy} onClick={()=>void act({action:'take',id:h.id})}>Take over in this chat</Button>}</details>)}
 <TextArea aria-label="Handover text" placeholder="Intent, evidence, open questions and next step" value={body} onChange={e=>setBody(e.target.value)}/><Button size="1" disabled={busy||!body.trim()} onClick={async()=>{if(await act({action:'handover',body}))setBody('')}}>Record handover</Button>
 {error&&<Text size="2" color="red" role="alert">{error}</Text>}
 </Flex>
}
