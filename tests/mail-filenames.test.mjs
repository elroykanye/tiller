import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mailStem,mailEnvelope,mailReceipt,matchesMailEnvelope} from '../crates/providers/assets/native-mail.mjs';

test('Windows spool names preserve identity and remain portable',()=>{
  const examples=[['peer:abc','peer%3Aabc'],['team-plan-123','team-plan-123'],['A','%41'],
    ['a','a'],['%41','%2541'],['con','~rcon'],['nul.txt','~rnul.txt'],
    ['~rcon','%7Ercon'],['é','%C3%A9']];
  for(const [key,encoded] of examples){
    assert.equal(mailStem(key,true),encoded);
    assert.equal(mailEnvelope(key,true),encoded+'.json');
    assert.equal(mailReceipt(key,true),encoded+'.received');
    assert.equal(mailStem(key,false),key);
  }
  assert.equal(new Set(examples.map(([key])=>mailStem(key,true).toLowerCase())).size,examples.length);
  const long=':'.repeat(180);
  assert.equal(mailStem(long,true),'~h'+createHash('sha256').update(long).digest('hex'));
  const envelope={version:1,key:'peer:abc',target:'session'};
  assert.equal(matchesMailEnvelope('peer%3Aabc.json',envelope,'session',true),true);
  assert.equal(matchesMailEnvelope('peer%3Aabc.json',{...envelope,key:'peer:other'},'session',true),false);
  assert.equal(matchesMailEnvelope('peer%3Aabc.json',envelope,'other',true),false);
});

test('encoded names can coexist on a Windows filesystem', {skip:process.platform!=='win32'}, async()=>{
  const root=await mkdtemp(join(tmpdir(),'tiller-mail-names-'));
  const keys=['peer:abc','A','a','con','nul.txt',':'.repeat(180)];
  try{
    for(const key of keys)await writeFile(join(root,mailEnvelope(key)),JSON.stringify({key}),{flag:'wx'});
    for(const key of keys)assert.equal(JSON.parse(await readFile(join(root,mailEnvelope(key)),'utf8')).key,key);
  }finally{await rm(root,{recursive:true,force:true});}
});
