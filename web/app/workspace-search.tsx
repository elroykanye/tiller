'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button, Checkbox, Flex, ScrollArea, Text, TextField } from '@radix-ui/themes';
import { Pencil } from 'lucide-react';
import { Choice, Dialog, Glyph, request, type Chat, type Project } from './workspace';

export function ChatSearch({chats,projects,onOpen,onClose}:{
  chats:Chat[]; projects:Project[]; onOpen:(chat:Chat,index?:number)=>void; onClose:()=>void;
}) {
  const [query,setQuery]=useState('');
  const [scope,setScope]=useState('all');
  const [includeArchived,setIncludeArchived]=useState(true);
  const term=query.trim().toLowerCase();
  const names=new Map(projects.map(project=>[project.id,project.name]));
  const hits:{chat:Chat; index?:number; excerpt?:string}[]=[];
  if(term)for(const chat of chats.toReversed()){
    if((chat.archived&&!includeArchived)||(scope!=='all'&&(chat.project_id||'fixture')!==scope))continue;
    if(chat.title.toLowerCase().includes(term))hits.push({chat});
    for(const [index,message] of chat.messages.entries()){
      const offset=message.text.toLowerCase().indexOf(term);
      if(offset<0)continue;
      const start=Math.max(0,offset-50);
      hits.push({chat,index,excerpt:(start?'…':'')+message.text.slice(start,start+180).replace(/\s+/g,' ')});
      if(hits.length>=100)break;
    }
    if(hits.length>=100)break;
  }
  return <Dialog title="Search chats" maxWidth="620px" onClose={onClose}>
    <Flex direction="column" gap="2">
      <TextField.Root autoFocus aria-label="Search all chats" value={query} onChange={event=>setQuery(event.target.value)} placeholder="Title or message"/>
      <Flex align="center" gap="3">
        <Choice label="Search project" value={scope} onChange={setScope} items={[[ 'all','All projects' ],[ 'fixture','Calendar fixture' ],...projects.map(project=>[project.id,project.name] as const)]}/>
        <Text as="label" size="1"><Flex as="span" align="center" gap="2"><Checkbox checked={includeArchived} onCheckedChange={value=>setIncludeArchived(value===true)}/> Include archived</Flex></Text>
      </Flex>
      <ScrollArea style={{maxHeight:430}}><Flex direction="column" gap="1" p="1">
        {term&&!hits.length&&<Text size="2" color="gray">No matching chats or messages.</Text>}
        {hits.map(({chat,index,excerpt})=><Button key={chat.id+':'+(index??'title')} variant="ghost" color="gray" size="1"
          style={{margin:0,height:'auto',minHeight:34,justifyContent:'start',textAlign:'left'}}
          onClick={()=>{onClose();onOpen(chat,index);}}>
          <Flex direction="column" minWidth="0" py="1">
            <Text weight="medium" truncate>{chat.title} · {names.get(chat.project_id||'')||'Calendar fixture'}{chat.archived?' · Archived':''}</Text>
            {excerpt&&<Text color="gray" truncate>{excerpt}</Text>}
          </Flex>
        </Button>)}
      </Flex></ScrollArea>
    </Flex>
  </Dialog>;
}

type FileHit={path:string;line:number;excerpt:string};

export function FileSearch({project,onOpen,onEdit,canEdit,onClose}:{
  project:Project; onOpen:(path:string,line:number)=>void; onEdit:(path:string,line:number)=>void;
  canEdit:(path:string)=>boolean; onClose:()=>void;
}) {
  const [query,setQuery]=useState('');
  const [path,setPath]=useState('');
  const [result,setResult]=useState<{hits:FileHit[];limited:boolean}>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const inFlight=useRef<AbortController|null>(null);
  useEffect(()=>()=>inFlight.current?.abort(),[]);

  function updateSearch(update:(value:string)=>void,value:string){
    inFlight.current?.abort();
    inFlight.current=null;
    setBusy(false);setResult(undefined);setError('');
    update(value);
  }
  async function search(event:FormEvent) {
    event.preventDefault();
    if(!query.trim()||busy)return;
    const pending=new AbortController();
    inFlight.current=pending;
    setBusy(true);setError('');setResult(undefined);
    try {
      const params=new URLSearchParams({query,path});
      const matches=await request<{hits:FileHit[];limited:boolean}>(`projects/${project.id}/search?${params}`,undefined,undefined,pending.signal);
      if(!pending.signal.aborted)setResult(matches);
    } catch(failure){if(!pending.signal.aborted)setError((failure as Error).message);}
    finally{
      if(inFlight.current===pending){inFlight.current=null;if(!pending.signal.aborted)setBusy(false);}
    }
  }
  return <Dialog title="Search in files" subtitle={project.name} maxWidth="640px" onClose={onClose}>
    <form onSubmit={event=>void search(event)}>
      <Flex gap="2" align="center" wrap="wrap">
        <TextField.Root autoFocus size="2" aria-label="Search file contents" placeholder="Text to find" value={query} maxLength={256} onChange={event=>updateSearch(setQuery,event.target.value)} style={{flex:1}}/>
        <TextField.Root size="2" aria-label="Filter paths" placeholder="Filter paths" title="Filter by path or extension, such as ext:ts" value={path} maxLength={256} onChange={event=>updateSearch(setPath,event.target.value)}/>
        <Button size="1" disabled={busy||!query.trim()}>{busy?'Searching…':'Search'}</Button>
      </Flex>
    </form>
    <ScrollArea mt="2" style={{maxHeight:430}}>
      <Flex direction="column" gap="1" p="1">
        {error&&<Text size="2" color="red" role="alert">{error}</Text>}
        {result?.limited&&<Text size="1" color="gray">Showing the first 200 matches. Narrow the search to find more.</Text>}
        {result&&!result.hits.length&&<Text size="2" color="gray">No matching lines.</Text>}
        {result?.hits.map(hit=><Flex key={hit.path+':'+hit.line} align="center" gap="1">
          <Button size="1" variant="ghost" color="gray"
            style={{flex:1,minWidth:0,margin:0,height:'auto',minHeight:34,justifyContent:'start',textAlign:'left'}}
            onClick={()=>{onClose();onOpen(hit.path,hit.line);}}>
            <Flex direction="column" minWidth="0" py="1">
              <Text weight="medium" truncate>{hit.path}:{hit.line}</Text>
              <Text color="gray" truncate>{hit.excerpt}</Text>
            </Flex>
          </Button>
          {canEdit(hit.path)&&<Glyph label={`Edit ${hit.path} at line ${hit.line}`}
            onClick={()=>{onClose();onEdit(hit.path,hit.line);}}><Pencil size={13}/></Glyph>}
        </Flex>)}
      </Flex>
    </ScrollArea>
  </Dialog>;
}
