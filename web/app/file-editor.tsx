'use client';

import { useEffect, useRef, useState } from 'react';
import { Box, Button, Callout, Code, Flex, Text } from '@radix-ui/themes';
import { Save } from 'lucide-react';
import { basicSetup } from 'codemirror';
import { Compartment, EditorState, Prec } from '@codemirror/state';
import { languages } from '@codemirror/language-data';
import { LanguageDescription, syntaxHighlighting } from '@codemirror/language';
import { classHighlighter } from '@lezer/highlight';
import { EditorView, keymap } from '@codemirror/view';
import { Dialog, request } from './workspace';
import { tabId, tabPanelId } from './workspace-tabs';

export type EditorFile = {text:string;version:string;line_ending:'\n'|'\r\n'};
export type EditorTab = {id:string;projectId:string;path:string;session:{file:EditorFile;draft:string};location?:{line:number};dirty:boolean;saving:boolean};

const appearance=(dark:boolean,font:number)=>EditorView.theme({
  '&': {height:'100%',fontSize:font+'px',backgroundColor:'var(--color-background)',color:'var(--gray-12)'},
  '.cm-scroller': {overflow:'auto'},
  '.cm-gutters': {backgroundColor:'var(--gray-2)',color:'var(--gray-11)',borderColor:'var(--gray-a5)'},
  '.cm-activeLineGutter,.cm-activeLine': {backgroundColor:'var(--gray-a3)'},
  '.cm-content': {caretColor:'var(--gray-12)'},
}, {dark});

export function FileEditor({tab,visible,dark,font,onState,onAttach}:{
  tab:EditorTab;visible:boolean;dark:boolean;font:number;onState:(id:string,changes:{dirty?:boolean;saving?:boolean})=>void;onAttach?:(start:number,end:number)=>void;
}) {
  const [initial,setInitial]=useState({text:tab.session.draft});
  const [problem,setProblem]=useState('');
  const [confirmReload,setConfirmReload]=useState(false);
  const [wrap,setWrap]=useState(true);
  const [selection,setSelection]=useState<{start:number;end:number}>();
  const parent=useRef<HTMLDivElement>(null);
  const editor=useRef<EditorView>(null);
  const saving=useRef(false);
  const [configuration]=useState(()=>({style:new Compartment(),lines:new Compartment()}));
  const update=useRef(onState);
  const look=useRef({dark,font,wrap});
  const saveAction=useRef<()=>void>(()=>{});
  const {id,path,projectId,location,session}=tab;
  const lastLocation=useRef<EditorTab['location']>(undefined);
  const endpoint='projects/'+encodeURIComponent(projectId)+'/editor';

  async function saveFile(){
    const view=editor.current;
    if(!view||saving.current)return;
    const text=session.draft;
    if(text===session.file.text)return;
    saving.current=true;update.current(id,{saving:true});setProblem('');
    try {
      const previous=session.file;
      const saved=await request<EditorFile>(endpoint,{path,text,version:previous.version});
      session.file=saved.text.includes('\n')?saved:{...saved,line_ending:previous.line_ending};
      update.current(id,{dirty:session.draft!==session.file.text});
    } catch(error) {
      setProblem((error as Error).message);
    } finally {
      saving.current=false;
      update.current(id,{saving:false});
    }
  }

  async function reload(){
    if(saving.current)return;
    saving.current=true;update.current(id,{saving:true});setProblem('');
    try {
      const file=await request<EditorFile>(endpoint+'?'+new URLSearchParams({path}));
      session.file=file;session.draft=file.text;setSelection(undefined);setInitial({text:file.text});setConfirmReload(false);
      update.current(id,{dirty:false});
    } catch(error) {
      setProblem((error as Error).message);setConfirmReload(false);
    } finally {
      saving.current=false;update.current(id,{saving:false});
    }
  }

  useEffect(()=>{
    update.current=onState;
    saveAction.current=()=>void saveFile();
  });
  useEffect(()=>{
    look.current={dark,font,wrap};
    editor.current?.dispatch({effects:[
      configuration.style.reconfigure(appearance(dark,font)),
      configuration.lines.reconfigure(wrap?EditorView.lineWrapping:[]),
    ]});
  },[dark,font,wrap,configuration]);

  useEffect(()=>{
    if(!parent.current)return;
    const mode=new Compartment();
    const state=EditorState.create({
      doc:initial.text,
      extensions:[
        basicSetup,
        syntaxHighlighting(classHighlighter),
        mode.of([]),
        configuration.style.of(appearance(look.current.dark,look.current.font)),
        configuration.lines.of(look.current.wrap?EditorView.lineWrapping:[]),
        EditorView.contentAttributes.of({'aria-label':'Edit '+path,'spellcheck':'false'}),
        Prec.high(keymap.of([{key:'Mod-s',run:()=>{saveAction.current();return true;}}])),
        EditorView.updateListener.of(change=>{
          if(change.selectionSet||change.docChanged){
            const {from,to,empty}=change.state.selection.main;
            setSelection(empty?undefined:{start:change.state.doc.lineAt(from).number,end:change.state.doc.lineAt(to-1).number});
          }
          if(!change.docChanged)return;
          session.draft=change.state.doc.toString().replaceAll('\n',session.file.line_ending);
          update.current(id,{dirty:session.draft!==session.file.text});
        }),
      ],
    });
    const view=new EditorView({state,parent:parent.current});
    editor.current=view;
    const language=LanguageDescription.matchFilename(languages,path);
    void language?.load().then(support=>{
      if(editor.current===view)view.dispatch({effects:mode.reconfigure(support)});
    }).catch(()=>{ /* Files remain editable as plain text if a parser fails to load. */ });
    return ()=>{editor.current=null;view.destroy();};
  },[id,path,initial,configuration,session]);

  useEffect(()=>{
    const view=editor.current;
    if(!view||!visible||!location||lastLocation.current===location)return;
    lastLocation.current=location;
    const line=Math.max(1,Math.min(location.line,view.state.doc.lines));
    const target=view.state.doc.line(line).from;
    view.dispatch({selection:{anchor:target},effects:EditorView.scrollIntoView(target,{y:'center'})});
    view.focus();
  },[location,visible]);

  useEffect(()=>{
    if(visible){
      editor.current?.requestMeasure();
      if(!document.activeElement?.matches('[data-workspace-tab]'))editor.current?.focus();
    }
  },[visible,initial]);

  return <section id={tabPanelId('file',id)} role="tabpanel" hidden={!visible} tabIndex={visible?0:undefined} aria-labelledby={tabId('file',id)} aria-label={'Editor for '+path} style={{display:visible?'flex':'none',flexDirection:'column',flex:'1 1 0%',minHeight:0,minWidth:0}}>
    <Flex align="center" justify="between" gap="2" px="3" py="2" style={{borderBottom:'1px solid var(--gray-a5)'}}>
      <Flex align="center" gap="2" minWidth="0"><Code truncate title={path}>{path}</Code>{tab.dirty&&<Text size="1" color="gray">Unsaved</Text>}</Flex>
      <Flex gap="2" flexShrink="0">
        {onAttach&&<Button size="1" variant="ghost" color="gray" disabled={!selection||tab.dirty||tab.saving}
          title={tab.dirty?'Save the file before attaching its lines':undefined}
          onClick={()=>{if(selection)onAttach(selection.start,selection.end);}}>Attach selected lines</Button>}
        <Button size="1" variant="ghost" color="gray" aria-pressed={wrap} onClick={()=>setWrap(!wrap)}>Wrap lines</Button>
        <Button size="1" variant="soft" disabled={!tab.dirty||tab.saving} onClick={()=>void saveFile()}><Save size={13}/>{tab.saving?'Saving…':'Save'}</Button>
      </Flex>
    </Flex>
    {problem&&<Callout.Root size="1" color="red" m="2" role="alert">
      <Callout.Text>{problem}</Callout.Text>
      <Button size="1" variant="soft" color="gray" onClick={()=>setConfirmReload(true)}>Reload from disk</Button>
    </Callout.Root>}
    <Box ref={parent} className="tiller-syntax" style={{flex:'1 1 0%',minHeight:0,overflow:'hidden'}}/>
    {confirmReload&&<Dialog title="Reload from disk" subtitle="Replace this editor draft with the latest version on disk?" onClose={()=>setConfirmReload(false)}>
      <Flex justify="end" gap="2"><Button color="gray" variant="soft" onClick={()=>setConfirmReload(false)}>Keep editing</Button><Button disabled={tab.saving} onClick={()=>void reload()}>Reload file</Button></Flex>
    </Dialog>}
  </section>;
}
