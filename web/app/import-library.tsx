'use client';
import {useState} from 'react';
import {Button,Flex,Text,TextField} from '@radix-ui/themes';
export type ReferenceMetadata={title:string;doi:string;year:string;author:string};
export function LibraryImport({save}:{save:(records:ReferenceMetadata[])=>Promise<unknown>}){
 const [papers,setPapers]=useState<ReferenceMetadata[]>([]),[filter,setFilter]=useState('');
 const visible=papers.filter(p=>[p.title,p.author,p.doi,p.year].join(' ').toLowerCase().includes(filter.trim().toLowerCase()));
 const [error,setError]=useState(''),[busy,setBusy]=useState(false);
 return <Flex direction="column" gap="2"><label>Import BibTeX, RIS or Zotero CSL JSON <input type="file" accept=".bib,.ris,.json" disabled={busy} onChange={async e=>{
   const f=e.target.files?.[0];e.target.value='';if(!f)return;setError('');setPapers([]);setFilter('');setBusy(true);
   try{
     if(f.size>512000)throw Error('Choose a library export under 500 KiB.');
     const {Cite}=await import('@citation-js/core');await Promise.all([import('@citation-js/plugin-bibtex'),import('@citation-js/plugin-ris')]);
     const text=await f.text();let input:string|object[];
     if(f.name.toLowerCase().endsWith('.json')){const parsed=JSON.parse(text);if(!Array.isArray(parsed)||parsed.some(r=>!r||typeof r!=='object'))throw Error('Select a Zotero CSL JSON array.');input=parsed}
     else if(/^\s*(@[a-z]+\s*[{(]|TY  - )/i.test(text))input=text;else throw Error('Choose a BibTeX or RIS document.');
     const records=new Cite(input).data;
     if(!records.length||records.length>100)throw Error('Import 1–100 records at a time.');
     setPapers(records.map(r=>({title:r.title||'',doi:r.DOI||'',year:String(r.issued?.['date-parts']?.[0]?.[0]||''),author:(r.author||[]).map(a=>a.literal||[a.given,a.family].filter(Boolean).join(' ')).join(', ')})));
   }catch(e){setError((e as Error).message)}finally{setBusy(false)}
 }}/></label>{papers.length>0&&<>
   <TextField.Root aria-label="Search library records" placeholder="Filter by title, author, year or DOI" value={filter} onChange={e=>setFilter(e.target.value)}/>
   <ul aria-label="Matching papers">{visible.map((p,i)=><li key={i}>{p.title} · {p.author}</li>)}</ul>
   <Button disabled={busy||!visible.length} onClick={async()=>{setBusy(true);try{if(await save(visible))setPapers([])}finally{setBusy(false)}}}>Import {visible.length} matching papers</Button>
 </>}{error&&<Text color="red" role="alert">{error}</Text>}</Flex>;
}
