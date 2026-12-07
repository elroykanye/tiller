import {readFileSync} from 'node:fs';
import {join,relative,sep} from 'node:path';

// Pi discovers skills; Tiller's per-project selection filters only the discovered set.
export function installSkillToggles(Loader, AgentSession) {
  function disabled() {
    try {
      const dir=process.env.TILLER_NATIVE_SESSION_DIR;
      const file=process.env.TILLER_PI_SKILL_OVERRIDES;
      if(!dir||!file)return new Set();
      const project=readFileSync(join(dir,'project-id'),'utf8');
      if(project.length>256||/[\x00-\x1f\x7f]/.test(project))return new Set();
      const raw=readFileSync(file,'utf8');
      if(raw.length>1024*1024)throw Error('Skill settings are too large.');
      const data=JSON.parse(raw), entries=data[project];
      if(entries===undefined)return new Set();
      if(!Array.isArray(entries)||entries.length>256||entries.some(path=>typeof path!=='string'||path.length>4096))throw Error('Skill settings are invalid.');
      return new Set(entries);
    } catch (error) {
      if(error.code==='ENOENT')return new Set();
      throw Error('Tiller could not read project skill settings.');
    }
  }
  const getSkills=Loader.prototype.getSkills;
  Loader.prototype.getSkills=function() {
    const found=getSkills.call(this), excluded=disabled();
    const isExcluded=skill=>{
      const rel=relative(this.cwd,skill.filePath);
      return excluded.has(skill.filePath) || (rel && rel!=='..' && !rel.startsWith('..'+sep) && excluded.has('project:'+rel));
    };
    this.tillerDisabledSkills=found.skills.filter(isExcluded);
    return {...found,skills:found.skills.filter(skill=>!isExcluded(skill))};
  };
  const prompt=AgentSession.prototype.prompt;
  const previous=new WeakMap();
  AgentSession.prototype.prompt=function(...args) {
    const loader=this._resourceLoader;
    if(loader) {
      const selected=loader.getSkills().skills.map(skill=>skill.filePath).join('\0');
      if(previous.get(this)!==selected){
        this._rebuildSystemPrompt(this.getActiveToolNames());
        previous.set(this,selected);
        globalThis[Symbol.for('tiller.pi.runtime.reportInventory')]?.call(loader);
      }
    }
    return prompt.apply(this,args);
  };
}
