// The managed CLI and desktop run this preload before opening any Pi transcript.
import {
  closeSync, constants, existsSync, fsyncSync, ftruncateSync, linkSync, mkdirSync, openSync,
  fstatSync, lstatSync, readFileSync, readdirSync, readSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import {basename, dirname, join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {compactionProviders} from './pi-compaction-usage.mjs';

function processStart(pid) {
  if (process.platform === 'linux') {
    const identity = readFileSync('/proc/' + pid + '/stat','utf8').split(') ').at(-1).split(' ')[19];
    if (!/^\d+$/.test(identity || '')) throw Error('Tiller could not identify the session writer.');
    return identity;
  }
  const helper = process.env.TILLER_NATIVE_IDENTITY_HELPER;
  if (!helper) throw Error('Tiller could not identify the session writer.');
  const result = spawnSync(helper, ['--internal-process-identity', String(pid)],
    {encoding:'utf8', timeout:3000, maxBuffer:1024, windowsHide:true});
  const identity = result.stdout?.trim();
  if (result.status !== 0 || !/^(?:macos:\d+:\d+|windows:\d+)$/.test(identity || ''))
    throw Error('Tiller could not identify the session writer.');
  return identity;
}

function lockDescriptor(fd) {
  if (process.platform === 'linux')
    return spawnSync('/usr/bin/flock', ['-xn','3'], {stdio:['ignore','ignore','ignore',fd]}).status === 0;
  if (process.platform === 'darwin' && process.env.TILLER_NATIVE_IDENTITY_HELPER)
    return spawnSync(process.env.TILLER_NATIVE_IDENTITY_HELPER, ['--internal-native-writer-lock'],
      {stdio:['ignore','ignore','ignore',fd], timeout:3000}).status === 0;
  throw Error('Tiller could not lock this native session on this platform.');
}

function durableFile(path, bytes, replace) {
  const stage = path + '.tmp-' + randomUUID();
  const fd = openSync(stage, 'wx', 0o600);
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
  } finally { closeSync(fd); }
  try {
    if (replace) renameSync(stage, path);
    else linkSync(stage, path);
  } finally {
    if (existsSync(stage)) unlinkSync(stage);
  }
  const parent = openSync(dirname(path), 'r');
  try { fsyncSync(parent); } finally { closeSync(parent); }
}

// Preserve the exact torn bytes for inspection. Only the exclusive writer repairs the tail.
function recoverTail(path) {
  const fd = openSync(path, constants.O_RDWR | constants.O_NOFOLLOW);
  try {
    let end = statSync(path).size;
    const size = end;
    const block = Buffer.alloc(8192);
    while (end > 0) {
      const start = Math.max(0, end - block.length);
      const count = readSync(fd, block, 0, end - start, start);
      const newline = block.subarray(0, count).lastIndexOf(10);
      if (newline >= 0) { end = start + newline + 1; break; }
      end = start;
    }
    if (end === size) return;
    if (!end) throw Error('The native session has an incomplete header; its original bytes were preserved.');
    const bytes = Buffer.alloc(size - end);
    let index = 0;
    while (index < bytes.length) {
      const n = readSync(fd, bytes, index, bytes.length-index, end+index);
      if (!n) throw Error('Native history changed during recovery.');
      index += n;
    }
    durableFile(path + '.interrupted-' + randomUUID(), bytes, false);
    ftruncateSync(fd, end);
    fsyncSync(fd);
  } finally { closeSync(fd); }
}

export function installNativeWriter(Manager, dir, surface) {
  dir = realpathSync(dir);
  const {id, cwd, version} = JSON.parse(readFileSync(join(dir, 'session.json'), 'utf8'));
  if (version !== 1 || basename(dir) !== id || realpathSync(process.cwd()) !== cwd)
    throw Error('The managed session belongs to another project.');
  // The outer reservation is distinct from Pi's writer.lock. A supervised
  // launch inherits the helper's open file description; every other managed
  // writer obtains its own exclusive reservation before opening Pi history.
  const admissionPath = join(dir, 'admission.lock');
  const unresolvedPath = join(dir, 'admission-unresolved.json');
  const inherited = process.env.TILLER_ADMISSION_FD;
  const expectedAttempt = process.env.TILLER_ADMISSION_ATTEMPT;
  delete process.env.TILLER_ADMISSION_FD;
  delete process.env.TILLER_ADMISSION_ATTEMPT;
  let admission;
  if (inherited !== undefined) {
    if (!/^[0-9]+$/.test(inherited) || !expectedAttempt) throw Error('Invalid session reservation.');
    admission = Number(inherited);
    if (!Number.isSafeInteger(admission) || admission < 4) throw Error('Invalid session reservation.');
    const held = fstatSync(admission);
    const path = lstatSync(admissionPath);
    const intentFd = openSync(unresolvedPath, constants.O_RDONLY | constants.O_NOFOLLOW);
    let intent;
    try {
      if (!fstatSync(intentFd).isFile()) throw Error('Invalid session reservation.');
      intent = JSON.parse(readFileSync(intentFd, 'utf8'));
    } finally { closeSync(intentFd); }
    if (!held.isFile() || !path.isFile() || held.dev !== path.dev || held.ino !== path.ino
        || intent.version !== 1 || intent.session !== id || intent.attempt !== expectedAttempt)
      throw Error('The session reservation no longer matches this attempt.');
  } else {
    admission = openSync(admissionPath, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
  }
  const admitted = lockDescriptor(admission);
  if (!admitted) { closeSync(admission); throw Error('This session is still completing earlier work.'); }
  if (inherited === undefined) {
    let unresolved = false;
    try { lstatSync(unresolvedPath); unresolved = true; }
    catch (error) { if (error?.code !== 'ENOENT') { closeSync(admission); throw error; } }
    if (unresolved) {
      closeSync(admission);
      throw Error('Earlier session work needs recovery before another writer can start.');
    }
    if (existsSync(join(dir,'claim-reservation.json'))) {
      closeSync(admission);
      throw Error('A lane launch needs recovery before another writer can start.');
    }
  }
  const fd = openSync(join(dir, 'writer.lock'), constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
  // flock on an inherited descriptor locks the same open file description. Node retains it until exit.
  const lease = lockDescriptor(fd);
  if (!lease) { closeSync(fd); throw Error('This Pi session has another writer. Open it read-only or request takeover.'); }
  const ownerPath=join(dir,'owner.json');
  if(existsSync(ownerPath)){
    const previous=JSON.parse(readFileSync(ownerPath,'utf8'));
    const request=join(dir,'release-'+previous.epoch);
    if(existsSync(request)){
      const claim=JSON.parse(readFileSync(request,'utf8'));
      let live=false;
      if(claim.epoch===previous.epoch && Number.isInteger(claim.pid)){
        try{live=processStart(claim.pid)===claim.start;}catch{}
      }
      const surfaceMatches=surface===claim.target || (surface==='headless' && claim.target==='desktop');
      if(live && Date.now()-Math.max(statSync(request).mtimeMs,previous.heartbeat_ms)<60000 && (!surfaceMatches || process.ppid!==claim.pid)){
        closeSync(fd);throw Error('Another client has reserved this session for takeover.');
      }
    }
  }
  const epoch = randomUUID();
  const owner = {busy:false, permission:process.env.TILLER_TOOL_ACCESS||'review', edit_mode:process.env.TILLER_NATIVE_EDIT_MODE||'direct', version:1, id, epoch, pid:process.pid, surface, attempt:inherited===undefined?undefined:expectedAttempt,
    boot:process.platform==='linux'?readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim():undefined,
    process_start:processStart(process.pid)};
  const heartbeat=()=>durableFile(ownerPath,JSON.stringify({...owner,heartbeat_ms:Date.now()}),true);
  heartbeat();
  const pulse=setInterval(heartbeat,5000);
  pulse.unref();
  const suffix='_'+id+'.jsonl';
  for (const name of readdirSync(dir)) if(name.endsWith(suffix)) recoverTail(join(dir,name));

  const validate = path => {
    if (dirname(path)!==dir || !basename(path).endsWith(suffix)) throw Error('Open another managed session through Tiller.');
  };
  const proto=Manager.prototype;
  const unqueuedUsage=new Set();
  const writerLease={epoch,dir,attempt:inherited===undefined?undefined:expectedAttempt,unqueuedUsage,onTeamUsage:null,isTeamSession:()=>existsSync(join(dir,'team-binding.json')),saveContext(value){durableFile(join(dir,'context-usage.json'),JSON.stringify(value),true);},saveUsage(value){durableFile(join(dir,'usage.json'),JSON.stringify(value),true);},setActivity(activity){Object.assign(owner,activity);heartbeat();},setBusy(busy){owner.busy=busy;heartbeat();}};
  const setFile=proto._setSessionFile;
  proto._setSessionFile=function(path,...args){validate(path); return setFile.call(this,path,...args);};
  const create=proto.newSession;
  proto.newSession=function(options){
    if(this.persist && options?.id!==id)throw Error('Create a new managed session through Tiller.');
    return create.call(this,options);
  };
  const forkError=()=>{throw Error('Use the managed session fork action to create another writer.');};
  proto.createBranchedSession=forkError;
  Manager.forkFrom=forkError;
  proto._rewriteFile=function(){
    if(!this.persist||!this.sessionFile)return;
    validate(this.sessionFile);
    durableFile(this.sessionFile,this.fileEntries.map(entry=>JSON.stringify(entry)+'\n').join(''),true);
  };
  const persist=proto._persist;
  proto._persist=function(entry){
    if(!this.persist||!this.sessionFile)return;
    validate(this.sessionFile);
    if(entry.type==='compaction' && entry.usage && typeof entry.usage==='object'){
      const provider=compactionProviders.get(entry.usage);
      if(typeof provider==='string' && provider && Buffer.byteLength(provider)<=200)entry.tillerProvider=provider;
    }
    if(this.flushed){
      // Make an acknowledged record durable before Pi reports it to the caller.
      const out=openSync(this.sessionFile,constants.O_APPEND|constants.O_WRONLY|constants.O_NOFOLLOW);
      try{writeFileSync(out,JSON.stringify(entry)+'\n');fsyncSync(out);}finally{closeSync(out);}
    } else if(this._hasConversation() || (entry.type==="custom_message" || (entry.type==="custom" && ["tiller.start","tiller.loop-command"].includes(entry.customType)))){
      durableFile(this.sessionFile,this.fileEntries.map(e=>JSON.stringify(e)+'\n').join(''),false);
      this.flushed=true;
    } else {persist.call(this,entry);}
    if(entry.type==='usage' && entry.kind==='cache_warm' && entry.usage && existsSync(join(dir,'team-binding.json'))){
      unqueuedUsage.add(entry.id);
      try {
        const queue=join(dir,'usage-pending');
        mkdirSync(queue,{recursive:true,mode:0o700});
        const marker=join(queue,Buffer.from(entry.id).toString('base64url')+'.pending');
        if(!existsSync(marker))durableFile(marker,'',false);
        unqueuedUsage.delete(entry.id);
      } catch { /* The active owner retries the marker before another model request. */ }
      writerLease.onTeamUsage?.(entry.id);
    }
  };
  return writerLease;
}
