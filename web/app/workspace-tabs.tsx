'use client';

import { useEffect, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { Button, Flex, Text } from '@radix-ui/themes';
import { X } from 'lucide-react';
import { Glyph } from './workspace';

export type WorkspaceTabKind = 'chat' | 'file';

export function tabId(kind:WorkspaceTabKind,id:string) {
  return `tiller-${kind}-tab-${encodeURIComponent(id)}`;
}

export function tabPanelId(kind:WorkspaceTabKind,id:string) {
  return `tiller-${kind}-panel-${encodeURIComponent(id)}`;
}

type Tab = {
  id: string;
  label: string;
  title: string;
  accessibleLabel?: string;
  icon: ReactNode;
  closeLabel: string;
  closeDisabled?: boolean;
};

export function WorkspaceTabs({kind,label,tabs,selected,onActivate,onClose,style}:{
  kind: WorkspaceTabKind;
  label: string;
  tabs: Tab[];
  selected?: string;
  onActivate: (id:string)=>void;
  onClose: (id:string)=>void;
  style?: CSSProperties;
}) {
  const [focused,setFocused]=useState<string>();
  const entry=tabs.find(tab=>tab.id===focused)??tabs.find(tab=>tab.id===selected)??tabs[0];
  const size=kind==='chat'?'2':'1';

  useEffect(()=>{
    if(selected)document.getElementById(tabId(kind,selected))?.scrollIntoView({inline:'nearest',block:'nearest'});
  },[kind,selected,tabs.length]);

  function onKey(event:KeyboardEvent<HTMLButtonElement>,index:number) {
    if(event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||event.nativeEvent.isComposing)return;
    let target: Tab | undefined;
    switch(event.key){
      case 'ArrowLeft': target=tabs[(index-1+tabs.length)%tabs.length];break;
      case 'ArrowRight': target=tabs[(index+1)%tabs.length];break;
      case 'Home': target=tabs[0];break;
      case 'End': target=tabs.at(-1);break;
      case 'Enter':
      case ' ': onActivate(tabs[index].id);break;
      case 'Delete':
        if(!tabs[index].closeDisabled)onClose(tabs[index].id);
        break;
      default: return;
    }
    event.preventDefault();
    if(target){
      const button=document.getElementById(tabId(kind,target.id));
      button?.focus({preventScroll:true});
      button?.scrollIntoView({inline:'nearest',block:'nearest'});
    }
  }

  return <Flex gap="1" overflowX="auto" overflowY="hidden" className="tiller-tabstrip" style={style}
    role="tablist" aria-label={label} onBlur={event=>{
      if(!event.currentTarget.contains(event.relatedTarget))setFocused(undefined);
    }}>
    {tabs.map((tab,index)=>{
      const active=tab.id===selected;
      return <Flex key={tab.id} align="center" gap="1" flexShrink="0" maxWidth="220px" role="presentation">
        <Button size={size} role="tab" id={tabId(kind,tab.id)} data-workspace-tab="" title={tab.title}
          aria-selected={active} aria-controls={tabPanelId(kind,tab.id)} aria-label={tab.accessibleLabel}
          aria-keyshortcuts={tab.closeDisabled?undefined:'Delete'} tabIndex={tab===entry?0:-1}
          data-tiller-indicator={active&&kind==='chat'?'tab':undefined} variant={active?'soft':'ghost'}
          color={active&&kind==='chat'?undefined:'gray'} style={{minWidth:0}}
          onFocus={()=>setFocused(tab.id)} onKeyDown={event=>onKey(event,index)}
          onClick={event=>{event.currentTarget.focus();onActivate(tab.id);}}>
          {tab.icon}<Text truncate>{tab.label}</Text>
        </Button>
        <Glyph size={size} tabIndex={-1} label={tab.closeLabel} disabled={tab.closeDisabled}
          onClick={()=>onClose(tab.id)}><X size={12}/></Glyph>
      </Flex>;
    })}
  </Flex>;
}
