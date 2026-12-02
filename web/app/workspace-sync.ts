import type { Workspace } from './workspace';

export type WorkspaceCursor = {epoch:string;revision:number};
type Entity = {id:string};
type ArrayChange = {offset:number;delete_count:number;items:unknown[]};
type Edit = {id:string;set?:Record<string,unknown>;splice?:Record<string,ArrayChange>;remove?:string[]};
type Collection<T> = {create?:T[];edit?:Edit[];remove?:string[];order?:string[]};
type Changes = {[K in keyof Workspace]?:Collection<Workspace[K][number]>};
export type WorkspaceFeed = {cursor:WorkspaceCursor;snapshot?:Workspace;changes?:Changes[]};

export function workspaceResponseIsCurrent(source:WorkspaceCursor|undefined,displayed:WorkspaceCursor|undefined,result:WorkspaceCursor) {
  if(displayed?.epoch===result.epoch)return result.revision>displayed.revision;
  return source===displayed;
}

function updateCollection<T extends Entity>(previous:T[], change?:Collection<T>):T[] {
  if (!change) return previous;
  const rows = new Map(previous.map(row=>[row.id,row]));
  for (const id of change.remove??[]) rows.delete(id);
  for (const row of change.create??[]) rows.set(row.id,row);
  for (const edit of change.edit??[]) {
    const current = rows.get(edit.id);
    if (!current) throw new Error('Workspace change refers to an unknown record.');
    const updated:Record<string,unknown> = {...current,...edit.set};
    for (const name of edit.remove??[]) delete updated[name];
    for (const [name,{offset,delete_count,items}] of Object.entries(edit.splice??{})) {
      const prior = updated[name];
      if (!Array.isArray(prior)||offset<0||delete_count<0||offset+delete_count>prior.length)
        throw new Error('Workspace history no longer matches the change feed.');
      updated[name]=[...prior.slice(0,offset),...items,...prior.slice(offset+delete_count)];
    }
    rows.set(edit.id,updated as T);
  }
  if (!change.order) return Array.from(rows.values());
  if (change.order.length!==rows.size) throw new Error('Workspace record order no longer matches the change feed.');
  return change.order.map(id=>{
    const row=rows.get(id);
    if (!row) throw new Error('Workspace order refers to an unknown record.');
    return row;
  });
}

export function applyWorkspaceFeed(previous:Workspace|undefined, feed:WorkspaceFeed) {
  if (feed.snapshot) return feed.snapshot;
  if (!previous || !Array.isArray(feed.changes)) throw new Error('The workspace change feed needs a snapshot.');
  return feed.changes.reduce<Workspace>((current,change)=>({
    projects:updateCollection(current.projects,change.projects),
    chats:updateCollection(current.chats,change.chats),
    runs:updateCollection(current.runs,change.runs),
  }),previous);
}
