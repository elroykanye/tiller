'use client';

import { useEffect, useState, type ReactNode, type RefObject } from 'react';
import { languages } from '@codemirror/language-data';
import { LanguageDescription } from '@codemirror/language';
import { classHighlighter, highlightTree } from '@lezer/highlight';

type Token = {from:number;to:number;classes:string};

export function FileSource({path,text,line,mark,wrap,font}:{
  path:string;text:string;line?:number;mark:RefObject<HTMLElement|null>;wrap:boolean;font:number;
}) {
  const [highlight,setHighlight]=useState<{path:string;text:string;tokens:Token[]}>();
  useEffect(()=>{
    let active=true;
    const language=LanguageDescription.matchFilename(languages,path.split('/').at(-1)||path);
    void language?.load().then(support=>{
      if(!active)return;
      const tokens:Token[]=[];
      highlightTree(support.language.parser.parse(text),classHighlighter,(from,to,classes)=>{
        tokens.push({from,to,classes});
      });
      setHighlight({path,text,tokens});
    }).catch(()=>{ /* Fall back to plain text when a language loader is unavailable. */ });
    return ()=>{active=false;};
  },[path,text]);

  const tokens=highlight?.path===path&&highlight.text===text?highlight.tokens:[];
  function render(from:number,to:number) {
    const nodes:ReactNode[]=[];
    let offset=from;
    for(const token of tokens){
      if(token.to<=from)continue;
      if(token.from>=to)break;
      const start=Math.max(token.from,from);
      const end=Math.min(token.to,to);
      if(start>offset)nodes.push(text.slice(offset,start));
      nodes.push(<span className={token.classes} key={start}>{text.slice(start,end)}</span>);
      offset=end;
    }
    if(offset<to)nodes.push(text.slice(offset,to));
    return nodes;
  }

  const lines=line?text.split('\n'):[];
  const marked=line&&line<=lines.length;
  const start=marked?lines.slice(0,line-1).reduce((offset,value)=>offset+value.length+1,0):0;
  const end=marked?start+lines[line-1].length:0;
  return <pre className="tiller-syntax" style={{margin:0,font:`${font}px/1.65 var(--code-font-family)`,whiteSpace:wrap?'pre-wrap':'pre',overflowWrap:wrap?'anywhere':'normal'}}>
    {marked?<>{render(0,start)}<mark ref={mark} aria-label={`Matched line ${line}`} style={{background:'var(--accent-a5)',color:'inherit'}}>{render(start,end)}</mark>{render(end,text.length)}</>:render(0,text.length)}
  </pre>;
}
