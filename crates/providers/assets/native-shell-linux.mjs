import {fileURLToPath} from 'node:url';
import {accessSync,constants,realpathSync} from 'node:fs';
import {delimiter,isAbsolute,join} from 'node:path';

const mounts=fileURLToPath(new URL('./project_mounts.py',import.meta.url));
const quote=text=>"'"+text.replaceAll("'","'\"'\"'")+"'";

function executablePath(name){
  if(isAbsolute(name))return realpathSync(name);
  if(name.includes('/'))throw Error('Invalid search executable path.');
  for(const directory of (process.env.PATH||'').split(delimiter)){
    if(!directory || !isAbsolute(directory))continue;
    const candidate=join(directory,name);
    try{accessSync(candidate,constants.X_OK);return realpathSync(candidate);}catch{}
  }
  throw Error('The search executable could not be found.');
}

export function createLinuxCommand(sdk){
  const local=sdk.createLocalBashOperations({shellPath:'/usr/bin/bash'});
  const node=realpathSync(process.execPath);
  return function({command,root,privateRoot,commandCache,npmRoot,npmDownloads,dockerImage,call,options}){
    if(dockerImage){
      const runner=fileURLToPath(new URL('./docker_lane.py',import.meta.url));
      const argv=['/usr/bin/python3','-I','-S',runner,root,dockerImage,command];
      return local.exec('exec '+argv.map(quote).join(' '),root,{...options,env:{PATH:'/usr/bin:/bin',TILLER_PRIVATE_ROOT:privateRoot}});
    }
    const args=[call?.vince?.runtime?join(call.vince.runtime,'python/bin/python3.12'):'/usr/bin/python3','-I','-S',mounts,root,
      '--die-with-parent','--new-session','--unshare-all',
      '--ro-bind','/usr','/usr','--symlink','usr/lib','/lib',
      '--symlink','usr/lib64','/lib64','--symlink','usr/bin','/bin',
      '--proc','/proc','--dev','/dev','--tmpfs','/tmp','--dir','/run',
      '--setenv','HOME','/tmp','--setenv','PATH','/run:/usr/bin:/bin',
      '--setenv','GIT_OPTIONAL_LOCKS','0','--setenv','GIT_CONFIG_NOSYSTEM','1',
      '--setenv','CARGO_TARGET_DIR',commandCache?'/tiller-build/cargo':'/tmp/target',
      '--ro-bind',node,'/run/node'];
    if(call?.vince?.runtime){
      args.push('--ro-bind',call.vince.runtime,'/run/tiller-vince',
        '--ro-bind',call.vince.store,'/vince-store',
        '--setenv','VINCE_ALLOWED_ROOTS','/work:/vince-store');
    }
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
    if(call?.rgPath)args.push('--ro-bind',executablePath(call.rgPath),'/run/rg');
    if(call?.git){
      env.TILLER_LOCAL_GIT=JSON.stringify(call.git);
      if(call.gitSource && !call.git.root)env.TILLER_GIT_SOURCE=call.gitSource;
      if(call.vince)args.push('--tiller-project','/usr/bin/bash','--noprofile','--norc','-c',command);
      else args.push('--tiller-project','/usr/bin/python3','-I','-S','/run/tiller-local-git.py');
    }else{
      args.push('--tiller-project','/usr/bin/bash','--noprofile','--norc','-c',command);
    }
    if(commandCache)env.TILLER_COMMAND_CACHE=commandCache;
    if(npmDownloads)env.TILLER_NPM_DOWNLOADS=npmDownloads;
    return local.exec('exec '+args.map(quote).join(' '),root,{...options,env});
  };
}
