import {realpathSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {AsyncLocalStorage} from 'node:async_hooks';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {clean} from './redact-text.mjs';
import {createLinuxCommand} from './native-shell-linux.mjs';

const execFileAsync=promisify(execFile);
const quote=text=>"'"+text.replaceAll("'","'\"'\"'")+"'";

// Run the pinned Gate against the same read-only project view as project commands.
// It gets no host network, credentials, or arbitrary host paths.
export function registerManagedVince(pi,sdk,root,privateRoot,{commandCache}={}){
  const helper=process.env.TILLER_VINCE_HELPER;
  if(process.platform!=='linux'||!helper||!privateRoot||!commandCache)return false;
  const runCommand=createLinuxCommand(sdk),scope=new AsyncLocalStorage();
  const shell=sdk.createBashToolDefinition(root,{exposeSessionEnvironment:false,operations:{
    exec(command,cwd,options){
      if(realpathSync(cwd)!==root)throw Error('The project folder changed.');
      return runCommand({command,root,privateRoot,commandCache,call:scope.getStore(),options});
    },
  }});
  const register=(name,description,requiresTask)=>pi.registerTool({name,label:name,description,
    parameters:{type:'object',additionalProperties:false,properties:requiresTask?{task:{type:'string',description:'Relative task directory'},location:{type:'string',enum:['project','managed_store'],description:'Defaults to the project'}}:{},required:requiresTask?['task']:[]},
    async execute(call,input,...args){
      let task;
      if(requiresTask){
        if(typeof input.task!=='string'||!input.task||input.task.length>4096||input.task.startsWith('/')||input.task.includes('\\')||input.task.includes('\0')||input.task.split('/').some(part=>!part||part==='.'||part==='..'))
          throw Error('Choose a project-relative task directory.');
        if(input.location!==undefined&&!['project','managed_store'].includes(input.location))throw Error('Choose the project or managed store.');
        task=(input.location==='managed_store'?'/vince-store/':'/work/')+input.task;
      }
      let runtime,store;
      try{
        const {stdout}=await execFileAsync(helper,['--internal-vince-path'],{env:{WORKBENCH_RUNTIME:privateRoot,HOME:privateRoot,PATH:'/usr/bin:/bin'},timeout:60000,maxBuffer:8192});
        runtime=realpathSync(stdout.trim());
        const releases=realpathSync(join(privateRoot,'managed-vince','releases'));
        const path=relative(releases,runtime);
        if(!path||path.includes('/')||path==='..'||path.startsWith('../'))throw Error('Invalid managed runtime.');
        store=realpathSync(join(privateRoot,'managed-vince','store'));
        if(store!==join(realpathSync(privateRoot),'managed-vince','store'))throw Error('Invalid managed store.');
      }catch{throw Error('Vince is unavailable because its private runtime could not be verified.');}
      const request={jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:requiresTask?{task}:{repo:'/work'}}};
      const python='/run/tiller-vince/python/bin/python3.12',scripts='/run/tiller-vince/gate/scripts';
      const code="import runpy,sys; sys.path.insert(0,sys.argv[1]); runpy.run_path(sys.argv[2],run_name='__main__')";
      const command=`printf '%s\\n' ${quote(JSON.stringify(request))} | ${quote(python)} -I -S -B -c ${quote(code)} ${quote(scripts)} ${quote(scripts+'/mcp_server.py')}`;
      const context={vince:{runtime,store},...(requiresTask?{}:{git:{name:'git_inspect',paths:[],root:null,view:'status'}})};
      const result=await scope.run(context,()=>shell.execute(call,{command},...args));
      if(result.structuredContent?.exit_code!==0)throw Error('Vince could not inspect this project in its protected view.');
      let response;
      try{response=JSON.parse(result.content?.find(item=>item.type==='text')?.text??'');}catch{throw Error('Vince returned an incomplete result.');}
      if(response.error||response.result?.isError)throw Error('Vince could not read that project or task in the allowed view.');
      const data=response.result?.structuredContent;
      if(!data||typeof data!=='object')throw Error('Vince did not return a usable result.');
      return {content:[{type:'text',text:JSON.stringify({status:'unverified',result:data})}],details:{}};
    },
  });
  register('vince_project_context','Inspect the current project’s Vince context. The result is evidence, not a review approval.',false);
  register('vince_task_status','Inspect the structure and recorded status of a task ledger in this project. No verification is performed.',true);
  register('vince_validate_task','Check a task ledger’s structure in this project. No tests or review are performed.',true);
  return true;
}

export function registerProjectShell(pi,sdk,root,privateRoot,takeCommandRoots,{commandCache,npmRoot,npmDownloads,dockerImage,isProjectDirectory,authorizeGrepFile,ensureRg}={}){
  if(!privateRoot)return false;
  const runCommand=process.platform==='linux'?createLinuxCommand(sdk):null;
  const scope=new AsyncLocalStorage();
  const tool=sdk.createBashToolDefinition(root,{
    exposeSessionEnvironment:false,
    operations:{
      exec(command,cwd,options){
        if(realpathSync(cwd)!==root)throw Error('The command is outside the open project folder.');
        if(process.platform!=='linux')throw Error('Project command isolation is not available on this platform yet. The command was not run.');
        return runCommand({command,root,privateRoot,commandCache,npmRoot,npmDownloads,dockerImage,call:scope.getStore(),options});
      },
    },
  });
  if(runCommand && !dockerImage && isProjectDirectory && authorizeGrepFile && ensureRg){
    const grep=sdk.createGrepToolDefinition(root);
    const quote=text=>"'"+text.replaceAll("'","'\"'\"'")+"'";
    pi.registerTool({...grep,
      description:grep.description+' Folder searches use the isolated project view and exclude protected paths.',
      async execute(call,input,...args){
        const target=resolve(root,input.path||'.');
        if(!isProjectDirectory(root,target)){
          if(!authorizeGrepFile(root,input.path||'.','project'))throw Error('The requested search path is outside project permissions.');
          return grep.execute(call,input,...args);
        }
        if(typeof input.pattern!=='string'||input.pattern.length>16384||input.pattern.includes('\0')
          ||(input.glob!==undefined&&(typeof input.glob!=='string'||input.glob.length>4096||input.glob.includes('\0'))))
          throw Error('Invalid search pattern or file filter.');
        const bounded=(value,fallback,max)=>value===undefined?fallback:
          Number.isInteger(value)&&value>=0&&value<=max?value:NaN;
        const limit=bounded(input.limit,100,1000), context=bounded(input.context,0,20);
        if(!Number.isFinite(limit)||limit<1||!Number.isFinite(context))throw Error('Invalid search limit or context.');
        const rgPath=await ensureRg();
        if(!rgPath)throw Error('Search is unavailable because ripgrep could not be found.');
        const argv=['/run/rg','--no-config','--line-number','--color=never','--hidden',...(input.ignoreCase?['--ignore-case']:[]),
          ...(input.literal?['--fixed-strings']:[]),...(input.glob?['--glob',input.glob]:[]),
          ...(context?['-C',String(context)]:[]),'--',input.pattern,relative(root,target)||'.'];
        const command=argv.map(quote).join(' ')+' | /usr/bin/head -n '+limit+'; s=${PIPESTATUS[0]}; if [ "$s" -gt 1 ] && [ "$s" -ne 141 ]; then exit "$s"; fi';
        const result=await scope.run({rgPath},()=>tool.execute(call,{command},...args));
        return {...result,content:result.content.map(item=>item.type==='text'?{...item,text:clean(item.text)}:item)};
      },
    });
  }
  if(runCommand && commandCache && !dockerImage){
    function registerGit(name,label,description,fields={},required=[]){
      const inspect=name==='git_inspect';
      pi.registerTool({
        name,label,executionMode:inspect?'parallel':'sequential',description,
        parameters:{type:'object',additionalProperties:false,required:inspect?required:['paths',...required],properties:{
          paths:{type:'array',minItems:1,maxItems:128,items:{type:'string',maxLength:4096}},
          root_id:{type:'string',pattern:'^[a-f0-9]{32}$'},...fields,
        }},
        async execute(call,{paths=[],root_id,message,author_name,author_email,view},...args){
          if(!Array.isArray(paths)||(!inspect&&!paths.length)||paths.length>128
            ||paths.some(path=>typeof path!=='string'||!path||path.length>4096||path.includes('\0')))
            throw Error('List between 1 and 128 project-relative file paths.');
          const access=takeCommandRoots?.(call);
          const roots=Array.isArray(access)?access:access?.roots;
          if(root_id&&!roots?.some(grant=>grant.id===root_id&&grant.command&&(inspect||grant.edit)))
            throw Error(inspect?'The Git folder needs an active command grant.':'The Git folder needs active edit and command grants.');
          const git={name,paths,root:root_id??null,message,author_name,author_email,view};
          const result=await scope.run({roots,git,gitSource:access?.gitSource},()=>tool.execute(call,{command:label},...args));
          return {...result,content:result.content.map(item=>item.type==='text'?{...item,text:clean(item.text)}:item)};
        },
      });
    }
    registerGit('git_inspect','Git inspect',
      'Inspect local Git status, working or staged differences, or recent commit subjects in the authorized project. Use paths to limit the inspection to individual files.',{
        view:{type:'string',enum:['status','diff','staged_diff','log']},
      },['view']);
    registerGit('git_stage','Git stage',
      'Stage only the listed project-relative files and deletions. Use root_id for an additional folder with edit and command grants. Requires a human-authorized direct edit task.');
    registerGit('git_commit','Git commit',
      'Create a local commit from exactly the listed staged paths on the current branch. Supply the author name and email authorized by the user. Requires a human-authorized direct edit task.',{
        message:{type:'string',minLength:1,maxLength:4096},
        author_name:{type:'string',minLength:1,maxLength:256},
        author_email:{type:'string',minLength:3,maxLength:256},
      },['message','author_name','author_email']);
  }
  pi.registerTool({...tool,
    async execute(call,...args){
      const access=takeCommandRoots?.(call);
      const result=await scope.run({roots:Array.isArray(access)?access:access?.roots},()=>tool.execute(call,...args));
      if(!dockerImage && typeof result.structuredContent?.exit_code==='number' && result.structuredContent.exit_code !== 0 &&
        result.content?.some(item=>item.type==='text' && /read-only file system/i.test(item.text))){
        return {...result,content:result.content.map((item,index)=>index===0 && item.type==='text'
          ? {...item,text:item.text+'\n\nThe project view for this command is read-only. If it tried to change project files, use the file edit tools to save those changes.'}
          : item)};
      }
      return result;
    },
    description:!runCommand?'Project commands are unavailable on this platform because Tiller does not yet have the required command isolation. Do not attempt to run commands; explain the limitation to the user.':dockerImage?'Run a command in the configured local Docker image. Changes inside the container expire with the command. Use file tools for persistent edits.':'Run a local command with a read-only project view, writable build caches and /tmp, and no network. Use project_roots for additional command mount paths, file tools for edits, and git_inspect for Git status, diffs and history. Returns output and exit status.',
    promptSnippet:runCommand?'Run tests and inspect the project in an isolated shell':'Project commands are unavailable on this platform',
    promptGuidelines:[],
  });
  return true;
}
