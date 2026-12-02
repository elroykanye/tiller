'use client';

import { useMemo, useState } from 'react';
import { Button, Text } from '@radix-ui/themes';
import { ChevronDown, ChevronRight, File, Folder, FolderOpen } from 'lucide-react';
import { Empty } from './workspace';

type FileNode = { name: string; path: string; children?: Map<string, FileNode> };
const noFolders: ReadonlySet<string> = new Set();
const collator = new Intl.Collator(undefined, { numeric:true, sensitivity:'base' });

function fileTree(paths: string[], query: string) {
  const root = new Map<string, FileNode>();
  for (const path of paths) {
    if (query && !path.toLowerCase().includes(query)) continue;
    const segments = path.split('/');
    let level = root;
    for (const [index, name] of segments.entries()) {
      let entry = level.get(name);
      if (!entry) {
        entry = {name, path:segments.slice(0,index+1).join('/')};
        level.set(name,entry);
      }
      if (index < segments.length-1) level = entry.children ??= new Map();
    }
  }
  return root;
}

export function FileTree({paths, filter, selected, expanded=noFolders, toggle, open}:{
  paths: string[];
  filter: string;
  selected?: string;
  expanded?: ReadonlySet<string>;
  toggle: (path:string) => void;
  open: (path:string) => void;
}) {
  const query = filter.trim().toLowerCase();
  const root = useMemo(()=>fileTree(paths,query),[paths,query]);
  const [filtered,setFiltered] = useState<{query:string;collapsed:Set<string>}>();
  const collapsed = filtered?.query===query ? filtered.collapsed : noFolders;

  function toggleFolder(path:string) {
    if (!query) {
      toggle(path);
      return;
    }
    const next = new Set(collapsed);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    setFiltered({query,collapsed:next});
  }

  function rows(level:Map<string,FileNode>, depth:number) {
    return [...level.values()]
      .sort((a,b)=>Number(Boolean(b.children))-Number(Boolean(a.children))||collator.compare(a.name,b.name))
      .map(entry=>{
        const folder = Boolean(entry.children);
        const isOpen = folder && (query ? !collapsed.has(entry.path) : expanded.has(entry.path));
        const isSelected = !folder && selected===entry.path;
        return <li key={entry.path}>
          <Button size="2" type="button" variant={isSelected?'soft':'ghost'} color="gray"
            aria-expanded={folder?isOpen:undefined} aria-current={isSelected?'true':undefined}
            data-tiller-indicator={isSelected?'rail':undefined} title={entry.path}
            style={{display:'flex',width:'100%',margin:0,justifyContent:'start',paddingInlineStart:Math.min(depth,12)*10+5}}
            onClick={()=>folder?toggleFolder(entry.path):open(entry.path)}>
            <span aria-hidden="true" style={{display:'inline-flex',width:12,flexShrink:0}}>
              {folder&&(isOpen?<ChevronDown size={12}/>:<ChevronRight size={12}/>)}
            </span>
            {folder?(isOpen?<FolderOpen size={14}/>:<Folder size={14}/>):<File size={14}/>}
            <Text truncate>{entry.name}</Text>
          </Button>
          {isOpen&&entry.children&&<ul className="file-tree">{rows(entry.children,depth+1)}</ul>}
        </li>;
      });
  }

  if (!root.size) return <Empty>{query?'No matching files.':'No files to show.'}</Empty>;
  return <ul className="file-tree" aria-label="Project files">{rows(root,0)}</ul>;
}
