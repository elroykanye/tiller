import {fileURLToPath} from 'node:url';
import {realpathSync} from 'node:fs';
import {AsyncLocalStorage} from 'node:async_hooks';
import {clean} from './redact-text.mjs';

const mounts=fileURLToPath(new URL('./project_mounts.py',import.meta.url));
const quote=text=>"'"+text.replaceAll("'","'\"'\"'")+"'";

export function registerProjectShell(pi,sdk,root,privateRoot,takeCommandRoots,{commandCache,npmRoot,npmDownloads,dockerImage}={}){
  if(!privateRoot)return false;
  const local=sdk.createLocalBashOperations({shellPath:'/usr/bin/bash'});
  const node=realpathSync(process.execPath);
  const scope=new AsyncLocalStorage();
  const tool=sdk.createBashToolDefinition(root,{
    exposeSessionEnvironment:false,
    operations:{
      exec(command,cwd,options){
        if(realpathSync(cwd)!==root)throw Error('The command is outside the open project folder.');
        if(process.platform!=='linux')throw Error('Project command isolation is not available on this platform yet. The command was not run.');
        if(dockerImage){
          const runner=fileURLToPath(new URL('./docker_lane.py',import.meta.url));
          const argv=['/usr/bin/python3','-I','-S',runner,root,dockerImage,command];
          return local.exec('exec '+argv.map(quote).join(' '),root,{...options,env:{PATH:'/usr/bin:/bin',TILLER_PRIVATE_ROOT:privateRoot}});
        }
        const call=scope.getStore();
        const args=['/usr/bin/python3','-I','-S',mounts,root,
          '--die-with-parent','--new-session','--unshare-all',
          '--ro-bind','/usr','/usr','--symlink','usr/lib','/lib',
          '--symlink','usr/lib64','/lib64','--symlink','usr/bin','/bin',
          '--proc','/proc','--dev','/dev','--tmpfs','/tmp','--dir','/run',
          '--setenv','HOME','/tmp','--setenv','PATH','/run:/usr/bin:/bin',
          '--setenv','GIT_OPTIONAL_LOCKS','0','--setenv','GIT_CONFIG_NOSYSTEM','1',
          '--setenv','CARGO_TARGET_DIR',commandCache?'/tiller-build/cargo':'/tmp/target',
          '--ro-bind',node,'/run/node'];
        if(npmRoot){
          args.push('--ro-bind',npmRoot,'/run/node-tools/npm',
            '--symlink','/run/node-tools/npm/bin/npm-cli.js','/run/npm',
            '--symlink','/run/node-tools/npm/bin/npx-cli.js','/run/npx',
            '--setenv','NPM_CONFIG_CACHE',commandCache?'/tiller-build/npm':'/tmp/npm',
            '--setenv','NPM_CONFIG_USERCONFIG','/tmp/user.npmrc',
            '--setenv','NPM_CONFIG_GLOBALCONFIG','/tmp/global.npmrc');
        }
        const env={PATH:'/usr/bin:/bin',TILLER_PRIVATE_ROOT:privateRoot,
          TILLER_COMMAND_ROOTS:JSON.stringify(call?.roots??[])};
        if(call?.git){
          env.TILLER_LOCAL_GIT=JSON.stringify(call.git);
          args.push('--tiller-project','/usr/bin/python3','-I','-S','/run/tiller-local-git.py');
        }else{
          args.push('--tiller-project','/usr/bin/bash','--noprofile','--norc','-c',command);
        }
        if(commandCache)env.TILLER_COMMAND_CACHE=commandCache;
        if(npmDownloads)env.TILLER_NPM_DOWNLOADS=npmDownloads;
        return local.exec('exec '+args.map(quote).join(' '),root,{
          ...options,env,
        });
      },
    },
  });
  if(commandCache && !dockerImage){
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
          const roots=takeCommandRoots?.(call);
          if(root_id&&!roots?.some(grant=>grant.id===root_id&&grant.command&&(inspect||grant.edit)))
            throw Error(inspect?'The Git folder needs an active command grant.':'The Git folder needs active edit and command grants.');
          const git={name,paths,root:root_id??null,message,author_name,author_email,view};
          const result=await scope.run({roots,git},()=>tool.execute(call,{command:label},...args));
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
    execute(call,...args){
      return scope.run({roots:takeCommandRoots?.(call)},()=>tool.execute(call,...args));
    },
    description:dockerImage?'Run a command in the configured local Docker image. Changes inside the container expire with the command. Use file tools for persistent edits.':'Run a local command with a read-only project view, writable build caches and /tmp, and no network. Use project_roots for additional command mount paths, file tools for edits, and git_inspect for Git status, diffs and history. Returns output and exit status.',
    promptSnippet:'Run tests and inspect the project in an isolated shell',
    promptGuidelines:[],
  });
  return true;
}
