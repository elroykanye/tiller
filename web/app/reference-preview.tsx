'use client';

import { useEffect, useState } from 'react';
import { Box, Button, Callout, Checkbox, Flex, Text, TextField } from '@radix-ui/themes';
import { Dialog, request, type ReviewedReference } from './workspace';

type Excerpt = {text:string;version:string;line_count:number;truncated:boolean;source?:'pdf'|'image';image_url?:string};
export const attachableImage=/\.(png|jpe?g)$/i;
export type ReferenceTarget = {projectId:string;chatId:string;path:string;start?:number;end?:number;replace?:number};

export function ReferencePreview({target,onClose,onAttach}:{
  target:ReferenceTarget;onClose:()=>void;onAttach:(reference:ReviewedReference)=>void;
}){
  const image=attachableImage.test(target.path);
  const [range,setRange]=useState(!image&&target.start!==undefined);
  const [loadedImage,setLoadedImage]=useState<string>();
  const [start,setStart]=useState(String(target.start??1));
  const [end,setEnd]=useState(String(target.end??(target.start??1)));
  const [result,setResult]=useState<{key:string;excerpt:Excerpt}>();
  const [attaching,setAttaching]=useState(false);
  const [retry,setRetry]=useState(0);
  const [failure,setFailure]=useState<{key:string;message:string}>();
  const first=Number(start), last=Number(end);
  const valid=!range||(Number.isSafeInteger(first)&&Number.isSafeInteger(last)&&first>0&&first<=last);
  const query=new URLSearchParams({path:target.path});
  if(range){query.set('start_line',start);query.set('end_line',end);}
  const key='projects/'+target.projectId+'/reference?'+query;
  const excerpt=result?.key===key?result.excerpt:undefined;
  const problem=failure?.key===key?failure.message:undefined;

  useEffect(()=>{
    if(!valid)return;
    let active=true;
    const timer=window.setTimeout(()=>{
      void request<Excerpt>(key)
        .then(excerpt=>{if(active){setResult({key,excerpt});setFailure(undefined);}})
        .catch(error=>{if(active)setFailure({key,message:(error as Error).message});});
    },150);
    return ()=>{active=false;window.clearTimeout(timer);};
  },[key,valid,retry]);

  async function attach(){
    if(!excerpt||attaching)return;
    const reference={path:target.path,start_line:range?first:null,end_line:range?last:null,version:excerpt.version,...(excerpt.source==='image'?{image:true}:{})};
    setAttaching(true);
    try {
      if(excerpt.source==='pdf')await request('projects/'+target.projectId+'/reference',reference);
      onAttach(reference);
    } catch(error){setFailure({key,message:(error as Error).message});}
    finally{setAttaching(false);}
  }

  return <Dialog title="Preview reference" subtitle={target.path} onClose={onClose} maxWidth="620px">
    <Flex direction="column" gap="3">
      {!image&&<Flex asChild align="center" gap="2"><label><Checkbox checked={range} onCheckedChange={value=>setRange(value===true)}/><Text size="2">Choose line range</Text></label></Flex>}
      {range&&<Flex gap="3">
        <Text as="label" size="2">First line<TextField.Root type="number" min="1" max={result?.excerpt.line_count} value={start} onChange={event=>setStart(event.target.value)}/></Text>
        <Text as="label" size="2">Last line<TextField.Root type="number" min="1" max={result?.excerpt.line_count} value={end} onChange={event=>setEnd(event.target.value)}/></Text>
      </Flex>}
      {(!valid||problem)&&<Callout.Root size="1" color="red" role="alert"><Callout.Text>{problem||'Choose a valid line range.'}</Callout.Text></Callout.Root>}
      {excerpt?.source==='pdf'&&<Text size="1" color="gray">Extracted PDF text from the first 50 pages. Images and page layout stay in the document.</Text>}
      {valid&&problem&&<Flex><Button size="1" variant="soft" onClick={()=>{setFailure(undefined);setRetry(value=>value+1);}}>Retry preview</Button></Flex>}
      {valid&&!problem&&(!excerpt?<Text size="2" color="gray" role="status">Loading excerpt…</Text>:<>
        {excerpt.source==='image'&&excerpt.image_url?<Box p="2" style={{textAlign:'center'}}>
          <img src={excerpt.image_url} alt={'Image to attach '+target.path} style={{maxWidth:'100%',maxHeight:'42vh',objectFit:'contain'}}
            onLoad={()=>setLoadedImage(excerpt.version)}
            onError={()=>setFailure({key,message:'This image could not be decoded. Choose a valid PNG or JPEG.'})}/>
        </Box>:<Box p="2" style={{maxHeight:'34vh',overflow:'auto',background:'var(--gray-a3)',borderRadius:'var(--radius-2)'}}>
          <pre aria-label="Text sent to model" tabIndex={0} style={{margin:0,whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{excerpt.text||'(Empty excerpt)'}</pre>
        </Box>}
        {excerpt.truncated&&<Text size="1" color="gray">The excerpt is limited to 2,400 characters.</Text>}
      </>)}
      <Flex justify="end" gap="2">
        <Button size="2" variant="soft" color="gray" onClick={onClose}>Cancel</Button>
        <Button size="2" disabled={!valid||!excerpt||!!problem||attaching||image&&loadedImage!==excerpt?.version} onClick={()=>void attach()}>{image?'Attach image':'Attach excerpt'}</Button>
      </Flex>
    </Flex>
  </Dialog>;
}
