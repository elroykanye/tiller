import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {installSkillToggles} from './skill-toggle.mjs';

test('project-relative skill selection follows a lane worktree and can be restored',()=>{
  const root=mkdtempSync(join(tmpdir(),'tiller-skills-'));
  const oldDir=process.env.TILLER_NATIVE_SESSION_DIR, oldFile=process.env.TILLER_PI_SKILL_OVERRIDES;
  try {
    const file=join(root,'choices.json');writeFileSync(join(root,'project-id'),'project-one');
    process.env.TILLER_NATIVE_SESSION_DIR=root;process.env.TILLER_PI_SKILL_OVERRIDES=file;
    class Loader {constructor(){this.cwd='/tmp/lane-worktree';} getSkills(){return {skills:[{filePath:'/tmp/lane-worktree/.pi/skills/demo/SKILL.md'}],diagnostics:[]};}}
    class Session {prompt(){return 'ok';} _rebuildSystemPrompt(){this.rebuilt=(this.rebuilt??0)+1;} getActiveToolNames(){return [];}}
    installSkillToggles(Loader,Session);
    const loader=new Loader(),session=new Session();session._resourceLoader=loader;
    writeFileSync(file,JSON.stringify({'project-one':['project:.pi/skills/demo/SKILL.md']}));
    assert.equal(loader.getSkills().skills.length,0);assert.equal(loader.tillerDisabledSkills.length,1);
    session.prompt();assert.equal(session.rebuilt,1);
    writeFileSync(file,'{}');assert.equal(loader.getSkills().skills.length,1);session.prompt();assert.equal(session.rebuilt,2);
    writeFileSync(file,'not-json');assert.throws(()=>loader.getSkills(),/could not read/);
  } finally {
    if(oldDir===undefined)delete process.env.TILLER_NATIVE_SESSION_DIR;else process.env.TILLER_NATIVE_SESSION_DIR=oldDir;
    if(oldFile===undefined)delete process.env.TILLER_PI_SKILL_OVERRIDES;else process.env.TILLER_PI_SKILL_OVERRIDES=oldFile;
    rmSync(root,{recursive:true,force:true});
  }
});
