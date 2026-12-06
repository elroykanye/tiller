import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Agent} from '../crates/desktop/pi/node_modules/@earendil-works/pi-agent-core/dist/index.js';
import {createAssistantMessageEventStream} from '../crates/desktop/pi/node_modules/@earendil-works/pi-ai/dist/index.js';

const model={id:'fixture',api:'openai-completions',provider:'openai-codex',input:['text']};
const user=content=>({role:'user',content,timestamp:Date.now()});
const text=content=>({type:'text',text:content});
const call=(name)=>({type:'toolCall',id:name,name,arguments:{}});
const messageText=message=>typeof message.content==='string'?message.content:
  message.content.filter(part=>part.type==='text').map(part=>part.text).join('');
const zero={input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}};
function fixture(responses){
  const requested=[];
  const agent=new Agent({initialState:{model},streamFn(_model,context){
    requested.push(context.messages.filter(message=>message.role==='user').map(messageText));
    const content=responses.shift()??[text('done')];
    const stopReason=content.some(part=>part.type==='toolCall')?'toolUse':'stop';
    const message={role:'assistant',content,api:model.api,provider:model.provider,model:model.id,usage:zero,stopReason,timestamp:Date.now()};
    const stream=createAssistantMessageEventStream();
    stream.push({type:'done',reason:stopReason,message});
    return stream;
  }});
  return {agent,requested};
}

test('Pi overlaps parallel tools and runs sequential tools in response order',{timeout:3000},async()=>{
  const {agent}=fixture([[call('read_a'),call('read_b')],[call('write_one'),call('write_two')]]);
  const events=[];
  const overlap=Promise.withResolvers();
  function tool(name,executionMode){
    return {name,label:name,description:name,parameters:{type:'object',properties:{}},executionMode,
      async execute(){
        events.push('start '+name);
        if(name==='read_b')overlap.resolve();
        if(executionMode==='parallel')await overlap.promise;
        events.push('end '+name);
        return {content:[text(name)],details:{}};
      }};
  }
  agent.state.tools=[tool('read_a','parallel'),tool('read_b','parallel'),tool('write_one','sequential'),tool('write_two','sequential')];
  await agent.prompt('read and edit fixture paths');
  assert.equal(events.slice(0,2).every(event=>event.startsWith('start read_')),true);
  assert.deepEqual(events.slice(4),['start write_one','end write_one','start write_two','end write_two']);
});

test('Pi consumes steering before follow-up and records each input once',{timeout:3000},async()=>{
  const {agent,requested}=fixture([[call('wait_fixture')]]);
  const started=Promise.withResolvers();
  const release=Promise.withResolvers();
  agent.state.tools=[{name:'wait_fixture',label:'Wait',description:'Wait for fixture input',
    parameters:{type:'object',properties:{}},
    async execute(){
      started.resolve();
      await release.promise;
      return {content:[text('done waiting')],details:{}};
    }}];
  const result=agent.prompt('initial');
  await started.promise;
  agent.steer(user('steering'));
  agent.followUp(user('follow-up'));
  release.resolve();
  await result;
  assert.deepEqual(requested.map(messages=>messages.at(-1)),['initial','steering','follow-up']);
  assert.deepEqual(agent.state.messages.filter(message=>message.role==='user').map(messageText),
    ['initial','steering','follow-up']);
});
