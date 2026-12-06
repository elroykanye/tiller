'use client';
import {useState,useEffect} from 'react';
import {Button,Flex,Text,TextArea,TextField} from '@radix-ui/themes';
import {Choice,request} from './workspace';
import {FormattedMarkdown} from './markdown';
type Entry={id:string;title:string;version:number};
type Version={number:number;chat:string;at:number;markdown:string};
type Document={watching:string[];id:string;title:string;versions:Version[];comments:{version:number;chat:string;at:number;text:string}[]};
type Result={document:Document;unsourced_lines:number[]};
export function ProjectArtifacts({chat}:{chat:string}){
 const route='chats/'+chat+'/artifacts';
 const [items,setItems]=useState<Entry[]>([]),[doc,setDoc]=useState<Result>(),[version,setVersion]=useState('1'),[editing,setEditing]=useState(false),[title,setTitle]=useState(''),[body,setBody]=useState(''),[comment,setComment]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 useEffect(()=>{const c=new AbortController();request<{documents:Entry[]}>(route,{action:'list'},undefined,c.signal).then(r=>{if(!c.signal.aborted)setItems(r.documents)}).catch(e=>{if(!c.signal.aborted)setError(e.message)});return()=>c.abort()},[route]);
 async function operate(data:object){setBusy(true);setError('');try{const r=await request<Result>(route,data);setDoc(r);setVersion(String(r.document.versions.at(-1)!.number));setItems(old=>[{id:r.document.id,title:r.document.title,version:r.document.versions.length},...old.filter(x=>x.id!==r.document.id)]);return true}catch(e){setError((e as Error).message);return false}finally{setBusy(false)}}
 const selected=doc?.document.versions.find(v=>v.number===Number(version));
 return <Flex direction="column" gap="2" py="2" style={{maxHeight:'65vh',overflowY:'auto'}}>
 <Flex gap="2" wrap="wrap"><Button size="1" disabled={busy||editing} onClick={()=>{setDoc(undefined);setTitle('');setBody('');setEditing(true)}}>New artifact</Button>
 <Button size="1" variant="soft" disabled={busy||editing} onClick={()=>{setDoc(undefined);setTitle('Meeting notes · '+new Date().toLocaleDateString());setBody('## Attendees\n\n\n## Decisions\n\n\n## Action items\n\n| Action | Owner | Due |\n| --- | --- | --- |\n|  |  |  |\n\n## Open questions\n');setEditing(true)}}>Meeting notes</Button>
 {items.map(e=><Button size="1" disabled={busy||editing} variant="soft" key={e.id} onClick={()=>operate({action:'open',id:e.id})}>{e.title} · v{e.version}</Button>)}</Flex>
 {editing?<><TextField.Root aria-label="Artifact title" value={title} onChange={e=>setTitle(e.target.value)}/><TextArea aria-label="Artifact Markdown" rows={8} value={body} onChange={e=>setBody(e.target.value)}/>
 <Flex gap="2"><Button disabled={busy||!title.trim()||!body.trim()} onClick={async()=>{if(await operate({action:'publish',id:doc?.document.id,previous:doc?.document.versions.length||0,title,markdown:body}))setEditing(false)}}>Save private version</Button><Button variant="ghost" disabled={busy} onClick={()=>setEditing(false)}>Cancel</Button></Flex></>:
 doc&&selected&&<><Flex gap="2"><Choice label="Artifact version" value={version} onChange={setVersion} items={doc.document.versions.map(v=>[String(v.number),'Version '+v.number] as const)}/>
 <Button size="1" variant="ghost" disabled={busy} onClick={()=>{setEditing(true);setTitle(doc.document.title);setBody(doc.document.versions.at(-1)!.markdown)}}>Edit latest</Button></Flex>
 <label><input type="checkbox" checked={doc.document.watching?.includes(chat)||false} disabled={busy} onChange={e=>operate({action:'watch',id:doc.document.id,enabled:e.target.checked})}/> Show new comments in this chat</label>
 <Text size="1">{new Date(selected.at).toLocaleString()} · chat {selected.chat.slice(0,8)}</Text><FormattedMarkdown text={selected.markdown} size={14}/>
 {selected.number===doc.document.versions.length&&doc.unsourced_lines.length>0&&<Text color="amber" size="2">Check figures on lines {doc.unsourced_lines.join(', ')}. Include the source and observation time.</Text>}
 {doc.document.comments.filter(c=>c.version===selected.number).map((c,i)=><Text key={i} size="2">{new Date(c.at).toLocaleString()} · {c.text}</Text>)}
 <TextArea aria-label="Comment on this version" value={comment} onChange={e=>setComment(e.target.value)}/><Button disabled={busy||!comment.trim()} onClick={async()=>{if(await operate({action:'comment',id:doc.document.id,version:selected.number,text:comment})){setComment('');setVersion(String(selected.number))}}}>Comment on version {version}</Button></>}
 {error&&<Text role="alert" color="red">{error}</Text>}</Flex>
}
