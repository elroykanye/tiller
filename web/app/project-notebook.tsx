'use client';
import {useState,useEffect} from 'react';
import {Button,Flex,Table,Text,TextArea,TextField} from '@radix-ui/themes';
import {LibraryImport} from './import-library';
import {ResearchReading} from './research-reading';
import {ResearchData} from './research-data';
import {ActivityLedger} from './activity-ledger';
import {StudyTools} from './study-tools';
import {Choice,request} from './workspace';
import {StudentPractice,ResearchEvidence,type SourceRef,type PracticeProps,type EvidenceSource,type Citation} from './workbench-appearance';
type Claim={assessment?:string;id:string;title:string;revision:string;draft:string;sources:EvidenceSource[];citations:Citation[]};
type Book={review_cards?:Record<string,{due:string}>;practice_history?:{time:number;question:string;cardId:string;assessment:string;answer:string;reviewDate:string}[];searches:string[];deck:PracticeProps['deck']|null;attempt:string;grades:PracticeProps['grades'];claims:Claim[]};
type CardDraft={answer:string;revealed:boolean;hint:boolean};
export function ProjectNotebook({manager,project,name,student,files,session,provider,onReply}:{manager:boolean;project:string;name:string;student:boolean;files:string[];session:string;provider:string;onReply:()=>void}){
 const [book,setBook]=useState<Book>(),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const [path,setPath]=useState(''),[first,setFirst]=useState(1),[last,setLast]=useState(1),[title,setTitle]=useState(''),[id,setId]=useState('');
 const [source,setSource]=useState<SourceRef>(),[passage,setPassage]=useState(''),[drafts,setDrafts]=useState<Record<string,string>>({}),[cards,setCards]=useState<Record<string,CardDraft>>({});
 const [annotation,setAnnotation]=useState(''),[tags,setTags]=useState('');
 const [format,setFormat]=useState('md');
 const [query,setQuery]=useState(''),[search,setSearch]=useState<{search:string;results:{title:string;doi:string;authors:string}[]}>(),[picks,setPicks]=useState<string[]>([]);
 const [hydrated,setHydrated]=useState(false);
 useEffect(()=>{try{const saved=JSON.parse(localStorage.getItem('tiller.notebook.'+project)||'{}');setDrafts(saved.claims||{});setCards(saved.cards||{});setId(saved.id||'');}catch{}setHydrated(true)},[project]);
 useEffect(()=>{if(hydrated)try{localStorage.setItem('tiller.notebook.'+project,JSON.stringify({claims:drafts,cards,id}))}catch{}},[project,drafts,cards,id,hydrated]);
 const endpoint='projects/'+encodeURIComponent(project)+'/notebook';
 useEffect(()=>{const c=new AbortController();request<Book>(endpoint,{action:'list'},undefined,c.signal).then(next=>{if(!c.signal.aborted)setBook(next)}).catch(e=>{if(!c.signal.aborted)setError(e.message)});return()=>c.abort()},[endpoint]);
 const claim=book?.claims.find(c=>c.id===id)||book?.claims.at(-1),scope={projectId:project,sessionId:session};
 async function act(data:object){setBusy(true);setError('');try{const next=await request<Book>(endpoint,data);setBook(next);return next;}catch(e){setError((e as Error).message)}finally{setBusy(false)}}
 async function open(src:SourceRef){setPassage('');setError('');
  if(src.documentId.startsWith('doi:')||src.documentId.startsWith('library:')){const record=claim?.sources.find(s=>s.documentId===src.documentId&&s.version===src.version);if(record)setPassage(record.excerpt+' · '+record.file);else setError('This indexed work changed. Open its saved citation from the report.');return;}
  const lines=/^Lines (\d+)–(\d+)$/.exec(src.locator.span||'');if(!lines)return;
  try{const q=new URLSearchParams({path:src.documentId,start_line:lines[1],end_line:lines[2]});const r=await request<{text:string;version:string}>('projects/'+project+'/reference?'+q);if(r.version!==src.version)throw Error('This passage changed since it was saved. Import its current version to compare.');setPassage(r.text);}
  catch(e){setError((e as Error).message)}}
 const today=new Date().toISOString().slice(0,10);
 const dueCount=Object.values(book?.review_cards||{}).filter(c=>c.due<=today).length;
 const sourceControls=<Flex gap="2" wrap="wrap" align="end">
 <label>Project document<TextField.Root list="notebook-paths" value={path} onChange={e=>setPath(e.target.value)} placeholder="Choose or enter a path"/></label><datalist id="notebook-paths">{files.map(f=><option key={f} value={f}/>)}</datalist>
 <label>First line<TextField.Root type="number" min="1" value={first} onChange={e=>{const n=Number(e.target.value);setFirst(n);if(last<n)setLast(n)}} style={{width:76}}/></label>
 <label>Last line<TextField.Root type="number" min={first} max={first+49} value={last} onChange={e=>setLast(Number(e.target.value))} style={{width:76}}/></label>
 <Button disabled={busy||!path||(!student&&!claim)} onClick={()=>act(student?{action:'practice',path,first,last}:{action:'source',id:claim?.id,revision:claim?.revision,path,first,last})}>{student?'Create recall exercise': 'Import evidence'}</Button>{student&&<Button variant="soft" disabled={busy||!path} onClick={()=>act({action:'practice',quiz:true,path,first,last})}>Create source quiz</Button>}</Flex>;
 return <Flex direction="column" gap="3">{error&&<Text color="red" role="alert">{error}</Text>}
 {student?<><StudyTools material={path?{path,first,last}:undefined} chat={session} project={project} provider={provider} onReply={onReply}/>{sourceControls}<StudentPractice scope={scope} course={name} deck={book?.deck||undefined} attemptId={book?.attempt||''} drafts={cards} grades={book?.grades||[]} operation={{pending:busy}}
 onDraft={(card,d)=>setCards(old=>({...old,[card]:d}))} onOpenSource={open}
 onGrade={g=>void act({action:'grade',attempt:g.attemptId,card:g.cardId,assessment:g.assessment,answer:g.answer})}
 plan={<><Button size="1" variant="soft" disabled={busy||!dueCount} onClick={()=>void act({action:'review_due',attempt:book?.attempt}).then(next=>{if(next)setCards({})})}>Review due cards ({dueCount})</Button><details><summary>Practice history and mistakes</summary>{book?.practice_history?.slice().reverse().map((g,i)=><Text as="p" size="2" key={i}>{new Date(g.time).toLocaleDateString()} · {g.question} · Your answer: {g.answer} · {g.assessment==='review'?'Review again':'Recalled'} · Due {g.reviewDate}</Text>)}</details>{book?.grades.map(g=><Text as="p" key={g.cardId} size="2">{g.reviewDate} · {book.deck?.cards.find(c=>c.id===g.cardId)?.question}</Text>)}
 {book?.deck&&<Button size="1" variant="soft" disabled={busy} onClick={()=>void act({action:'restart',attempt:book.attempt}).then(next=>{if(next)setCards({})})}>Practice again</Button>}</>}/></>:<>
 {!!book?.claims.length&&<Table.Root aria-label="Project claims"><Table.Header><Table.Row><Table.ColumnHeaderCell>Claim</Table.ColumnHeaderCell><Table.ColumnHeaderCell>Assessment</Table.ColumnHeaderCell><Table.ColumnHeaderCell>Citations</Table.ColumnHeaderCell></Table.Row></Table.Header><Table.Body>{book.claims.map(c=><Table.Row key={c.id}><Table.RowHeaderCell><Button size="1" variant="ghost" onClick={()=>{setId(c.id);setSource(undefined);setPassage('')}}>{c.title}</Button></Table.RowHeaderCell><Table.Cell>{c.assessment||'unverified'}</Table.Cell><Table.Cell>{c.citations.length}</Table.Cell></Table.Row>)}</Table.Body></Table.Root>}
 <Flex align="center" gap="2"><TextField.Root aria-label="New research claim" placeholder="State a claim…" value={title} onChange={e=>setTitle(e.target.value)}/><Button disabled={busy||!title.trim()} onClick={()=>void act({action:'claim',title}).then(next=>{if(next){setId(next.claims.at(-1)!.id);setTitle('');setSource(undefined)}})}>Add claim</Button></Flex>
 {!!book?.claims.length&&<Choice label="Research claim" value={claim!.id} items={book.claims.map(c=>[c.id,c.title] as const)} onChange={id=>{setId(id);setSource(undefined);setPassage('')}}/>}
 {claim&&<><Choice label="Claim assessment" value={claim.assessment||'unverified'} onChange={assessment=>void act({action:'assess',id:claim.id,revision:claim.revision,assessment})} items={[[ 'unverified','Unverified'],['supported','Supported by cited evidence'],['contested','Contested by cited evidence']]}/>
 <ResearchReading key={claim.id} sources={claim.sources} topic={claim.title} chat={session} provider={provider} manager={manager} onReply={onReply}/>
 <LibraryImport save={records=>act({action:'import_library',id:claim.id,revision:claim.revision,records})}/>
 <details><summary>Search papers on Crossref</summary><Flex direction="column" gap="2" p="2">
 <TextField.Root aria-label="Bibliographic search" placeholder="Title, author or topic" value={query} onChange={e=>setQuery(e.target.value)}/>
 <Flex gap="2" wrap="wrap"><Button size="1" disabled={!query.trim()||busy} onClick={()=>void act({action:'save_search',query,remove:false})}>Save search</Button>{book?.searches?.map(q=><Button key={q} size="1" variant="ghost" onClick={()=>setQuery(q)}>{q}</Button>)}{book?.searches?.includes(query)&&<Button size="1" variant="ghost" onClick={()=>void act({action:'save_search',query,remove:true})}>Remove saved search</Button>}</Flex>
 <Button size="1" disabled={!query.trim()||busy} onClick={async()=>{setBusy(true);setError('');try{setSearch(await request(endpoint,{action:'search',query}));setPicks([])}catch(e){setError((e as Error).message)}finally{setBusy(false)}}}>Search Crossref</Button>
 {search?.results.map(r=><label key={r.doi}><input type="checkbox" checked={picks.includes(r.doi)} onChange={e=>setPicks(p=>e.target.checked?[...p,r.doi]:p.filter(v=>v!==r.doi))}/> {r.title} · {r.authors}</label>)}
 {search&&<Button size="1" disabled={!picks.length||busy} onClick={()=>void act({action:'import',id:claim.id,revision:claim.revision,search:search.search,dois:picks}).then(r=>{if(r)setPicks([])})}>Import {picks.length} records</Button>}
 </Flex></details>{sourceControls}<Choice label="Export format" value={format} onChange={setFormat} items={[[ 'md','Markdown'],['tex','LaTeX'],['pdf','PDF'],['docx','Word document'],['bib','BibTeX library'],['ris','RIS library'],['csl','Zotero CSL JSON']]} /><Button size="1" variant="soft" onClick={async()=>{try{await request('desktop/export-research',{project,format},{'x-tiller-desktop':'export-research'})}catch(e){setError((e as Error).message)}}}>Export research report…</Button></>}<ResearchEvidence scope={scope} collection={name} claim={claim} draft={claim?(drafts[claim.id]??claim.draft):''} sources={claim?.sources||[]} citations={claim?.citations||[]} selected={source}
 onSelect={ref=>{setSource(ref);const row=claim?.sources.find(s=>s.documentId===ref.documentId&&s.version===ref.version&&s.locator.span===ref.locator.span) as (EvidenceSource&{annotation?:string;tags?:string[]})|undefined;setAnnotation(row?.annotation||'');setTags(row?.tags?.join(', ')||'')}} onOpenSource={open} onDraft={text=>{if(claim)setDrafts(d=>({...d,[claim.id]:text}))}}
 onSaveDraft={d=>void act({action:'draft',id:d.claimId,revision:d.revision,text:d.draft})} onLink={l=>void act({action:'cite',id:l.claimId,revision:l.revision,source:l.source})} operation={{pending:busy}} draftOperation={{pending:busy}}/>
 {source&&claim&&<details><summary>Annotate selected source</summary><TextArea aria-label="Source annotation" value={annotation} onChange={e=>setAnnotation(e.target.value)}/><TextField.Root aria-label="Source tags" placeholder="Tags, separated by commas" value={tags} onChange={e=>setTags(e.target.value)}/><Button size="1" disabled={busy} onClick={()=>void act({action:'annotate',id:claim.id,revision:claim.revision,document:source.documentId,version:source.version,span:source.locator.span||'',note:annotation,tags:tags.split(',').map(t=>t.trim()).filter(Boolean)})}>Save annotation</Button></details>}
 <ResearchData project={project} files={files}/><details><summary>Research log</summary><ActivityLedger project={project}/></details></>}{passage&&<blockquote style={{whiteSpace:'pre-wrap'}}>{passage}</blockquote>}</Flex>
}
