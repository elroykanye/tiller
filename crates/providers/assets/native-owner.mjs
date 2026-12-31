import { linkSync, unlinkSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync, renameSync, lstatSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {assignmentHeader,installMail,notificationHeader,reviewHeader,service,watchFolder} from './native-mail.mjs';
import {clean} from './redact-text.mjs';
import {authorizePath,authorizeGrepFile,currentRootGrant,isProjectDirectory} from './guard.ts';
import {registerManagedVince,registerProjectShell} from './native-shell.mjs';
import {installNativeLive} from './native-live.mjs';
const sdk=pathToFileURL(process.env.WORKBENCH_PI_SDK);
const piSdk=await import(sdk);
const {ensureTool}=await import(new URL('./utils/tools-manager.js',sdk));
const npmRoot=fileURLToPath(new URL('../../../npm/',sdk));
const {applyEditsToNormalizedContent,detectLineEnding,generateUnifiedPatch,normalizeToLF,restoreLineEndings}=await import(new URL('./core/tools/edit-diff.js',sdk));
const {splitBom}=await import(new URL('./utils/text.js',sdk));
const digest=content=>createHash('sha256').update(content).digest('hex');

function stamp(root,path){
  if(!authorizePath(root,path,'write','project'))throw Error('File is outside project permissions.');
  const full=resolve(root,path);
  try {
    const stat=lstatSync(full);
    if(!stat.isFile() || stat.size>8*1024*1024)throw Error('File is too large for edit review.');
    return createHash('sha256').update(readFileSync(full)).digest('hex');
  } catch(e){if(e.code==='ENOENT')return 'absent';throw e;}
}

function approvalAnswer(answer,payload){
  if (answer.session!==payload.session||answer.entry!==payload.entry||answer.epoch!==payload.epoch)
    return 'denied';
  if (!Number.isFinite(answer.at)||answer.at>=payload.expires_ms) return 'expired';
  return answer.approved===true ? 'approved' : 'denied';
}

function waitForAnswer(folder,payload,signal){
  return new Promise(resolve=>{
    const file=join(folder,payload.id+'.answer.json');
    const finish=value=>{watcher.close();clearTimeout(timer);signal?.removeEventListener('abort',abort);resolve(value);};
    const inspect=()=>{
      try{finish(approvalAnswer(JSON.parse(readFileSync(file,'utf8')),payload));}
      catch(e){if(e.code!=='ENOENT')finish('denied');}
    };
    const abort=()=>finish('interrupted');
    const watcher=watchFolder(folder,name=>{if(!name||name===payload.id+'.answer.json')inspect();});
    const timer=setTimeout(()=>finish('expired'),Math.max(0,payload.expires_ms-Date.now()));
    signal?.addEventListener('abort',abort,{once:true});
    if(signal?.aborted)abort();else inspect();
  });
}

// Read only native assistant usage. An inherited prefix belongs to the source session.
export function sessionUsage(entries, inheritedThrough) {
  const start=inheritedThrough ? entries.findIndex(e=>e.id===inheritedThrough)+1 : 0;
  if(inheritedThrough && !start)return null;
  let input=0,output=0,cached=0,cacheWrite=0,replies=0;
  for(let i=start;i<entries.length;i++){
    const message=entries[i].message;
    if(message?.role!=='assistant'||!message.usage)continue;
    const usage=message.usage;
    input+=usage.input||0;output+=usage.output||0;
    cached+=usage.cacheRead||0;cacheWrite+=usage.cacheWrite||0;replies++;
  }
  return {input,output,cached,cacheWrite,replies,total:input+output+cached+cacheWrite};
}

export default function nativeOwner(pi) {
  const lease = globalThis[Symbol.for('tiller.native.owner')];
  if (!lease) return;
  // A malformed policy denies all tools. Check on every dispatch so terminal
  // and desktop owners enforce the same private, session-bound profile.
  const policy=join(lease.dir,'allowed-tools.json');
  const readProfile=()=>{
    try{return JSON.parse(readFileSync(policy,'utf8'))??[];}
    catch(error){if(error.code==='ENOENT')return undefined;throw error;}
  };
  const profileAllows=(names,tool)=>Array.isArray(names)&&(names.includes(tool)
    || (typeof tool==='string' && tool.startsWith('mcp__') && process.env.TILLER_ALLOW_MCP==='1' && names.includes('team_status') && existsSync(join(lease.dir,'team-binding.json')))
    || (['script_list','script_run'].includes(tool)&&names.includes('team_status')&&existsSync(join(lease.dir,'team-binding.json'))));
  // Pi replays tool declarations from the transcript, including older turns.
  // Filter every request with the same profile used for dispatch.
  pi.on('context_with_system',({messages})=>{
    let names;
    try{names=readProfile();}catch{names=[];}
    if(names===undefined)return;
    return {messages:messages.map(message=>{
      if(message.role!=='system'||(!message.toolsAdded&&!message.toolsRemoved))return message;
      return {...message,
        ...(message.toolsAdded&&{toolsAdded:message.toolsAdded.filter(tool=>profileAllows(names,tool.name))}),
        ...(message.toolsRemoved&&{toolsRemoved:message.toolsRemoved.filter(tool=>profileAllows(names,tool.name))}),
      };
    })};
  });
  pi.on('tool_call',event=>{
    try{
      const names=readProfile();
      if(names===undefined||profileAllows(names,event.toolName))return;
      return {block:true,reason:'This tool is outside the session profile.'};
    }catch{
      return {block:true,reason:'The session tool profile could not be read.'};
    }
  });
  installMail(pi,lease);
  installNativeLive(pi,lease);
  const root=realpathSync(process.cwd());
  const bindingFile=join(lease.dir,'team-binding.json');
  const teamBinding=existsSync(bindingFile)?JSON.parse(readFileSync(bindingFile,'utf8')):undefined;
  const dockerImage=teamBinding?.docker_image;
  if(teamBinding?.environment==='docker'&&!/^sha256:[a-f0-9]{64}$/.test(dockerImage??''))throw Error('Missing Docker lane image.');
  if(!dockerImage && ['project','review'].includes(process.env.TILLER_TOOL_ACCESS)
    && registerManagedVince(pi,piSdk,root,process.env.TILLER_PRIVATE_STATE,{commandCache:join(lease.dir,'command-cache')})){
    for(const name of ['vince_project_context','vince_task_status','vince_validate_task'])lease.tools.add(name);
  }else if(dockerImage && process.env.TILLER_VINCE_HELPER && ['project','review'].includes(process.env.TILLER_TOOL_ACCESS)){
    for(const name of ['vince_project_context','vince_task_status','vince_validate_task']){
      lease.tools.add(name);
      pi.registerTool({name,label:name,description:'Vince is not available inside this Docker lane.',parameters:{type:'object',properties:{},additionalProperties:true},
        async execute(){throw Error('Vince is not available inside this Docker lane.');}});
    }
  }
  const commandRoots=new Map();
  if(process.env.TILLER_TOOL_ACCESS==='project'
    && registerProjectShell(pi,piSdk,root,process.env.TILLER_PRIVATE_STATE,call=>{
      const roots=commandRoots.get(call);
      commandRoots.delete(call);
      return roots;
    },{dockerImage,commandCache:join(lease.dir,'command-cache'),npmDownloads:join(lease.dir,'npm-downloads'),
      npmRoot:existsSync(join(npmRoot,'bin/npm-cli.js'))?npmRoot:undefined,isProjectDirectory,authorizeGrepFile,ensureRg:()=>ensureTool('rg')})){
    lease.tools.add('bash');
    lease.tools.add('git_stage');
    lease.tools.add('git_commit');
    lease.tools.add('git_inspect');
    lease.isolatedProjectGrep=process.platform==='linux'&&!dockerImage;
  }
  const approvals=join(lease.dir,'approvals');
  mkdirSync(approvals,{recursive:true,mode:0o700});
  async function askApproval(payload,ctx){
    // Give people time to inspect a script request; it remains bound to this exact call.
    payload.expires_ms=payload.requested_ms+600000;
    const bytes=JSON.stringify(payload);
    if(Buffer.byteLength(bytes)>512*1024)throw Error('This request is too large to review.');
    const pending=join(approvals,payload.id+'.pending.json');
    writeFileSync(pending+'.tmp',bytes,{mode:0o600,flag:'wx'});
    renameSync(pending+'.tmp',pending);
    try{
      if(process.env.TILLER_NATIVE_SURFACE!=='terminal')return await waitForAnswer(approvals,payload,ctx.signal);
      const controller=new AbortController();
      const interrupted=()=>controller.abort();
      ctx.signal?.addEventListener('abort',interrupted,{once:true});
      const answer=join(approvals,payload.id+'.answer.json');
      try{
        const ui=ctx.ui.confirm('Review '+payload.tool+' · '+payload.path,payload.patch,{signal:controller.signal}).then(choice=>{
          if(controller.signal.aborted)return 'interrupted';
          if(Date.now()>=payload.expires_ms)return 'expired';
          const temporary=join(approvals,randomUUID()+'.tmp');
          writeFileSync(temporary,JSON.stringify({approved:choice,session:payload.session,entry:payload.entry,epoch:lease.epoch,at:Date.now()}),{flag:'wx',mode:0o600,flush:true});
          try{linkSync(temporary,answer);}catch(e){if(e.code!=='EEXIST')throw e;}finally{unlinkSync(temporary);}
          return approvalAnswer(JSON.parse(readFileSync(answer,'utf8')),payload);
        });
        return await Promise.race([ui,waitForAnswer(approvals,payload,controller.signal)]);
      }finally{controller.abort();ctx.signal?.removeEventListener('abort',interrupted);}
    }finally{renameSync(pending,join(approvals,payload.id+'.closed.json'));}
  }
  let timer;
  const expected=new Map();
  const activeTools=new Map();
  function release(ctx){
    clearInterval(timer);
    ctx.shutdown();
    if(process.argv.includes('rpc'))process.kill(process.pid,'SIGTERM');
  }
  pi.on('session_start',(_,ctx)=>{
    clearInterval(timer);
    timer=setInterval(()=>{
      if (existsSync(join(lease.dir,'stop-'+lease.epoch))) {
        if(!ctx.isIdle())ctx.abort();else release(ctx);
        return;
      }
      if (ctx.isIdle() && (existsSync(join(lease.dir, 'release-'+lease.epoch)) || existsSync(join(lease.dir, 'model-reload-'+lease.epoch)))) release(ctx);
    },500);
    timer.unref();
  });
  pi.on('session_shutdown',()=>clearInterval(timer));
  function activity(ctx){
    const usage=ctx.getContextUsage();
    const tools=[...activeTools.values()];
    lease.setActivity({tool:tools.at(-1)?.name??null,active_tools:tools.slice(0,64),active_tool_count:tools.length,
      model:ctx.model?.id,context:usage?{tokens:usage.tokens,window:usage.contextWindow,percent:usage.percent}:null,updated_ms:Date.now()});
  }
  function saveContext(ctx){
    const context=ctx.getContextUsage();
    lease.saveContext({tokens:context?.tokens??null,window:context?.contextWindow??ctx.model?.contextWindow??null,percent:context?.percent??null,model:ctx.model?.id??null,at:Date.now()});
  }
  // Pi deliberately reports an unknown token count immediately after compaction:
  // the last model usage was measured before the conversation was shortened.
  pi.on('session_compact',(_,ctx)=>{activity(ctx);saveContext(ctx);});
  pi.on('before_agent_start',event=>{
    let task=event.prompt || '';
    const prefix=[assignmentHeader,notificationHeader,reviewHeader].find(header=>task.startsWith(header));
    if(prefix){
      try{task=JSON.parse(task.slice(prefix.length)).message || '';}catch{task='Session notification';}
    }
    // This short-lived status belongs to the current lease, like the active tool.
    lease.setActivity({task:clean(String(task)).replace(/\s+/g,' ').trim().slice(0,160)});
  });
  pi.on('tool_execution_start',(e,ctx)=>{
    activeTools.set(e.toolCallId,{id:e.toolCallId,name:e.toolName});
    activity(ctx);
  });
  pi.on('tool_execution_end',(e,ctx)=>{activeTools.delete(e.toolCallId);activity(ctx);});
  pi.on('turn_end',(_,ctx)=>{activeTools.clear();activity(ctx);});
  pi.on('message_end',e=>{if(e.message?.role==='assistant')lease.setActivity({last_error:e.message.stopReason==='error'});});
  pi.on('agent_start',(_,ctx)=>{activeTools.clear();activity(ctx);lease.setBusy(true);});
  pi.on('agent_settled',(_,ctx)=>{
    const metadata=JSON.parse(readFileSync(join(lease.dir,'session.json'),'utf8'));
    const usage=sessionUsage(ctx.sessionManager.getEntries(),metadata.origin?.entry);
    saveContext(ctx);
    if(usage)lease.saveUsage({...usage,model:ctx.model?.id,at:Date.now()});
    activeTools.clear();
    lease.setActivity({task:null,tool:null,active_tools:[],active_tool_count:0});lease.setBusy(false);});
  pi.on('session_before_switch',()=>({cancel:true}));
  pi.on('session_before_fork',()=>({cancel:true}));
  pi.on('tool_call',async(event,ctx)=>{
    try {
    let reviewRequired=false, commandReview=false, autoEdits=false, approvalContext;
    const edit=event.toolName==='write'||event.toolName==='edit';
    const full=edit?resolve(root,event.input.path):undefined;
    let grant;
    if (!['script_list','read','ls','grep','review_record','public_page','list_agents','read_memory','external_inbox','notebook_list','inspect_project','vince_project_context','vince_task_status','vince_validate_task','background_list','background_output','cron_list','pace_loop','continue_lane','artifact_list','artifact_open','verdict_show','version_reservations','watch_list','cluster_inventory','project_roots'].includes(event.toolName)) {
      try{
        const authorization=await service(lease,ctx.sessionManager.getSessionId(),ctx.sessionManager.getLeafId(),'check_effect',{tool:event.toolName,path:full,image:dockerImage,command:event.toolName==='bash'?event.input.command:undefined,tool_input:['prepare_npm_dependencies','script_run'].includes(event.toolName)?event.input:undefined},'gate:'+event.toolCallId);
        reviewRequired=authorization.review_required===true;
        commandReview=authorization.command_review_required===true;
        autoEdits=authorization.auto_edits===true;
        approvalContext=authorization.approval_context;
        grant=authorization.root;
        if(['bash','git_stage','git_commit','git_inspect'].includes(event.toolName))
          commandRoots.set(event.toolCallId,{roots:authorization.command_roots??[],gitSource:authorization.git_source});
      }catch(error){
        pi.appendEntry(error.tillerTransport ? 'tiller.authorization-unavailable' : 'tiller.permission-denied',
          {tool:event.toolName,call:event.toolCallId});
        return {block:true,reason:'Could not authorize '+event.toolName+': '+error.message+(error.tillerTransport?' Retry when the Tiller service is available.':'')};
      }
    }
    if(commandReview){
      const entry=ctx.sessionManager.getLeafId();
      if(!entry)return {block:true,reason:'A native history entry is required for approval.'};
      const id=randomUUID();
      const detail=event.toolName==='bash' ? event.input.command : JSON.stringify(event.input);
      const contextDetail=event.toolName==='script_run' && approvalContext ? '\nExecutable: '+approvalContext.pin.executable+'\nSHA-256: '+approvalContext.pin.sha256+'\nKeys: '+JSON.stringify(approvalContext.pin.keys) : approvalContext ? '\nLockfile SHA-256: '+approvalContext.sha256+'\nArchives: '+approvalContext.archives+'\nPackages: '+JSON.stringify(approvalContext.packages)+(approvalContext.morePackages?' (more in package-lock.json)':'') : '';
      const commandScope=event.toolName==='bash'
        ? (dockerImage?'\nChanges inside the container will not be saved to the project.':'\nThe project is read-only for this command. Use file edits to make persistent changes.')
        : '';
      const payload={version:1,id,session:ctx.sessionManager.getSessionId(),entry,epoch:lease.epoch,
        tool:event.toolName,call:event.toolCallId,path:'.',input:event.input,approval_context:approvalContext,patch:'Approve '+event.toolName+':\n'+detail+contextDetail+commandScope,requested_ms:Date.now()};
      const decision=await askApproval(payload,ctx);
      if(decision!=='approved'){
        pi.appendEntry('tiller.permission-denied',{tool:event.toolName,call:event.toolCallId,decision:id,reason:decision});
        if(event.toolName==='script_run'){
          const reason=decision==='expired'?'The script approval expired. Ask to run it again to receive a new request.':decision==='interrupted'?'The script request was interrupted. Ask to run it again when ready.':'You denied this script request. It was not run.';
          return {block:true,reason};
        }
        const reason=decision==='expired'?'The command approval expired. Ask to run it again for a new request.':decision==='interrupted'?'The command request was interrupted. Ask to run it again when ready.':'You denied this command. It was not run.';
        return {block:true,reason};
      }
    }
    if(!edit)return;
    const id=randomUUID();
    const path=event.input.path;
    if(grant&&!currentRootGrant(grant))return {block:true,reason:'The granted directory changed.'};
    const writeRoot=grant?.path??root;
    const before=stamp(writeRoot,full);
    const privateState=process.env.TILLER_PRIVATE_STATE;
    if(privateState&&(full===privateState||full.startsWith(privateState+sep)))return {block:true,reason:'Tiller profile is private.'};
    const original=before==='absent'?'':readFileSync(full,'utf8');
    let content=event.input.content;
    if(event.toolName==='edit'){
      const {bom,text}=splitBom(original);
      const edits=event.input.edits??[event.input];
      const result=applyEditsToNormalizedContent(normalizeToLF(text),edits,path);
      content=bom+restoreLineEndings(result.newContent,detectLineEnding(text));
    }
    if(typeof content!=='string')return {block:true,reason:'Invalid file content.'};
    const teamEdit=existsSync(join(lease.dir,'team-binding.json'));
    const diff=teamEdit?generateUnifiedPatch(path,original,content):undefined;
    const lines=diff?.split('\n');
    const body=lines?.slice(lines.findIndex(line=>line.startsWith('@@'))+1);
    const counts=body&&original!==content?{added:body.filter(line=>line.startsWith('+')).length,removed:body.filter(line=>line.startsWith('-')).length}:undefined;
    const effect={path:full,root:writeRoot,grant,hash:digest(content),display:path,counts,patch:diff && Buffer.byteLength(diff)<=65536 ? diff:undefined};
    if(!reviewRequired&&((autoEdits&&process.env.TILLER_NATIVE_SURFACE!=='terminal')||process.env.TILLER_NATIVE_EDIT_MODE!=='review')){expected.set(event.toolCallId,effect);return;}
    const entry=ctx.sessionManager.getLeafId();
    if(!entry)return {block:true,reason:'A native history entry is required to request an edit.'};
    const payload={version:1,id,session:ctx.sessionManager.getSessionId(),entry,epoch:lease.epoch,
      tool:event.toolName,call:event.toolCallId,path:grant?full:relative(root,full),before,input:event.input,patch:diff??generateUnifiedPatch(path,original,content),requested_ms:Date.now()};
    {
      const decision=await askApproval(payload,ctx);
      if(decision!=='approved'){
        pi.appendEntry('tiller.permission-denied',{tool:event.toolName,call:event.toolCallId,decision:id,reason:decision,path:payload.path});
        const reason=decision==='expired'?'Edit approval expired.':decision==='interrupted'?'Edit approval was interrupted.':'Edit was denied.';
        return {block:true,reason:reason+' The file was left unchanged.'};
      }
      if(grant){
        const current=await service(lease,ctx.sessionManager.getSessionId(),ctx.sessionManager.getLeafId(),'check_effect',{tool:event.toolName,path:full},'verify-root:'+event.toolCallId);
        if(current.root?.id!==grant.id||!currentRootGrant(grant))return {block:true,reason:'The folder grant changed during review.'};
      }
      if(before!==stamp(writeRoot,full)){
        pi.appendEntry('tiller.permission-denied',{tool:event.toolName,call:event.toolCallId,decision:id,reason:'changed',path:payload.path});
        return {block:true,reason:'The file changed during review. Request approval again.'};
      }
      expected.set(event.toolCallId,effect);
    }
    } catch (error) {
      return {block:true,reason:'Edit review could not verify this operation: '+error.message};
    }
  });
  pi.on('tool_result',event=>{
    commandRoots.delete(event.toolCallId);
    const effect=expected.get(event.toolCallId);
    expected.delete(event.toolCallId);
    if(!effect||event.isError)return;
    try {
      if(effect.grant&&!currentRootGrant(effect.grant))throw Error('The granted directory changed.');
      const hash=stamp(effect.root,effect.path);
      if(hash!==effect.hash)throw Error('The bytes in the open project differ from the requested change.');
      return {details:{...event.details,verified:{cwd:effect.root,path:relative(effect.root,effect.path),sha256:hash,changes:effect.counts,patch:effect.patch}},
        content:[...event.content,{type:'text',text:'Tiller verified '+effect.display+' in '+effect.root+' by reading the file back.'}]};
    }catch(error){
      return {isError:true,content:[{type:'text',text:'File verification failed for '+effect.path+': '+error.message}]};
    }
  });
  // Attach one reminder at a real tool boundary. Waiting and idle sessions
  // never make extra provider calls solely to produce a progress update.
  let lastUpdate=0;
  pi.on('agent_start',()=>{lastUpdate=Date.now();});
  pi.on('message_end',({message})=>{
    if(message.role==='assistant'&&Array.isArray(message.content)&&
        message.content.some(part=>part.type==='text'&&part.text.trim()))lastUpdate=Date.now();
  });
  pi.on('agent_settled',()=>{lastUpdate=0;});
  pi.on('tool_result',result=>{
    if(!lastUpdate||Date.now()-lastUpdate<120000)return;
    lastUpdate=Date.now();
    return {content:[...result.content,{type:'text',text:'Tiller progress reminder: give the user a brief update on what you found and continue the task.'}]};
  });
  lease.gateReady = true;
}
