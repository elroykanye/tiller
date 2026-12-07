const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM,VirtualConsole} = require('../../../web/node_modules/jsdom');

test('phone page opens real views and sends from their forms', async () => {
  const html=fs.readFileSync(path.join(__dirname,'../src/phone.html'),'utf8');
  const requests=[];
  const replies={
    '/chats':{chats:[{id:'chat-1',title:'Chat',provider:'GPT'}]},
    '/chat/chat-1':{busy:false,messages:[{speaker:'GPT',text:'Hello'}]},
    '/decisions':{decisions:[]},
    '/teams':{teams:[{projectId:'project-1',id:'team-1',projectName:'Project',name:'Team'}]},
    '/team/project-1/team-1/channel':{messages:[{from:'Manager',text:'Ready'}]},
    '/sessions':{sessions:[{id:'chat-1',title:'Chat',role:'lane'}]},
    '/session/chat-1':{entries:[{role:'assistant',text:'Lane answer'}]},
    '/edits':{edits:[{id:'edit-1',tool:'write',path:'page.html',epoch:'epoch-1',patch:'new page',allowLane:true}]},
  };
  const errors=[];const vc=new VirtualConsole();vc.on('jsdomError',e=>errors.push(e.message));
  const dom=new JSDOM(html,{url:'http://100.64.0.1:88/',runScripts:'dangerously',virtualConsole:vc,beforeParse(window){
    window.sessionStorage.setItem('tiller-phone','fixture-key');window.setInterval=()=>0;
    window.fetch=async (url,init)=>{requests.push({url,body:JSON.parse(init.body)});return {ok:true,json:async()=>replies[url]||{recorded:true}};};
  }});
  const {document,Event}=dom.window;
  const wait=async predicate=>{for(let i=0;i<100;i++){if(predicate())return;await new Promise(resolve=>setTimeout(resolve,10));}assert.fail('phone view did not update');};
  await wait(()=>document.querySelector('#messages').textContent.includes('Hello'));
  document.querySelector('#draft').value='Hello back';document.querySelector('#draft').closest('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
  await wait(()=>requests.some(row=>row.url==='/chat/chat-1/send' && row.body.text==='Hello back'));
  document.querySelector('[data-view="teams"]').click();await wait(()=>document.querySelector('#team-messages').textContent.includes('Ready'));
  document.querySelector('#team-draft').value='Team update';document.querySelector('#team-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
  await wait(()=>requests.some(row=>row.url==='/team/project-1/team-1/send' && row.body.text==='Team update'));
  document.querySelector('[data-view="native"]').click();await wait(()=>document.querySelector('#native-messages').textContent.includes('Lane answer'));
  document.querySelector('[data-view="edits"]').click();await wait(()=>document.querySelector('#edit-list').textContent.includes('page.html'));
  document.querySelector('#edit-list button').click();await wait(()=>requests.some(row=>row.url==='/edits/edit-1' && row.body.answer==='allow' && row.body.epoch==='epoch-1'));
  await wait(()=>document.querySelectorAll('#edit-list button').length===3 && !document.querySelectorAll('#edit-list button')[1].disabled);document.querySelectorAll('#edit-list button')[1].click();await wait(()=>requests.some(row=>row.url==='/edits/edit-1' && row.body.answer==='allow_lane'));
  assert.deepEqual(errors,[]);dom.window.close();
});


test('phone page accepts a pairing code without a URL fragment', async () => {
  const html=fs.readFileSync(path.join(__dirname,'../src/phone.html'),'utf8');const requests=[];
  const replies={'/pair':{key:'paired-key'},'/chats':{chats:[]},'/decisions':{decisions:[]}};
  const dom=new JSDOM(html,{url:'http://100.64.0.1/',runScripts:'dangerously',beforeParse(window){window.setInterval=()=>0;window.fetch=async (url,init)=>{requests.push({url,body:JSON.parse(init.body)});return {ok:true,json:async()=>replies[url]||{}};};}});
  const {document,Event}=dom.window;assert.equal(document.querySelector('#pair-view').hidden,false);
  document.querySelector('#pair-code').value='fixture-code';document.querySelector('#pair-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
  for(let i=0;i<100&&!requests.some(row=>row.url==='/pair');i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.deepEqual(requests.find(row=>row.url==='/pair').body,{code:'fixture-code'});
  for(let i=0;i<100&&document.querySelector('#pair-view').hidden===false;i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(dom.window.sessionStorage.getItem('tiller-phone'),'paired-key');assert.equal(document.querySelector('#pair-view').hidden,true);dom.window.close();
});
