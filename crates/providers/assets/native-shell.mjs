import {realpathSync} from 'node:fs';
import {AsyncLocalStorage} from 'node:async_hooks';
import {clean} from './redact-text.mjs';
import {createLinuxCommand} from './native-shell-linux.mjs';

export function registerProjectShell(pi,sdk,root,privateRoot,takeCommandRoots,{commandCache,npmRoot,npmDownloads,dockerImage}={}){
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
