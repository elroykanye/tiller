// The managed CLI and desktop run this preload before opening any Pi transcript.
import {
  closeSync, constants, existsSync, fsyncSync, ftruncateSync, linkSync, mkdirSync, openSync,
  fstatSync, lstatSync, readFileSync, readdirSync, readSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import {basename, dirname, isAbsolute, join, toNamespacedPath} from 'node:path';
import {createRequire} from 'node:module';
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

// A supervised PID namespace receives its host PID over a private startup pipe.
// /proc/self still identifies this exact process inside that namespace.
function writerProcessIdentity() {
  const raw = process.env.TILLER_NATIVE_HOST_PID_FD;
  delete process.env.TILLER_NATIVE_HOST_PID_FD;
  if (raw === undefined) return {pid:process.pid, start:processStart(process.pid), namespaced:false};
  if (process.platform !== 'linux' || !/^[0-9]+$/.test(raw)) throw Error('Invalid writer identity channel.');
  const fd = Number(raw);
  if (!Number.isSafeInteger(fd) || fd < 4) throw Error('Invalid writer identity channel.');
  const bytes = Buffer.alloc(32);
  let count = 0;
  try {
    while (count < bytes.length) {
      const read = readSync(fd, bytes, count, bytes.length - count, null);
      if (!read) break;
      count += read;
      if (bytes[count - 1] === 10) break;
    }
  } finally { closeSync(fd); }
  const text = bytes.subarray(0, count).toString('ascii');
  if (!/^[1-9][0-9]*\n$/.test(text)) throw Error('Invalid writer identity.');
  const pid = Number(text.trim());
  if (!Number.isSafeInteger(pid) || pid > 0x7fffffff) throw Error('Invalid writer identity.');
  const start = readFileSync('/proc/self/stat','utf8').split(') ').at(-1).split(' ')[19];
  if (!/^\d+$/.test(start || '')) throw Error('Tiller could not identify the session writer.');
  return {pid, start, namespaced:true};
}

function lockDescriptor(fd) {
  if (process.platform === 'linux')
    return spawnSync('/usr/bin/flock', ['-xn','3'], {stdio:['ignore','ignore','ignore',fd]}).status === 0;
  if (process.platform === 'darwin' && process.env.TILLER_NATIVE_IDENTITY_HELPER)
    return spawnSync(process.env.TILLER_NATIVE_IDENTITY_HELPER, ['--internal-native-writer-lock'],
      {stdio:['ignore','ignore','ignore',fd], timeout:3000}).status === 0;
  throw Error('Tiller could not lock this native session on this platform.');
}

function sameWindowsDirectory(left,right) {
  const a=statSync(left,{bigint:true}), b=statSync(right,{bigint:true});
  if(!a.isDirectory() || !b.isDirectory())return false;
  if(a.dev!==0n && b.dev!==0n && a.ino!==0n && b.ino!==0n)
    return a.dev===b.dev && a.ino===b.ino;
  // Some filesystems do not expose stable file IDs. Exact canonical names
  // still establish equality without merging case-sensitive paths.
  return toNamespacedPath(realpathSync(left))===toNamespacedPath(realpathSync(right));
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
  const processIdentity = writerProcessIdentity();
  const inherited = process.env.TILLER_ADMISSION_FD;
  const expectedAttempt = process.env.TILLER_ADMISSION_ATTEMPT;
  let windowsAddon, windowsLease;
  if (process.platform === 'win32') {
    if (inherited !== undefined) throw Error('This session reservation cannot be transferred on Windows.');
    const addonPath = process.env.TILLER_NATIVE_WRITER_ADDON;
    if (!addonPath || !isAbsolute(addonPath)) throw Error('The Windows session writer is unavailable.');
    windowsAddon = createRequire(import.meta.url)(addonPath);
    windowsLease = windowsAddon.lock(dir);
    // Label operations may discard the returned object; keep the reservation
    // alive until this Node process exits, including across garbage collection.
    globalThis[Symbol.for('tiller.native.windows.lease')] = windowsLease;
  }
  delete process.env.TILLER_ADMISSION_FD;
  delete process.env.TILLER_ADMISSION_ATTEMPT;
  const readMetadata = name => windowsAddon ? windowsAddon.readSession(windowsLease,name) : readFileSync(join(dir,name),'utf8');
  const pathExists = path => { try { lstatSync(path); return true; } catch (error) { if (error?.code === 'ENOENT') return false; throw error; } };
  const save = (path, bytes, replace) => {
    if (!windowsAddon) return durableFile(path, bytes, replace);
    const parent=dirname(path);
    let name;
    if(sameWindowsDirectory(parent,dir))name=basename(path);
    else if(basename(parent)==='usage-pending' && sameWindowsDirectory(dirname(parent),dir))
      name=join('usage-pending',basename(path));
    else throw Error('Open another managed session through Tiller.');
    return windowsAddon.saveSession(windowsLease,name,bytes,replace);
  };
  const {id, cwd, version} = JSON.parse(readMetadata('session.json'));
  if (version !== 1 || basename(dir) !== id)
    throw Error('The managed session identity is invalid.');
  if (process.platform === 'win32') {
    // Rust can store a verbatim Windows path while Node returns a DOS path.
    // Compare the actual directories, not their differently formatted names.
    if(!sameWindowsDirectory(process.cwd(),cwd))
      throw Error('The managed session belongs to another project.');
  } else if (realpathSync(process.cwd()) !== cwd) {
    throw Error('The managed session belongs to another project.');
  }
  // The outer reservation is distinct from Pi's writer.lock. A supervised
  // launch inherits the helper's open file description; every other managed
  // writer obtains its own exclusive reservation before opening Pi history.
  const admissionPath = join(dir, 'admission.lock');
  const unresolvedPath = join(dir, 'admission-unresolved.json');
  let admission, fd;
  if (!windowsAddon && inherited !== undefined) {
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
  } else if (!windowsAddon) {
    admission = openSync(admissionPath, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
  }
  if (!windowsAddon) {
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
  fd = openSync(join(dir, 'writer.lock'), constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
  // flock on an inherited descriptor locks the same open file description. Node retains it until exit.
  const lease = lockDescriptor(fd);
  if (!lease) { closeSync(fd); throw Error('This Pi session has another writer. Open it read-only or request takeover.'); }
  }
  const ownerPath=join(dir,'owner.json');
  if(pathExists(ownerPath)){
    const previous=JSON.parse(readMetadata('owner.json'));
    const request=join(dir,'release-'+previous.epoch);
    if(pathExists(request)){
      const claim=JSON.parse(readMetadata('release-'+previous.epoch));
      if(processIdentity.namespaced)throw Error('A previous session takeover needs checking before this writer can start.');
      let live=false;
      if(claim.epoch===previous.epoch && Number.isInteger(claim.pid)){
        try{live=processStart(claim.pid)===claim.start;}catch{}
      }
      const surfaceMatches=surface===claim.target || (surface==='headless' && claim.target==='desktop');
      if(live && Date.now()-Math.max(lstatSync(request).mtimeMs,previous.heartbeat_ms)<60000 && (!surfaceMatches || process.ppid!==claim.pid)){
        if(fd!==undefined)closeSync(fd);throw Error('Another client has reserved this session for takeover.');
      }
    }
  }
  const epoch = randomUUID();
  const activeAttempt=inherited!==undefined||windowsAddon?expectedAttempt:undefined;
  const owner = {busy:false, permission:process.env.TILLER_TOOL_ACCESS||'review', edit_mode:process.env.TILLER_NATIVE_EDIT_MODE||'direct', version:1, id, epoch, pid:processIdentity.pid, surface, attempt:activeAttempt,
    boot:process.platform==='linux'?readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim():undefined,
    process_start:processIdentity.start};
  const heartbeat=()=>save(ownerPath,JSON.stringify({...owner,heartbeat_ms:Date.now()}),true);
  heartbeat();
  const pulse=setInterval(heartbeat,5000);
  pulse.unref();
  const suffix='_'+id+'.jsonl';
  for (const name of readdirSync(dir)) if(name.endsWith(suffix)) {
    if(windowsAddon)windowsAddon.recoverHistory(windowsLease,name); else recoverTail(join(dir,name));
  }

  const validate = path => {
    const sameDir=windowsAddon ? sameWindowsDirectory(dirname(path),dir) : dirname(path)===dir;
    if (!sameDir || !basename(path).endsWith(suffix)) throw Error('Open another managed session through Tiller.');
  };
  const proto=Manager.prototype;
  const unqueuedUsage=new Set();
  const writerLease={epoch,dir,pid:processIdentity.pid,attempt:activeAttempt,unqueuedUsage,onTeamUsage:null,isTeamSession:()=>pathExists(join(dir,'team-binding.json')),saveContext(value){save(join(dir,'context-usage.json'),JSON.stringify(value),true);},saveUsage(value){save(join(dir,'usage.json'),JSON.stringify(value),true);},setActivity(activity){Object.assign(owner,activity);heartbeat();},setBusy(busy){owner.busy=busy;heartbeat();}};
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
    save(this.sessionFile,this.fileEntries.map(entry=>JSON.stringify(entry)+'\n').join(''),true);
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
      if(windowsAddon)windowsAddon.appendHistory(windowsLease,basename(this.sessionFile),JSON.stringify(entry)+'\n');
      else {
        const out=openSync(this.sessionFile,constants.O_APPEND|constants.O_WRONLY|constants.O_NOFOLLOW);
        try{writeFileSync(out,JSON.stringify(entry)+'\n');fsyncSync(out);}finally{closeSync(out);}
      }
    } else if(this._hasConversation() || (entry.type==="custom_message" || (entry.type==="custom" && ["tiller.start","tiller.loop-command"].includes(entry.customType)))){
      save(this.sessionFile,this.fileEntries.map(e=>JSON.stringify(e)+'\n').join(''),false);
      this.flushed=true;
    } else {persist.call(this,entry);}
    if(entry.type==='usage' && entry.kind==='cache_warm' && entry.usage && existsSync(join(dir,'team-binding.json'))){
      unqueuedUsage.add(entry.id);
      try {
        const queue=join(dir,'usage-pending');
        mkdirSync(queue,{recursive:true,mode:0o700});
        const marker=join(queue,Buffer.from(entry.id).toString('base64url')+'.pending');
        if(!pathExists(marker))save(marker,'',false);
        unqueuedUsage.delete(entry.id);
      } catch { /* The active owner retries the marker before another model request. */ }
      writerLease.onTeamUsage?.(entry.id);
    }
  };
  return writerLease;
}
