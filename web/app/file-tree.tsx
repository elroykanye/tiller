'use client';

import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ContextMenu, Flex, Text } from '@radix-ui/themes';
import { Braces, ChevronDown, ChevronRight, File, FileCode, FileImage, FileText, Folder, FolderOpen } from 'lucide-react';
import { Empty } from './workspace';

type FileNode = { name: string; path: string; children?: Map<string, FileNode> };
type TreeRow = { entry: FileNode; parent?: string; isOpen: boolean; children: TreeRow[] };
const noFolders: ReadonlySet<string> = new Set();
const collator = new Intl.Collator(undefined, { numeric:true, sensitivity:'base' });

function fileTree(paths: string[], query: string) {
  const root = new Map<string, FileNode>();
  const terms = query.split(/\s+/).filter(Boolean);
  for (const path of paths) {
    const lower = path.toLowerCase();
    const name = lower.slice(lower.lastIndexOf('/')+1);
    const dot = name.lastIndexOf('.');
    if (!terms.every(term => term.startsWith('ext:')
      ? dot>0&&dot<name.length-1&&name.slice(dot+1)===term.slice(4).replace(/^\.+/, '')
      : lower.includes(term))) continue;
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

function fileIcon(name:string) {
  const extension=name.split('.').at(-1)?.toLowerCase()??'';
  if (['svg','png','webp','jpg','jpeg','gif','avif','ico'].includes(extension)) return <FileImage size={15} color="var(--violet-10)"/>;
  if (['json','toml','yaml','yml','ini'].includes(extension)) return <Braces size={15} color="var(--amber-10)"/>;
  if (['ts','tsx','js','jsx','mjs','rs','go','py','css','html','sh','sql'].includes(extension)) return <FileCode size={15} color="var(--blue-10)"/>;
  if (['md','mdx','txt','pdf'].includes(extension)) return <FileText size={15} color="var(--cyan-10)"/>;
  return <File size={15}/>;
}

export function FileTree({paths, filter, selected, expanded=noFolders, toggle, open, edit, canEdit}:{
  paths: string[];
  filter: string;
  selected?: string;
  expanded?: ReadonlySet<string>;
  toggle: (path:string) => void;
  open: (path:string) => void;
  edit: (path:string) => void;
  canEdit: (path:string) => boolean;
}) {
  const query = filter.trim().toLowerCase();
  const root = useMemo(()=>fileTree(paths,query),[paths,query]);
  const [focused, setFocused] = useState<string>();
  const [menuPath, setMenuPath] = useState<string>();
  const items = useRef(new Map<string, HTMLLIElement>());
  const typeAhead = useRef({text:'', time:0});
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

  const visible: TreeRow[] = [];
  function buildRows(level: Map<string, FileNode>, parent?: string): TreeRow[] {
    return [...level.values()]
      .sort((a,b)=>Number(Boolean(b.children))-Number(Boolean(a.children))||collator.compare(a.name,b.name))
      .map(entry=>{
        const isOpen = !!entry.children && (query ? !collapsed.has(entry.path) : expanded.has(entry.path));
        const row: TreeRow = {entry, parent, isOpen, children:[]};
        visible.push(row);
        if (isOpen && entry.children) row.children = buildRows(entry.children, entry.path);
        return row;
      });
  }
  const rootRows = buildRows(root);
  const menuRow = visible.find(row=>row.entry.path===menuPath);
  const tabStop = visible.find(row=>row.entry.path===focused)
    ?? visible.find(row=>row.entry.path===selected)
    ?? visible[0];

  function activate(row: TreeRow) {
    if (row.entry.children) toggleFolder(row.entry.path);
    else open(row.entry.path);
  }

  function onKey(event: KeyboardEvent<HTMLLIElement>, row: TreeRow) {
    if (event.target!==event.currentTarget || event.altKey || event.nativeEvent.isComposing) return;
    if ((event.ctrlKey || event.metaKey) && event.key==='Enter' && !row.entry.children && canEdit(row.entry.path)) {
      event.preventDefault();
      edit(row.entry.path);
      return;
    }
    if (event.ctrlKey || event.metaKey) return;
    if (event.key.length!==1 || event.key===' ') typeAhead.current.text = '';
    const index = visible.indexOf(row);
    let next: string | undefined;
    switch (event.key) {
      case 'ArrowDown': next = visible[index+1]?.entry.path; break;
      case 'ArrowUp': next = visible[index-1]?.entry.path; break;
      case 'Home': next = visible[0]?.entry.path; break;
      case 'End': next = visible.at(-1)?.entry.path; break;
      case 'ArrowRight':
        if (row.isOpen) next = row.children[0]?.entry.path;
        else if (row.entry.children) toggleFolder(row.entry.path);
        break;
      case 'ArrowLeft':
        if (row.isOpen) toggleFolder(row.entry.path);
        else next = row.parent;
        break;
      case 'Enter':
      case ' ': activate(row); break;
      case 'ContextMenu':
      case 'F10': {
        if (event.key==='F10'&&!event.shiftKey) return;
        const bounds=event.currentTarget.firstElementChild?.getBoundingClientRect();
        event.currentTarget.dispatchEvent(new MouseEvent('contextmenu',{
          bubbles:true,cancelable:true,button:2,clientX:(bounds?.left??0)+20,clientY:bounds?.bottom??0,
        }));
        break;
      }
      default: {
        if (event.key.length!==1) return;
        const key = event.key.toLocaleLowerCase();
        const prior = event.timeStamp-typeAhead.current.time<600 ? typeAhead.current.text : '';
        const text = prior===key ? key : prior+key;
        typeAhead.current = {text,time:event.timeStamp};
        const from = text.length===1 ? index+1 : index;
        const search = [...visible.slice(from), ...visible.slice(0,from)];
        next = search.find(candidate=>candidate.entry.name.toLocaleLowerCase().startsWith(text))?.entry.path;
      }
    }
    event.preventDefault();
    const target = next ? items.current.get(next) : undefined;
    target?.focus({preventScroll:true});
    target?.firstElementChild?.scrollIntoView({block:'nearest',inline:'nearest'});
  }

  function renderRows(rows: TreeRow[], depth: number) {
    return rows.map(row=>{
      const {entry, isOpen, children} = row;
      const folder = Boolean(entry.children);
      const isSelected = !folder && selected===entry.path;
      return <li key={entry.path} role="treeitem" aria-label={entry.name} data-file-tree-path={entry.path} tabIndex={row===tabStop?0:-1}
        aria-expanded={folder?isOpen:undefined} aria-selected={folder?undefined:isSelected}
        ref={item=>{
          if (item) items.current.set(entry.path,item);
          else items.current.delete(entry.path);
        }}
        onFocus={event=>{
          if (event.currentTarget===event.target) setFocused(entry.path);
        }}
        onKeyDown={event=>onKey(event,row)}
        onClick={event=>{
          const {currentTarget, target} = event;
          if (target!==currentTarget && (!(target instanceof Element)
            || target.closest('[data-file-tree-row]')?.parentElement!==currentTarget)) return;
          typeAhead.current.text = '';
          currentTarget.focus({preventScroll:true});
          activate(row);
        }}>
        <Flex data-file-tree-row aria-hidden="true" title={entry.path} align="center" gap="1"
          data-tiller-indicator={isSelected?'rail':undefined}
          style={{paddingInlineStart:Math.min(depth,12)*12+5}}>
          <span className="file-tree-icon" style={{width:12}}>
            {folder&&(isOpen?<ChevronDown size={12}/>:<ChevronRight size={12}/>)}
          </span>
          <span className="file-tree-icon">{folder?(isOpen?<FolderOpen size={15}/>:<Folder size={15}/>):fileIcon(entry.name)}</span>
          <Text size="2" truncate>{entry.name}</Text>
        </Flex>
        {isOpen&&<ul role="group" className="file-tree">{renderRows(children,depth+1)}</ul>}
      </li>;
    });
  }

  if (!rootRows.length) return <Empty>{query?'No matching files.':'No files to show.'}</Empty>;
  return <ContextMenu.Root onOpenChange={open=>{if(!open)setMenuPath(undefined);}}>
    <ContextMenu.Trigger>
      <ul className="file-tree" role="tree" aria-label="Project files" onContextMenu={event=>{
        const item=event.target instanceof Element?event.target.closest<HTMLLIElement>('[data-file-tree-path]'):null;
        if(!item){event.preventDefault();return;}
        item.focus({preventScroll:true});
        setMenuPath(item.dataset.fileTreePath);
      }}>{renderRows(rootRows,0)}</ul>
    </ContextMenu.Trigger>
    <ContextMenu.Content size="1" color="gray" className="file-tree-menu">
      {menuRow&&(menuRow.entry.children
        ?<ContextMenu.Item onSelect={()=>toggleFolder(menuRow.entry.path)}>{menuRow.isOpen?'Collapse folder':'Expand folder'}</ContextMenu.Item>
        :<>
          <ContextMenu.Item onSelect={()=>open(menuRow.entry.path)}>Open file</ContextMenu.Item>
          {canEdit(menuRow.entry.path)&&<ContextMenu.Item shortcut="Ctrl+Enter" onSelect={()=>edit(menuRow.entry.path)}>Edit file</ContextMenu.Item>}
        </>)}
    </ContextMenu.Content>
  </ContextMenu.Root>;
}
