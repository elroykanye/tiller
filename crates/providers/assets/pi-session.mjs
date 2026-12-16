import {copyFileSync,existsSync,readFileSync, mkdtempSync, writeFileSync, renameSync, rmSync, realpathSync, openSync, closeSync, fsyncSync} from 'node:fs';
import {join,dirname} from 'node:path';
import { pathToFileURL } from 'node:url';

const sdkUrl = pathToFileURL(process.env.WORKBENCH_PI_SDK);
const { buildSessionProjection, SessionManager } = await import(sdkUrl.href);
const [directory, id, sessionFile] = process.argv.slice(2);
const request = JSON.parse(readFileSync(0,'utf8'));
const managed=process.env.TILLER_HISTORY_DIRECTORY;
function loadSession(){
  if(!managed)return SessionManager.open(sessionFile,directory);
  if(realpathSync(managed)!==directory || dirname(sessionFile)!==directory)throw Error('Invalid managed history');
  if(request.action==='label')return SessionManager.open(sessionFile,directory);
  const lines=readFileSync(sessionFile,'utf8').split('\n');
  lines.pop(); // Only complete native records are visible to observers.
  const entries=lines.map(line=>JSON.parse(line));
  if(entries[0]?.type!=='session'||entries[0]?.id!==id||entries[0]?.cwd!==process.cwd())throw Error('Invalid native history identity');
  const view=SessionManager.inMemory(entries[0].cwd);
  view.sessionDir=directory;
  view._loadEntries(entries);
  return view;
}
if(managed && request.action==='label'){
  const {installNativeWriter}=await import('./native-writer.mjs');
  installNativeWriter(SessionManager,managed,'desktop');
}
const session = loadSession();
if (session.getSessionId() !== id || session.getSessionDir() !== directory) throw Error('Session did not match the selected chat.');

function text(content, limit) {
  const value = typeof content === 'string' ? content
    : Array.isArray(content) ? content.filter(block=>block.type==='text').map(block=>block.text).join('\n') : '';
  return value.slice(0, limit);
}

const subscription = {'openai-codex':'GPT','claude-code-cli':'Claude'};
// A subscription by its short name, every other provider by Pi's own id, as the chat's live replies are recorded.
function speakerOf(message) {
  if(message.role==='user')return 'You';
  if(message.role==='assistant')return subscription[message.provider]??(message.provider||'GPT');
}
const speaker = entry=>speakerOf(entry.message);

const target = request.entry ? session.getEntry(request.entry) : undefined;
if (request.entry && !target) throw Error('Pi could not find this history entry.');
if (request.action === 'label') {
  session.appendLabelChange(target.id, request.label || undefined);
} else if (request.action === 'fork') {
  let stage;
  if(managed){
    stage=mkdtempSync(join(dirname(directory),'.fork-'));
    session.sessionDir=stage;
    session.sessionFile=sessionFile;
    session.persist=true;
  }
  try{
  const worktree=managed&&process.env.TILLER_FORK_WORKTREE;
  if(worktree)session.cwd=realpathSync(worktree);
  const file = session.createBranchedSession(target.id);
  if(!file)throw Error('Pi could not fork this history entry.');
  // Pi defers its first flush for metadata-only branches. Publish a complete fork
  // even when the selected checkpoint predates the first user message.
  if(stage && !existsSync(file))session._rewriteFile();
  const branch = SessionManager.open(file, directory);
  const messages = branch.getBranch().filter(entry=>entry.type==='message'&&speaker(entry))
    .slice(-40).map(entry=>({speaker:speaker(entry),text:text(entry.message.content,5000)}))
    .filter(message=>message.text);
  if(stage){
    const fork=branch.getSessionId();
    if(existsSync(join(directory,'agent-model.json'))){
      const savedModel=join(stage,'agent-model.json');
      copyFileSync(join(directory,'agent-model.json'),savedModel);
      const fd=openSync(savedModel,'r');try{fsyncSync(fd)}finally{closeSync(fd)}
    }
    if(existsSync(join(directory,"allowed-tools.json")))copyFileSync(join(directory,"allowed-tools.json"),join(stage,"allowed-tools.json"));
    if(!worktree&&existsSync(join(directory,"project-id")))copyFileSync(join(directory,"project-id"),join(stage,"project-id"));
    writeFileSync(join(stage,'session.json'),JSON.stringify({version:1,id:fork,cwd:session.getCwd(),origin:{session:id,entry:target.id}}),{flag:'wx',mode:0o600});
    for(const path of [file,join(stage,'session.json'),...(existsSync(join(stage,'allowed-tools.json'))?[join(stage,'allowed-tools.json')]:[]),...(existsSync(join(stage,'project-id'))?[join(stage,'project-id')]:[]),stage]){
      const fd=openSync(path,'r');try{fsyncSync(fd);}finally{closeSync(fd);}
    }
    renameSync(stage,join(dirname(directory),fork));
    const parent=openSync(dirname(directory),'r');try{fsyncSync(parent);}finally{closeSync(parent);}
  }
  console.log(JSON.stringify({session:branch.getSessionId(),messages:managed?[]:messages}));
  }finally{if(stage)rmSync(stage,{recursive:true,force:true});}
} else if (request.action === 'tree') {
  const entries = session.getEntries();
  const rows = entries.filter(entry=>entry.type!=='label').slice(-240).map(entry=>({
    id:entry.id, parent:entry.parentId, kind:entry.type, role:entry.message?.role, label:session.getLabel(entry.id),
    when:entry.timestamp,
    text:entry.type==='message'&&speaker(entry) ? text(entry.message.content,1200)
      : entry.type==='compaction'||entry.type==='branch_summary' ? text(entry.summary,3000) : undefined,
    tokens_before:entry.type==='compaction'?entry.tokensBefore:undefined,
    model:entry.type==='model_change'?entry.modelId:undefined,
  }));
  const branch = session.getBranch();
  const cache = branch.filter(entry=>entry.type==='usage'&&entry.kind==='cache_warm'&&entry.usage);
  const usage = cache.reduce((counts,entry)=>({
    input:counts.input+(entry.usage.input||0),output:counts.output+(entry.usage.output||0),
    cacheRead:counts.cacheRead+(entry.usage.cacheRead||0),cacheWrite:counts.cacheWrite+(entry.usage.cacheWrite||0),
  }),{input:0,output:0,cacheRead:0,cacheWrite:0});
  const { computeCacheWaste } = await import(new URL('./core/cache-stats.js',sdkUrl));
  const metered = branch.flatMap(entry=>{
    if (entry.type!=='message'||entry.message.role!=='assistant') return [entry];
    const message = entry.message;
    if (!message.usage||message.stopReason==='error'||message.stopReason==='aborted') return [];
    // Historic entries can predate the cost fields. Report Pi's token estimate only.
    const recorded = message.usage;
    return [{...entry,message:{...message,usage:{input:0,cacheRead:0,cacheWrite:0,...recorded,
      cost:{ input:0,cacheRead:0,cacheWrite:0,...recorded.cost }}}}];
  });
  const misses = computeCacheWaste(metered,{getModel:()=>undefined});
  const repliesWithCacheReads = metered.filter(entry=>entry.type==='message' && entry.message.role==='assistant'
    && entry.message.usage.cacheRead>0).length;
  const checkpoint = session.buildSessionProjection().entries
    .find(item=>item.sourceEntry.type==='compaction' && item.messages.length>0)?.sourceEntry;
  let compaction;
  if (checkpoint) {
    const checkpointContext = buildSessionProjection(entries, checkpoint.id).entries;
    const system = checkpointContext.find(item=>item.sourceEntry.id===checkpoint.id)?.messages.find(message=>message.role==='system');
    const retained = checkpointContext
      .filter(item=>item.sourceEntry.id!==checkpoint.id)
      .flatMap(item=>item.messages.map((message,index)=>({id:`${item.sourceEntry.id}-${index}`,message})));
    const offset = Number.isSafeInteger(request.retained_offset)
      ? Math.max(0,Math.min(request.retained_offset,Math.floor(Math.max(0,retained.length-1)/24)*24)) : 0;
    const previews = retained.slice(offset,offset+24).map(({id,message})=>({
      id, role:message.role,
      speaker:speakerOf(message),
      tool:message.role==='toolResult'?message.toolName:undefined,
      text:message.role==='user'||message.role==='assistant'||message.role==='custom'
        ? text(message.content,1200) : undefined,
    }));
    compaction = { id:checkpoint.id, summary:text(checkpoint.summary,16000), tokens_before:checkpoint.tokensBefore,
      system_instructions:system?text(system.content,16000):undefined,
      first_kept_entry:checkpoint.firstKeptEntryId, usage:checkpoint.usage, retained_count:retained.length, retained_offset:offset, retained:previews };
  }
  console.log(JSON.stringify({rows,leaf:session.getLeafId(),count:entries.length,
    truncated:entries.filter(entry=>entry.type!=='label').length>rows.length,
    cache:{refreshes:cache.length,usage,replies_with_cache_reads:repliesWithCacheReads,
      miss_count:misses.missCount,missed_tokens:misses.missedTokens},compaction}));
} else {
  throw Error('Unknown session operation.');
}
