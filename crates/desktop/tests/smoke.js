// Runs inside the same desktop WebKit view and uses its real in-process routes.
const waitFor = async (read, description, attempts = 100) => {
  for (let i = 0; i < attempts; i++) {
    const result = read();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Error(description);
};

const button = text => Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === text);
const pressKey = (node,key) => node.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
const settingsOptions=async (trigger,label)=>{
  trigger.focus();
  pressKey(trigger,'ArrowDown');
  const item=await waitFor(()=>[...document.querySelectorAll('[role="option"]')].find(element=>element.textContent.trim()===label),'Missing settings option '+label);
  item.focus();
  pressKey(item,'Enter');
  await waitFor(()=>trigger.textContent.trim()===label,'Could not select '+label);
};
const tabPanel = tab => document.getElementById(tab.getAttribute('aria-controls'));
// WebKit reports SVG intrinsic dimensions multiplied by its page zoom.
const fixtureSvgLoaded = alt => {
  const image = Array.from(document.images).find(entry=>entry.alt===alt);
  return image?.naturalWidth===16*window.testZoom&&image.naturalHeight===8*window.testZoom;
};
const runTab = name => document.querySelector(`[role="complementary"] [role="tab"][aria-label="${name}"]`);
const selectRunTab = name => runTab(name)?.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'Enter'}));
const heading = text => Array.from(document.querySelectorAll('h1')).find(h => h.textContent === text);
const checkHtmlOutput = async (path, location, title, inspect) => {
  const renderButton = await waitFor(() => document.querySelector(`button[aria-label="Check HTML rendering for ${path}"]`), 'The run handoff offered no HTML browser check');
  renderButton.click();
  const dialog = await waitFor(() => {
    const result = document.querySelector('[role="dialog"] [aria-label="HTML render result"]');
    if (result?.textContent.includes('Browser rendered')) return result.closest('[role="dialog"]');
  }, 'No browser render result was reported');
  const rendered = dialog.querySelector('iframe').contentDocument;
  const outputHeading = rendered.querySelector('h1');
  if ((title && rendered.title !== title) || outputHeading?.textContent !== 'Hello, World!' || !outputHeading.getBoundingClientRect().height)
    throw Error('The Hello World heading did not render in the browser.');
  if (!dialog.textContent.includes(location) || !dialog.textContent.includes(path))
    throw Error('The browser result did not identify its source.');
  inspect?.(rendered);
  dialog.querySelector('button[aria-label="Close html render check"]').click();
  await waitFor(() => !document.querySelector('[role="dialog"]'), 'The browser check did not close');
};
const inputValue = (element, value) => {
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype,'value').set.call(element,value);
  element.dispatchEvent(new Event('input',{bubbles:true}));
};

const paneSize = (pane, dimension) => Math.round(document.querySelector(`[data-tiller-pane="${pane}"]`)?.getBoundingClientRect()[dimension]??0);
const verifyPaneDrag = async (label, pane, dimension, distance, preference) => {
  const divider=await waitFor(()=>document.querySelector(`[role="separator"][aria-label="${label}"]`),`Missing ${label} divider`);
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  const bounds=divider.getBoundingClientRect();
  const before=paneSize(pane,dimension);
  if(pane==='sidebar'&&before+distance>380)distance=-distance;
  const growth=dimension==='height'||pane==='inspector'?-Math.sign(distance):Math.sign(distance);
  const pointer=(type,offset,buttons)=>divider.dispatchEvent(new PointerEvent(type,{
    bubbles:true,cancelable:true,pointerId:13,pointerType:'mouse',button:0,buttons,
    clientX:bounds.x+bounds.width/2+(dimension==='width'?offset:0),
    clientY:bounds.y+bounds.height/2+(dimension==='height'?offset:0),
  }));
  // A synthetic pointer has no browser capture target. The native X11 probe also exercises a real drag.
  const capture=divider.setPointerCapture;
  divider.setPointerCapture=()=>{};
  try{
    pointer('pointerdown',0,1);
    for(let step=1;step<=8;step++){
      pointer('pointermove',distance*step/8,1);
      await new Promise(resolve=>setTimeout(resolve,40));
    }
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    pointer('pointerup',distance,0);
  }finally{divider.setPointerCapture=capture;}
  await waitFor(()=>growth*(paneSize(pane,dimension)-before)>=Math.abs(distance)-7, label+" drag did not reach the requested size (start "+before+", end "+paneSize(pane,dimension)+", movement "+distance+")");
  await waitFor(()=>Math.abs(JSON.parse(localStorage.getItem('tiller.layout'))[preference]-paneSize(pane,dimension))<=1,
    `The completed ${pane} size was not saved`);
};

window.addEventListener('DOMContentLoaded', async () => {
  // The desktop opens on Calm. With no project it offers Add project, which opens the classic project dialog; with one
  // it shows that project. Either way the checks below continue in the classic workspace at /classic.
  if (window.verifyTeams) {
    try { await teamsWalk(); } catch (error) { window.ipc.postMessage(String(error)); }
    return;
  }
  if (location.pathname === '/' || location.pathname === '/index.html') {
    try {
      await waitFor(() => document.querySelector('button[aria-label="Settings (Ctrl ,)"]'), 'Calm did not open as the main screen');
      const add = [...document.querySelectorAll('main button')].find(b => b.textContent.trim() === 'Add project');
      if (add) {
        if (!document.querySelector('main h1')?.textContent.includes('No project yet')) throw Error('Calm did not show its empty state');
        if (![...document.querySelectorAll('main button')].some(b => b.textContent.trim() === 'Open the full workspace'))
          throw Error('Calm empty state does not offer the full workspace');
        window.ipc.postMessage('TRACE Calm opens as the main screen with Add project and the full workspace');
        add.click();
      } else {
        window.ipc.postMessage('TRACE Calm opens as the main screen on the saved project');
        location.assign('/classic');
      }
    } catch (error) { window.ipc.postMessage(String(error)); }
    return;
  }
  try {
    await waitFor(() => localStorage.getItem('tiller.layout'), 'Workspace did not hydrate');
    // Calm's Add project link arrives with the project dialog open (/classic?add=project); close it so the checks below
    // start from the plain workspace, as before.
    if (new URLSearchParams(location.search).get('add') === 'project') {
      const dialog = await waitFor(() => document.querySelector('[role="dialog"] input#project-folder')?.closest('[role="dialog"]'), 'Calm Add project did not open the project dialog');
      window.ipc.postMessage('TRACE Calm Add project opened the classic project dialog');
      pressKey(dialog, 'Escape');
      await waitFor(() => !document.querySelector('[role="dialog"] input#project-folder'), 'The project dialog did not close');
    }
    const picker=document.querySelector('[aria-label="Choose how you work"]');
    if(picker){
      const developer=[...picker.querySelectorAll('button')].find(b=>b.textContent.trim()==='Developer');
      if(!developer)throw Error('First-run workspace picker is missing Developer');
      developer.click();
      await waitFor(()=>!document.querySelector('[aria-label="Choose how you work"]'),'Workspace picker remained open');
    }
    if(window.verifyViews){
      const post=async(path,data)=>{
        const reply=await fetch('/api/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
        if(!reply.ok)throw Error(path+' returned '+reply.status+': '+await reply.text());
        return reply.json();
      };
      const {id:project}=await post('projects',{path:window.testProject});
      const lanes=[];
      const names=['Portfolio manager','Portfolio layout','Portfolio content','Portfolio review'];
      for(const role of ['Manager','Lane','Lane','Lane']){
        const {id}=await post('chats',{project_id:project,model:'GPT'});
        await post('chats/'+id,{action:'role',role});
        await post('chats/'+id,{action:'rename',title:names[lanes.length]});
        lanes.push(id);
      }
      for(const role of ['Developer','Student']){
      if(role==='Student'){
        window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyW',altKey:true,shiftKey:true,bubbles:true}));
        await waitFor(()=>document.querySelector('.radix-themes')?.dataset.tillerTone==='light','Student light theme did not load');
      }
      for(const width of [1440,720,390]){
        window.ipc.postMessage('WIDTH '+width);
        await waitFor(()=>Math.abs(innerWidth-width)<5,'Window resize failed at '+width);
        document.querySelector('button[aria-label="Command center"]').click();
        const center=await waitFor(()=>{const d=document.querySelector('main section[aria-label="Command center"], [role="main"] section[aria-label="Command center"]');if(d?.querySelector('[role=alert]'))throw Error(d.textContent);return d?.textContent.includes('Available')&&d},'Live dispatch status missing');
        if(document.querySelector('[role="dialog"]'))throw Error('Command center blocked workspace navigation');
        if(center.scrollWidth>center.clientWidth+2)throw Error('Command center overflow at '+width);
        center.querySelector('input[type="checkbox"]').click();
        await waitFor(()=>center.textContent.includes('All projects'),'Project switch missing');
        if(width===1440 && role==='Developer'){
          inputValue(center.querySelector('[aria-label="Filter sessions and lanes"]'),'Portfolio');
          await waitFor(()=>names.every(name=>center.textContent.includes(name)),'Live lane roster is incomplete');
          await post('chats/'+lanes[1],{action:'rename',title:'Portfolio design'});
          const start=performance.now();
          await waitFor(()=>center.textContent.includes('Portfolio design'),'Renamed lane did not appear');
          const elapsed=Math.round(performance.now()-start);
          if(elapsed>=1000)throw Error('Lane update took '+elapsed+' ms');
          window.ipc.postMessage('TRACE Manager + three lanes, live change visible after '+elapsed+' ms');
          if(window.captureGuide){center.querySelector('input[type=checkbox]').focus();await new Promise(r=>setTimeout(r,400));window.ipc.postMessage('GUIDE command-center');}
        }
        [...center.querySelectorAll('button')].find(b=>b.textContent.includes('View')).click();
        const queue=await waitFor(()=>{const d=document.querySelector('[role="dialog"]');return d?.querySelector('nav[aria-label="Decision state"]')&&d},'Decisions did not open from command center');
        if(window.captureGuide && width===1440 && role==='Developer'){
          window.ipc.postMessage('SAMPLE DECISION '+lanes[0]);
          await waitFor(()=>queue.textContent.includes('Responsive grid'),'Fixture question missing');
          queue.querySelector('input[type=radio]').focus();
          await new Promise(resolve=>setTimeout(resolve,400));
          window.ipc.postMessage('GUIDE decisions');
        }
        if(queue.scrollWidth>queue.clientWidth+2)throw Error('Decisions overflow at '+width);
        button('Answered').click();
        await waitFor(()=>queue.textContent.includes('No answered decisions'),'Answered history missing');
        queue.querySelector('[aria-label="Close decisions"]').click();
        await waitFor(()=>!document.querySelector('[role="dialog"]'),'Decisions did not close');
        if(!center.isConnected)throw Error('Dismissing a decision lost the command center');
        document.querySelector('button[aria-label="Session directory"]').click();
        const directory=await waitFor(()=>document.querySelector('[role="main"] section[aria-label="Session directory"]'),'Directory did not replace the command center');
        if(document.querySelector('[role="dialog"]')||center.isConnected)throw Error('Directory opened as an overlay');
        directory.querySelector('[aria-label="Close session directory"]').click();
        window.ipc.postMessage('TRACE Live Command Center and Decisions in '+role+' at '+width+'px');
      }
      }
      window.ipc.postMessage('PASS');return;
    }
    const rail=document.querySelector('[aria-label="Workspace views"]');
    if(rail.getBoundingClientRect().width<50||rail.querySelector('button').getBoundingClientRect().height<32)throw Error('The navigation targets were too small');
    const focusPane=(reverse=false)=>document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{
      key:'F6',shiftKey:reverse,bubbles:true,cancelable:true,
    }));
    const paneFocused=name=>document.activeElement?.getAttribute('data-tiller-pane')===name;
    rail.querySelector('button').focus();
    focusPane();
    if(!paneFocused('sidebar'))throw Error('F6 did not move from navigation to the sidebar');
    focusPane();
    if(!paneFocused('workspace'))throw Error('F6 did not move from the sidebar to the workspace');
    const terminalToggle=document.querySelector('button[aria-label="Toggle terminal dock"]');
    terminalToggle.click();
    await waitFor(()=>document.querySelector('[data-tiller-pane="terminal"]'),'The terminal did not open for pane navigation');
    document.querySelector('[data-tiller-pane="workspace"]').focus();
    focusPane();
    if(!paneFocused('terminal'))throw Error('F6 skipped the open terminal');
    focusPane(true);
    if(!paneFocused('workspace'))throw Error('Shift+F6 did not move back from the terminal');
    await verifyPaneDrag('Resize terminal dock','terminal','height',-48,'consoleHeight');
    terminalToggle.click();
    await waitFor(()=>!document.querySelector('[data-tiller-pane="terminal"]'),'The terminal stayed open when hidden');
    document.querySelector('[data-tiller-pane="workspace"]').focus();
    focusPane();
    if(!paneFocused('status'))throw Error('F6 did not skip the hidden terminal');
    focusPane();
    if(!paneFocused('toolbar'))throw Error('F6 did not wrap to the toolbar');
    await verifyPaneDrag('Resize sidebar','sidebar','width',72,'navWidth');
    const sidebarWidth=()=>paneSize('sidebar','width');
    const toggleSidebar=document.querySelector('button[aria-label="Toggle sidebar"]');
    const resizedSidebar=sidebarWidth();
    toggleSidebar.click();
    await waitFor(()=>!document.querySelector('[data-tiller-pane="sidebar"]'),'The sidebar did not hide');
    toggleSidebar.click();
    await waitFor(()=>Math.abs(sidebarWidth()-resizedSidebar)<=1,'The reopened sidebar lost its resized width');
    window.ipc.postMessage('TRACE divider drag and saved pane width verified');
    {
      rail.querySelector('button[aria-label="Settings"]').click();
      const settings=await waitFor(()=>document.querySelector('[aria-label="Settings workspace"]'),'Settings did not open from the workspace navigation');
      await waitFor(()=>settings.querySelector('[aria-label="Theme"]'),'Tiller appearance options were missing');
      const menuSpacing=settings.querySelector('[aria-label="Menu spacing"]');
      const beforeGap=parseFloat(getComputedStyle(rail).rowGap);
      await settingsOptions(menuSpacing,'Roomy');
      await waitFor(()=>parseFloat(getComputedStyle(rail).rowGap)>beforeGap,'Roomy spacing did not separate navigation items');
      if(JSON.parse(localStorage.getItem('tiller.layout')).menuSpacing!=='roomy')throw Error('Menu spacing did not persist');
      await settingsOptions(menuSpacing,'Comfortable');
      const autoStart=settings.querySelector('[aria-label="Auto-start tasks by default"]');
      autoStart.click();
      await waitFor(()=>JSON.parse(localStorage.getItem('tiller.layout')).autoRun===false,'Auto-start default did not save');
      autoStart.click();
      await waitFor(()=>JSON.parse(localStorage.getItem('tiller.layout')).autoRun===true,'Auto-start default did not restore');
      if(!settings.querySelector('[aria-label="Sidebar width"]')||!settings.querySelector('[aria-label="Enter to send"]'))
        throw Error('Expanded Tiller preferences were missing');
      const piTab=await waitFor(()=>settings.querySelector('[role="tab"][aria-label="Pi"]'),'Pi tab was missing');
      piTab.focus();
      pressKey(piTab,'Enter');
      const piSettings=await waitFor(()=>settings.querySelector('[aria-label="Pi settings"]'),'Pi settings did not open');
      const contextSetting=await waitFor(()=>piSettings.querySelector('[aria-label="Instruction files"]'),'Pi settings did not load');
      for(const name of ['Instruction files','Offline catalog refresh','Extended prompt cache']) {
        const toggle=piSettings.querySelector('[aria-label="'+name+'"]');
        const expected=name==='Instruction files'?'true':'false';
        if(toggle?.getAttribute('aria-checked')!==expected)throw Error('Wrong bundled Pi default for '+name);
      }
      const catalog=await waitFor(()=>piSettings.querySelector('[aria-label="Bundled Pi settings catalog"]'),'Bundled Pi settings catalog did not load');
      catalog.querySelector('summary').click();
      if(!catalog.open||!catalog.textContent.includes('defaultThinkingLevel')||!piSettings.textContent.includes('--no-skills'))
        throw Error('Pi settings omitted the bundled reference or the launch policy');
      const claudeModel=await waitFor(()=>{const picker=piSettings.querySelector('[aria-label="Claude model"]');return picker?.textContent.includes('haiku')&&picker;},'The model picker did not load the Pi catalog');
      claudeModel.focus();
      pressKey(claudeModel,'ArrowDown');
      const sonnet=await waitFor(()=>[...document.querySelectorAll('[role="option"]')].find(option=>option.textContent.trim()==='sonnet'),'Pi did not offer Sonnet');
      sonnet.focus();
      pressKey(sonnet,'Enter');
      await waitFor(()=>claudeModel.textContent.trim()==='sonnet','Sonnet was not selected');
      contextSetting.click();
      (await waitFor(()=>{const save=button('Save Pi settings');return save&&!save.disabled&&save;},'Pi save did not enable after editing')).click();
      await waitFor(()=>piSettings.querySelector('[role="status"]')?.textContent.includes('Saved for the next Pi turn'),'Pi settings did not save');
      const savedPi=(await (await fetch('/api/settings/pi')).json()).settings;
      if(savedPi.context_files!==false||savedPi.claude_model!=='sonnet')throw Error('Pi instruction or model setting did not persist');
      contextSetting.click();
      (await waitFor(()=>{const save=button('Save Pi settings');return save&&!save.disabled&&save;},'Pi save did not enable after editing')).click();
      await waitFor(()=>piSettings.querySelector('[role="status"]')?.textContent.includes('Saved for the next Pi turn'),'Pi settings did not restore defaults');
      if(!window.verifyRouting){
        const runtimeTab=settings.querySelector('[role="tab"][aria-label="Pi runtime settings"]');
        runtimeTab.focus();
        pressKey(runtimeTab,'Enter');
        const cacheMode=await waitFor(()=>settings.querySelector('[aria-label="Cache warming"]'),'The native cache mode picker did not appear');
        for(const [label,expected] of [['Off','off'],['Inherit',undefined]]){
          await settingsOptions(await waitFor(()=>{const el=settings.querySelector('[aria-label="Cache warming"]');return el&&!el.disabled&&el},'Cache picker unavailable'),label);
          (await waitFor(()=>{const save=button('Save native Pi controls');return save&&!save.disabled&&save;},'The cache mode could not be saved')).click();
          await waitFor(()=>settings.querySelector('[aria-label="Pi runtime controls"] [role="status"]')?.textContent.includes('Saved'),'Cache preferences could not be saved');
          const result=await (await fetch('/api/settings/pi/runtime')).json();
          if(result.overrides.cacheWarming!==expected)throw Error('The native cache mode did not persist');
        }
        window.ipc.postMessage('TRACE Native cache warming setting and opt-in reset verified');
      }
      settings.querySelector('button[aria-label="Close settings"]').click();
      window.ipc.postMessage('TRACE Pi settings navigation, catalog, and saved override verified');
    }
    (await waitFor(() => document.querySelector('button[aria-label="Add project"]'), 'Add project button')).click();
    const projectFolder=await waitFor(()=>document.querySelector('[role="dialog"] input#project-folder'),'Project dialog did not open');
    projectFolder.focus();
    focusPane();
    if(document.activeElement!==projectFolder)throw Error('F6 moved focus out of the project dialog');
    window.ipc.postMessage('TRACE visible pane navigation and modal focus retention verified');
    (await waitFor(() => button('Browse'), 'Native Browse button')).click();
    await waitFor(() => {
      const error=document.querySelector('.rt-CalloutRoot')?.textContent;
      if(error)throw Error(error);
      return document.querySelector('#project-folder')?.value === window.testProject;
    }, 'Native folder did not populate the project path');
    const check = document.querySelector('input[placeholder*="node --test"]');
    if(!check||check.required)throw Error('Project setup still requires a verification command');
    if(!document.querySelector('input[aria-label="Dependency setup command"]'))
      throw Error('Project setup did not offer optional dependency preparation');
    (await waitFor(()=>button('Suggest test commands'),'Project setup did not offer test presets')).click();
    (await waitFor(()=>button('Use Node test runner'),'The committed Node tests were not detected')).click();
    await waitFor(()=>check.value==='node --test','Selecting a preset did not populate the optional command');
    inputValue(check,'');
    button('Add project').click();
    const files = await waitFor(() => document.querySelector('button[aria-label="Files"]'), 'Files button');
    await waitFor(() => heading('repo'), 'Project did not load');
    const registered=await (await fetch('/api/state')).json();
    if(registered.projects.find(project=>project.id==='sample-project')?.check!=='')throw Error('A project could not be added with no verification');
    if(window.captureGuide){
      const manage=await waitFor(()=>document.querySelector('button[aria-label="Manage projects"]'),'Manage projects missing');
      manage.click();
      const projectDialog=await waitFor(()=>document.querySelector('[role="dialog"]'),'Project projectDialog did not open');
      const projectButton=[...projectDialog.querySelectorAll('button')].find(b=>b.textContent.trim()==='repo');
      if(projectButton)projectButton.click();
      const apiPath=await waitFor(()=>projectDialog.querySelector('[aria-label="Project API or database path"]'),'Project inspector missing');
      apiPath.closest('details').open=true;
      inputValue(apiPath,'sample-api.json');
      (await waitFor(()=>{const b=[...projectDialog.querySelectorAll('button')].find(b=>b.textContent.trim()==='Inspect');return b&&!b.disabled&&b},'Inspect action missing')).click();
      await waitFor(()=>projectDialog.textContent.includes('Student directory'),'API description did not render');
      inputValue(apiPath,'sample.db');
      (await waitFor(()=>{const b=[...projectDialog.querySelectorAll('button')].find(b=>b.textContent.trim()==='Inspect');return b&&!b.disabled&&b},'Database inspect action missing')).click();
      await settingsOptions(await waitFor(()=>projectDialog.querySelector('[aria-label="Database table"]'),'Missing table picker'),'courses');
      await waitFor(()=>projectDialog.textContent.includes('Linear Algebra'),'Missing database preview row');
      projectDialog.querySelector('button[aria-label="Close manage projects"]').click();
      await waitFor(()=>!document.querySelector('[role="dialog"]'),'Project manager failed to close');
      window.ipc.postMessage('TRACE Read-only explorers rendered the API description and a SQLite table row');
      for(const role of ['Developer','Student','Researcher']){
        if(role!=='Developer')window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyW',altKey:true,shiftKey:true,bubbles:true}));
        await waitFor(()=>document.querySelector('[aria-label="Workspace layout"]')?.textContent.includes(role),'Missing '+role+' workspace');
        if(role!=='Developer')await waitFor(()=>document.querySelector('[aria-label="Study question or reading"],[aria-label="New research claim"]'),'Role tools missing');
        const enter = async (selector,text) => inputValue(await waitFor(()=>document.querySelector(selector),'Missing '+selector),text);
        const click = async label => (await waitFor(()=>{const b=button(label);return b&&!b.disabled&&b;},'Unavailable '+label)).click();
        if(role==='Student'){
          await enter('input[placeholder="Choose or enter a path"]','review.pdf');
          await click('Create recall exercise');
          await waitFor(()=>button('Open notes · p. 1'),'PDF flashcard lost its page number');
          await enter('textarea[aria-label="Your attempt"]','sunlight');
          await click('Reveal explanation');
          await click('Mark for review');
          await waitFor(()=>document.querySelector('progress[aria-label="Saved practice grades"]')?.value===1,'The practice grade did not persist');
          await click('Create source quiz');
          await enter('textarea[aria-label="Your attempt"]','wrong');
          await click('Check answer');
          await waitFor(()=>document.querySelector('[aria-label="Practice"]').textContent.includes('Review again · Reviewed PDF'), 'Missing graded PDF explanation');
          document.querySelector('input[aria-label="Review topic"]').closest('details').open=true;
          await enter('input[aria-label="Review topic"]','Orbital motion');
          const due=new Date(Date.now()+86400000);
          await enter('input[type="datetime-local"]',new Date(due-due.getTimezoneOffset()*60000).toISOString().slice(0,16));
          await click('Schedule reminder');
          await waitFor(()=>{
            const planner=document.querySelector('input[aria-label="Review topic"]').closest('details');
            const status=planner.parentElement.querySelector('[role="status"]')?.textContent;
            if(status&&!status.includes('Reminder saved for'))throw Error('Study planner: '+status);
            return status?.includes('Reminder saved for');
          }, 'Study reminder was not persisted within 30 seconds',300);
          window.ipc.postMessage('TRACE Graded PDF practice and quiz, saved a one-time chat reminder');
        }
        if(role==='Researcher'){
          await enter('input[aria-label="New research claim"]','Lavender needs sunlight');
          await click('Add claim');
          await enter('input[placeholder="Choose or enter a path"]','course.md');
          await click('Import evidence');
          const notebook=document.querySelector('[aria-label="Evidence notebook"]');
          (await waitFor(()=>notebook.querySelector('tbody button'),'Source missing from evidence matrix')).click();
          await click('Link passage to draft');
          await waitFor(()=>notebook.textContent.includes('Passage linked'),'Citation was not saved');
          await click('Open source');
          await waitFor(()=>[...document.querySelectorAll('blockquote')].some(e=>e.textContent.includes('direct sunlight')),'Citation did not resolve');
          await enter('input[aria-label="New research claim"]','Orbital evidence');
          await click('Add claim');
          await waitFor(()=>notebook.textContent.includes('Orbital evidence'),'Second claim not selected');
          const transfer=new DataTransfer();
          const bibliography=Array.from({length:6},(_,i)=>({id:'paper-'+i,type:'article-journal',title:i<5?'Orbital study '+(i+1):'Botanical study',author:[{family:'Tester'}]}));
          transfer.items.add(new File([JSON.stringify(bibliography)],'papers.json',{type:'application/json'}));
          const upload=document.querySelector('input[accept=".bib,.ris,.json"]');upload.files=transfer.files;upload.dispatchEvent(new Event('change',{bubbles:true}));
          await enter('[aria-label="Search library records"]','Orbital');
          await click('Import 5 matching papers');
          await waitFor(()=>notebook.querySelectorAll('tbody button').length===5,'Five papers did not import');
          for(const row of notebook.querySelectorAll('tbody button')){
            row.click();
            await click('Link passage to draft');
            await waitFor(()=>notebook.textContent.includes('Passage linked'),'Missing citation');
          }
          await settingsOptions(document.querySelector('[aria-label="Claim assessment"]'),'Supported by cited evidence');
          await enter('[aria-label="Synthesis draft"]','These five papers support the claim.');
          await click('Save draft');
          await waitFor(()=>document.querySelector('[aria-label="Project claims"]').textContent.includes('supported5'),'Missing assessed claim and five citations');
          await click('Export research report…');
          window.ipc.postMessage('TRACE Searched a local library, cited five papers, assessed the claim and exported a report');
        }
        for(const width of [390,720,1440]){
          window.ipc.postMessage('WIDTH '+width);
          await waitFor(()=>Math.abs(window.innerWidth-width)<=4,role+' failed to resize to '+width+'px');
          if(document.documentElement.scrollWidth>window.innerWidth+2)throw Error(role+' has viewport overflow at '+width+'px');
          const main=document.querySelector('[data-tiller-pane="workspace"]').getBoundingClientRect();
          if(main.right>window.innerWidth+2||main.width<225)throw Error(role+' workspace clipped at '+width+'px');
        }
        await new Promise(resolve=>setTimeout(resolve,450));
        window.ipc.postMessage('GUIDE '+role.toLowerCase());
      }
      const activeChat=()=>document.querySelector('[aria-label="Open chats"] [aria-selected="true"]')?.id;
      (await waitFor(()=>document.querySelector('button[aria-label="Open new chat tab"]'),'Open new chat tab unavailable')).click();
      const originalChat=await waitFor(activeChat,'A project conversation did not open');
      async function openPaletteCommand(label){
        document.querySelector('button[aria-label="Open command palette"]').click();
        const search=await waitFor(()=>document.querySelector('[aria-label="Search commands"]'),'Missing palette');
        inputValue(search,label);
        await waitFor(()=>search.closest('[role="dialog"]').textContent.includes(label),'Missing command '+label);
        pressKey(search,'Enter');
      }
      await openPaletteCommand('Stop all sessions…');
      await waitFor(()=>button('Confirm stop all'),'Stop-all command must require confirmation');
      document.querySelector('button[aria-label="Close command center"]').click();
      await openPaletteCommand('Open session inbox');
      await waitFor(()=>document.querySelector('[aria-label="Search session inbox"]'),'Palette failed to open inbox');
      document.querySelector('button[aria-label="Close session directory"]').click();
      window.ipc.postMessage('TRACE Palette opened the project inbox and the stop-all confirmation');

      for(const role of ['Developer','Student','Researcher']){
        const start=performance.now();
        window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyW',altKey:true,shiftKey:true,bubbles:true}));
        await waitFor(()=>document.querySelector('[aria-label="Workspace layout"]')?.textContent.includes(role),'Missing '+role);
        const elapsed=Math.round(performance.now()-start);
        if(activeChat()!==originalChat||elapsed>=300)throw Error(role+' switch changed conversation or exceeded 300 ms ('+elapsed+' ms)');
        window.ipc.postMessage('TRACE '+role+' kept the open conversation in '+elapsed+' ms');
        if(role==='Researcher')continue;
        const control=async label=>(await waitFor(()=>document.querySelector('button[aria-label="'+label+'"]'),'Missing '+label)).click();
        const dialog=()=>document.querySelector('[role="dialog"]');
        const fit=async (label,element)=>{
          await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
          if(!element || element.scrollWidth>element.clientWidth+2 || document.documentElement.scrollWidth>innerWidth+2)
            throw Error(label+' overflow at '+innerWidth+'px in '+role);
        };
        for(const width of [1440,720,390]){
          window.ipc.postMessage('WIDTH '+width);
          await waitFor(()=>Math.abs(innerWidth-width)<5,'Resize to '+width);
          await fit('Session',document.querySelector('[data-tiller-pane="workspace"]'));
          await control('Session directory');
          const directory=await waitFor(()=>document.querySelector('[role="main"] section[aria-label="Session directory"]'),'Missing directory');
          for(const label of ['Inbox','Memory & handovers','Artifacts','Outbox']){
            const tab=await waitFor(()=>[...directory.querySelectorAll('[role="tab"]')].find(t=>t.getAttribute('aria-label')===label || t.textContent.includes(label)),'Missing tab '+label);
            tab.focus();pressKey(tab,'Enter');
            await waitFor(()=>tab.getAttribute('aria-selected')==='true','Tab failed: '+label);
            await fit(label,directory);
          }
          await control('Close session directory');
          await control('Workspace operations');
          const operations=await waitFor(dialog,'Missing operations');
          for(const label of ['All schedules','Activity ledger']){
            const summary=await waitFor(()=>[...operations.querySelectorAll('summary')].find(el=>el.textContent.startsWith(label)),label);
            summary.click();
            await fit(label,operations);
            if(label==='Activity ledger' && width===1440 && role==='Developer'){
              const records=await waitFor(()=>operations.querySelector('[aria-label="Activity records"]'),'Ledger records missing');
              for(let page=0;Number(records.dataset.loadedEntries)<2000 && page<23;page++){
                const count=Number(records.dataset.loadedEntries);
                (await waitFor(()=>{const b=button('Older activity');return b&&!b.disabled&&b},'Missing older ledger page')).click();
                await waitFor(()=>Number(records.dataset.loadedEntries)>count,'Ledger page did not append');
              }
              if(Number(records.dataset.loadedEntries)<2000)throw Error('Ledger lost fixture activity');
              records.scrollTop=records.scrollHeight;
              await waitFor(()=>records.querySelector('[data-index="1999"]'),'The last ledger page did not render');
              if(records.querySelectorAll('[data-index]').length>60)throw Error('Ledger mounted the entire history');
              window.ipc.postMessage('TRACE Scrolled through 2,000 ledger records with bounded mounted rows');
              const frames=[];
              let previous;
              records.scrollTop=0;
              for(let frame=0;frame<=120;frame++){
                const at=await new Promise(resolve=>requestAnimationFrame(resolve));
                if(previous!==undefined)frames.push(at-previous);
                previous=at;
                records.scrollTop+=24;
              }
              frames.sort((a,b)=>a-b);
              const mean=frames.reduce((sum,value)=>sum+value,0)/frames.length;
              window.ipc.postMessage('TRACE Ledger scroll, 120 rendered intervals: '+(1000/mean).toFixed(1)+' frames/sec; median '+frames[60].toFixed(1)+' ms, p95 '+frames[114].toFixed(1)+' ms');

            }
          }
          await control('Close workspace operations');
          await control('Background tasks');
          await waitFor(()=>dialog()?.querySelector('[aria-label="Background command"]'),'Missing task panel');
          await fit('Background tasks',dialog());
          await control('Close background tasks');
          await control('Settings');
          await fit('Settings',await waitFor(()=>document.querySelector('[aria-label="Settings workspace"]'),'Missing Settings'));
          await control('Integrations');
          const board=await waitFor(()=>document.querySelector('[aria-label="Work board"]'),'Missing work board');
          board.focus();pressKey(board,'Enter');
          await waitFor(()=>board.getAttribute('aria-selected')==='true','Work board not active');
          await fit('Work board',document.querySelector('[aria-label="Integrations workspace"]'));
          (await waitFor(()=>button('Back to workspace'),'Missing workspace return')).click();
          window.ipc.postMessage('TRACE Workspace screen matrix passed in '+role+' at '+width+'px');
        }
        window.ipc.postMessage('WIDTH 1440');
        await waitFor(()=>Math.abs(innerWidth-1440)<5,'Restore desktop width');

      }
      const seedSession=async role=>{
        const post=async(path,body)=>{
          const res=await fetch('/api/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
          if(!res.ok)throw Error('Session setup failed: '+res.status);
          return res.json();
        };
        const chat=await post('chats',{project_id:'sample-project',model:'GPT'});
        await post('chats/'+chat.id,{action:'role',role});
        return chat.id;
      };
      const manager=await seedSession('Manager'),lane=await seedSession('Lane');
      window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyW',altKey:true,shiftKey:true,bubbles:true}));
      (await waitFor(()=>document.querySelector('button[aria-label="Integrations"]'),'Integrations missing')).click();
      const board=await waitFor(()=>document.querySelector('[role="tab"][aria-label="Work board"]'),'Work board missing');
      board.focus();pressKey(board,'Enter');
      const ticket=await waitFor(()=>document.querySelector('[aria-label="Ticket key"]'),'Ticket assignment field missing');
      ticket.closest('details').open=true;
      inputValue(ticket,'TILLER-17');
      inputValue(document.querySelector('[aria-label="Lane task"]'),'Read the project README and respond with its title. No edits.');
      (await waitFor(()=>{const b=button('Assign ticket');return b&&!b.disabled&&b},'Ticket could not be assigned')).click();
      await waitFor(()=>document.body.textContent.includes('TILLER-17 sent to'),'Missing assignment receipt');
      const mail=await (await fetch('/api/v1/projects/sample-project/mail')).json();
      if(!mail.messages.some(m=>m.from===manager&&m.to===lane&&m.question.includes('TILLER-17')))throw Error('Missing linked ticket in session inbox');
      window.ipc.postMessage('TRACE Work board assigned TILLER-17 and linked both sessions in the inbox');
      window.ipc.postMessage('PASS');return;
    }
    if(window.verifyBackground){
      document.querySelector('button[aria-label="Open new chat tab"]').click();
      (await waitFor(()=>document.querySelector('button[aria-label="Background tasks"]'),'Background tasks missing from the chat')).click();
      const input=await waitFor(()=>document.querySelector('[aria-label="Background command"]'),'Background command field missing');
      inputValue(input,"test -f README.md && printf native-task-ok");
      button('Start task').click();
      await waitFor(()=>document.querySelector('[role="dialog"]')?.textContent.includes('Exit 0'),'The command missed its project folder');
      button('View output').click();
      await waitFor(()=>document.querySelector('[role="dialog"] pre')?.textContent==='native-task-ok','The task output did not appear');
      window.ipc.postMessage('TRACE Native background task launched in the project, exited 0 and showed its output');
      window.ipc.postMessage('PASS');
      return;
    }
    if(!window.verifyRouting){
      rail.querySelector('button[aria-label="Settings"]').click();
      const settings=await waitFor(()=>document.querySelector('[aria-label="Settings workspace"]'),'Project settings did not reopen');
      const runtime=await waitFor(()=>settings.querySelector('[aria-label="Pi runtime settings"]'),'Runtime tab missing');
      runtime.focus();
      pressKey(runtime,'Enter');
      const summary=await waitFor(()=>Array.from(settings.querySelectorAll('summary')).find(el=>el.textContent==='Edit project runtime settings'),'Registered project settings unavailable');
      summary.click();
      const value=await waitFor(()=>{const error=summary.parentElement.querySelector('[role="status"]');if(error)throw Error('Project settings read failed: '+error.textContent);const el=settings.querySelector('[aria-label="Project setting value"]');return el&&!el.disabled&&el;},'Project field did not load').catch(problem=>{throw Error(problem.message+'; '+JSON.stringify({connected:settings.isConnected, expanded:summary.parentElement.open, details:summary.parentElement.innerText.slice(0,500), controls:[...summary.parentElement.querySelectorAll('button')].map(el=>[el.getAttribute('aria-label'),el.disabled])}));});
      await settingsOptions(value,'false');
      button('Save project value').click();
      await waitFor(()=>button('Reset field')&&!button('Reset field').disabled,'Project override failed to save');
      button('Reset field').click();
      await waitFor(()=>value.textContent.trim()==='Inherit'&&button('Reset field').disabled,'Project override failed to reset');
      settings.querySelector('button[aria-label="Close settings"]').click();
      window.ipc.postMessage('TRACE Open project Pi override save and reset verified');
    }
    terminalToggle.click();
    await waitFor(()=>document.querySelector('[role="tab"][aria-label="Interactive shell"][aria-selected="true"]'),
      'Opening the terminal dock did not select the interactive shell');
    await waitFor(()=>document.querySelector('[aria-label="Interactive shell session"] .xterm-helper-textarea')
      &&document.querySelector('[aria-label="Terminal working folder"]')?.textContent.trim()===window.testProject,
      'Opening the terminal dock did not start an interactive shell in the working project');
    await waitFor(()=>document.activeElement?.classList.contains('xterm-helper-textarea'),
      'Opening the terminal did not focus its input');
    document.querySelector('[aria-label="Terminal sessions"] button[aria-label^="Close "]').click();
    await waitFor(()=>!document.querySelector('[aria-label="Terminal sessions"] [role="tab"]'),'The initial terminal did not close');
    terminalToggle.click();
    if(window.verifyPlanBuild&&!window.verifySkipChecks){
      const configured=await fetch('/api/projects',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({path:window.testProject,check:'node --test'})});
      if(!configured.ok)throw Error('Could not configure verification for the live test build');
    }
    files.click();
    const fileNode = name => Array.from(document.querySelectorAll('[role="treeitem"]')).find(node => node.getAttribute('aria-label') === name);
    const fileRow = name => fileNode(name)?.querySelector('[data-file-tree-row]');
    const fileKey = key => document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
    const tree = await waitFor(() => document.querySelector('[role="tree"][aria-label="Project files"]'), 'Project files have no accessible tree');
    const images = await waitFor(() => fileNode('images'), 'File tree did not expose its images folder');
    if (fileRow('images').getBoundingClientRect().height > 26) throw Error('The explorer row is taller than the compact layout');
    const tabbable = () => Array.from(tree.querySelectorAll('[role="treeitem"][tabindex="0"]'));
    if (tabbable().length !== 1 || tabbable()[0] !== images) throw Error('The file tree must have one entry in the Tab order');
    images.focus();
    fileKey('ArrowRight');
    const examples = await waitFor(() => fileNode('examples'), 'Right did not expand the images folder');
    fileKey('ArrowRight');
    if (document.activeElement !== examples) throw Error('Right on an expanded folder did not focus its first child');
    fileKey('ArrowRight');
    const diagram = await waitFor(() => fileNode('diagram test.svg'), 'Right did not expand the examples folder');
    fileKey('ArrowDown');
    if (document.activeElement !== diagram || diagram.getAttribute('aria-selected') !== 'false') throw Error('Down should move focus without opening the file');
    fileKey('Enter');
    await waitFor(() => diagram.getAttribute('aria-selected') === 'true', 'Enter did not open and select the focused file');
    fileKey('ArrowLeft');
    if (document.activeElement !== examples) throw Error('Left did not move focus to the parent folder');
    fileKey('ArrowLeft');
    await waitFor(() => !fileNode('diagram test.svg'), 'Left did not collapse the folder');
    fileKey('Home');
    if (document.activeElement !== images) throw Error('Home did not focus the first item');
    fileKey('ArrowLeft');
    await waitFor(() => !fileNode('examples'), 'Left did not collapse the root folder');
    fileKey('End');
    if (document.activeElement !== fileNode('wide.txt')) throw Error('End did not focus the last visible file');
    const previousVisibleFile=[...tree.querySelectorAll('[role="treeitem"]')].at(-2);
    fileKey('ArrowUp');
    if (document.activeElement !== previousVisibleFile) throw Error('Up did not focus the previous file');
    fileKey('i');
    if (document.activeElement !== images || tabbable().length !== 1) throw Error('Type-ahead did not move the file tree focus');
    fileKey(' ');
    await waitFor(() => images.getAttribute('aria-expanded') === 'true', 'Space did not expand the focused folder');
    fileKey(' ');
    await waitFor(() => images.getAttribute('aria-expanded') === 'false', 'Space did not collapse the focused folder');
    console.log('TRACE file tree keyboard navigation verified');
    const folder = await waitFor(() => fileRow('images'), 'File tree did not show the images folder');
    if (fileNode('images').getAttribute('aria-expanded') !== 'false' || fileRow('diagram test.svg')) throw Error('A new folder should start collapsed');
    folder.click();
    (await waitFor(() => fileRow('examples'), 'Expanding the folder did not reveal its subfolder')).click();
    await waitFor(() => fileRow('diagram test.svg'), 'Expanding the subfolder did not reveal its image');
    folder.click();
    await waitFor(() => !fileRow('diagram test.svg'), 'Collapsing the folder did not hide its image');
    const fileFilter = document.querySelector('input[aria-label="Filter files"]');
    inputValue(fileFilter,'ext:svg diagram');
    await waitFor(() => fileNode('images')?.getAttribute('aria-expanded') === 'true' && fileRow('diagram test.svg'), 'Filtering did not reveal the matching file in its folder');
    if(fileRow('README.md'))throw Error('The extension filter accepted a different file type');
    (await waitFor(()=>document.querySelector('button[aria-label="Clear filter"]'),'Filter did not offer a clear action')).click();
    await waitFor(() => !fileRow('diagram test.svg'), 'Clearing the filter changed the folder expansion');
    folder.click();
    (await waitFor(() => fileRow('diagram test.svg'), 'The subfolder did not remember its expanded state')).click();
    await waitFor(() => fixtureSvgLoaded('images/examples/diagram test.svg'), 'Opening a file from the tree did not show its preview');
    fileRow('more').click();
    const treeScroll = document.querySelector('[aria-label="Scrollable project files"]');
    await waitFor(() => treeScroll.scrollHeight > treeScroll.clientHeight + 50, 'The tree did not have vertical overflow');
    treeScroll.scrollTop = 100;
    await waitFor(() => treeScroll.scrollTop > 0, 'The tree did not scroll vertically');
    treeScroll.scrollTop = 0;
    (await waitFor(()=>document.querySelector('button[aria-label="Collapse folders"]:not(:disabled)'),'The tree did not offer Collapse folders')).click();
    await waitFor(() => !fileRow('diagram test.svg'), 'Collapse folders left a child visible');
    fileRow('long.md').click();
    await waitFor(() => heading('Long document'), 'The long Markdown file did not open');
    const previewScroll = document.querySelector('[aria-label="File preview"]');
    if (previewScroll.scrollHeight <= previewScroll.clientHeight) throw Error('The long Markdown preview did not have vertical overflow');
    previewScroll.scrollTop = 100;
    await waitFor(() => previewScroll.scrollTop > 0, 'The Markdown preview did not scroll vertically');
    (await waitFor(()=>fileRow('math.mjs'),'JavaScript preview fixture was missing')).click();
    const keyword=await waitFor(()=>document.querySelector('[aria-label="File preview"] .tok-keyword'),'JavaScript preview did not highlight syntax');
    if(getComputedStyle(keyword).color===getComputedStyle(keyword.closest('pre')).color)throw Error('Syntax tokens have no contrasting color');
    fileRow('wide.txt').click();
    const wide=await waitFor(()=>document.querySelector('[aria-label="File preview"] pre')?.textContent.startsWith('aaaa')&&document.querySelector('[aria-label="File preview"]'),'The long-line source did not open');
    if(wide.scrollWidth>wide.clientWidth+1)throw Error('A long source line forced horizontal scrolling with wrapping on');
    button('Wrap lines').click();
    await waitFor(()=>wide.scrollWidth>wide.clientWidth+1,'Turning off wrap did not preserve exact line layout');
    button('Wrap lines').click();
    (await waitFor(() => fileRow('README.md'), 'File list did not load')).click();
    await waitFor(() => heading('Desktop Markdown'), 'Markdown heading was not rendered');
    await waitFor(() => fixtureSvgLoaded('Local diagram'), 'Repo image did not render');
    if (getComputedStyle(files).color !== 'rgb(140, 186, 154)') throw Error('The active view did not use the fern accent');
    if (!document.querySelector('strong') || !document.querySelector('table') ||
        !document.querySelector('input[type=checkbox]:checked')) throw Error('GFM elements were not rendered');
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    window.ipc.postMessage('SNAPSHOT');
    button('Source').click();
    await waitFor(() => document.querySelector('pre')?.textContent.includes('# Desktop Markdown'), 'Source mode missing');
    const sourceHeading=await waitFor(()=>document.querySelector('[aria-label="File preview"] .tok-heading:not(.tok-meta)'),'Markdown source did not highlight its heading');
    if(getComputedStyle(sourceHeading).color===getComputedStyle(sourceHeading.closest('pre')).color)throw Error('Markdown source tokens have no color');

    const previewClose=document.querySelector('button[aria-label="Close file preview"]');
    const previewHeader=previewClose.parentElement;
    const previewPane=previewHeader.parentElement;
    const wideCloseOffset=previewClose.getBoundingClientRect().top-previewHeader.getBoundingClientRect().top;
    previewPane.style.width='230px';
    try{
      const bounds=previewHeader.getBoundingClientRect();
      const closeBounds=previewClose.getBoundingClientRect();
      if(Math.abs(closeBounds.top-bounds.top-wideCloseOffset)>2||bounds.right-closeBounds.right>18||closeBounds.right>bounds.right)
        throw Error('The file preview close button moved away from the top right when its actions wrapped');
      for(const action of ['Wrap lines','Edit file','Preview']){
        const actionBounds=button(action).getBoundingClientRect();
        if(actionBounds.left<bounds.left||actionBounds.right>closeBounds.left+1)
          throw Error(`The ${action} control overflowed a narrow file preview toolbar`);
      }
    }finally{
      previewPane.style.width='';
    }
    button('Preview').click();
    (await waitFor(() => Array.from(document.querySelectorAll('a')).find(a => a.textContent === 'Next document'), 'Relative link missing')).click();
    await waitFor(() => heading('Second Document'), 'Relative Markdown link did not open');
    const openEditor = async (file) => {
      (await waitFor(()=>fileRow(file),'Could not open '+file)).click();
      (await waitFor(()=>button('Edit file'),'File preview did not offer editing')).click();
      return waitFor(()=>document.querySelector('.cm-content[aria-label="Edit '+file+'"]'),'CodeMirror did not open '+file);
    };
    const typeCode = async (editor,text) => {
      editor.focus();
      const selection=window.getSelection();
      const range=document.createRange();
      range.selectNodeContents(editor.querySelector('.cm-line:last-child'));
      range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);
      if(!document.execCommand('insertText',false,text))throw Error('WebKit could not type into CodeMirror.');
      await waitFor(()=>editor.textContent.includes(text),'Editor did not accept typed text');
    };
    const readEditor = async path=>await (await fetch('/api/projects/sample-project/editor?path='+encodeURIComponent(path))).json();
    const nextRow=await waitFor(()=>fileRow('next.md'),'Explorer did not expose next.md');
    nextRow.dispatchEvent(new MouseEvent('contextmenu',{button:2,bubbles:true,cancelable:true,clientX:80,clientY:200}));
    const editFromTree=await waitFor(()=>Array.from(document.querySelectorAll('[role="menuitem"]')).find(item=>item.textContent.includes('Edit file')),'Explorer context menu did not offer editing');
    editFromTree.focus();
    pressKey(editFromTree,'Enter');
    const firstEditor=await waitFor(()=>document.querySelector('.cm-content[aria-label="Edit next.md"]'),'Context menu did not open the editor');
    await waitFor(()=>firstEditor.closest('.cm-editor').querySelector('.cm-lineNumbers'),'Editor did not show line numbers');
    const editorHeading=await waitFor(()=>firstEditor.querySelector('.tok-heading:not(.tok-meta)'),'Markdown syntax highlighting did not load inside the binary');
    if(getComputedStyle(editorHeading).color===getComputedStyle(firstEditor).color)throw Error('Markdown editor tokens have no color');
    await typeCode(firstEditor,' local editor draft');
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'F',ctrlKey:true,shiftKey:true,bubbles:true,cancelable:true}));
    const searchDraft=await waitFor(()=>document.querySelector('input[aria-label="Search file contents"]'),'Ctrl+Shift+F did not open project search');
    inputValue(searchDraft,'Second Document');
    inputValue(document.querySelector('input[aria-label="Filter paths"]'),'next ext:md');
    button('Search').click();
    (await waitFor(()=>document.querySelector('button[aria-label="Edit next.md at line 1"]'),'A search match did not offer direct editing')).click();
    await waitFor(()=>firstEditor===document.querySelector('.cm-content[aria-label="Edit next.md"]')&&firstEditor.textContent.includes('local editor draft')&&!document.querySelector('[role="dialog"]'),
      'Opening a search result replaced the unsaved editor');
    await waitFor(()=>{
      const anchor=window.getSelection()?.anchorNode;
      const line=(anchor instanceof Element?anchor:anchor?.parentElement)?.closest('.cm-line');
      return line?.textContent.includes('Second Document');
    },'The search result did not move the editor cursor to the matching line');
    window.ipc.postMessage('TRACE Compact explorer, direct editing, and draft-preserving search verified');
    const readmeNode=fileNode('README.md');
    readmeNode.focus();
    readmeNode.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true,cancelable:true}));
    const secondEditor=await waitFor(()=>document.querySelector('.cm-content[aria-label="Edit README.md"]'),'Ctrl+Enter did not open the focused file in the editor');
    if(firstEditor.getBoundingClientRect().height||!secondEditor.getBoundingClientRect().height)throw Error('Selecting an editor tab did not switch the visible file.');
    const fileTab=path=>Array.from(document.querySelectorAll('[aria-label="Open files"] [role="tab"]')).find(node=>node.title===path);
    const fileTabs=document.querySelector('[aria-label="Open files"]');
    const secondTab=fileTab('README.md');
    if(fileTabs.querySelectorAll('[role="tab"][tabindex="0"]').length!==1||secondTab.tabIndex!==0)
      throw Error('Open files must have one Tab stop on the selected editor');
    if(tabPanel(secondTab)?.getAttribute('aria-labelledby')!==secondTab.id||tabPanel(secondTab)?.hidden!==false
      ||tabPanel(secondTab)?.tabIndex!==0||!tabPanel(fileTab('next.md'))?.hidden
      ||tabPanel(fileTab('next.md'))?.hasAttribute('tabindex'))
      throw Error('The selected editor tab did not label the only reachable panel');
    secondTab.focus();
    pressKey(secondTab,'Home');
    const firstTab=fileTab('next.md');
    if(document.activeElement!==firstTab||secondTab.getAttribute('aria-selected')!=='true')
      throw Error('Home should focus the first file tab without switching files');
    pressKey(firstTab,'ArrowLeft');
    if(document.activeElement!==secondTab)throw Error('Left did not wrap through the file tabs');
    pressKey(secondTab,'ArrowRight');
    if(document.activeElement!==firstTab)throw Error('Right did not wrap through the file tabs');
    pressKey(firstTab,'Enter');
    await waitFor(()=>document.activeElement===firstTab&&firstTab.getAttribute('aria-selected')==='true','Activating an editor stole focus from the file tab');
    await waitFor(()=>firstEditor.getBoundingClientRect().height&&fileTab('next.md').getAttribute('aria-label').includes('unsaved'),'Tab switch lost the unsaved draft');
    const saveEditor=()=>Array.from(document.querySelectorAll('section[aria-label="Editor for next.md"] button')).find(node=>node.textContent.trim()==='Save');
    firstEditor.dispatchEvent(new KeyboardEvent('keydown',{key:'s',ctrlKey:true,bubbles:true,cancelable:true}));
    await waitFor(()=>!fileTab('next.md').getAttribute('aria-label').includes('unsaved'),'Ctrl+S did not save the file');
    if(!(await readEditor('next.md')).text.includes('local editor draft'))throw Error('Saved editor changes were missing on disk.');
    await typeCode(firstEditor,' keep this unsaved');
    const disk=await readEditor('next.md');
    const independentWrite=await fetch('/api/projects/sample-project/editor',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({path:'next.md',version:disk.version,text:'External update on disk'}),
    });
    if(!independentWrite.ok)throw Error('Could not create the editor conflict fixture.');
    saveEditor().click();
    await waitFor(()=>document.querySelector('section[aria-label="Editor for next.md"] [role="alert"]')?.textContent.includes('changed on disk'),'Editor silently accepted a stale save');
    if(!(await readEditor('next.md')).text.includes('External update on disk')||!firstEditor.textContent.includes('keep this unsaved'))throw Error('A conflict lost the disk change or the draft.');
    firstTab.focus();
    pressKey(firstTab,'Delete');
    (await waitFor(()=>button('Keep editing'),'Closing a dirty editor must ask before discarding')).click();
    await waitFor(()=>document.activeElement===firstTab,'Cancelling close lost focus on the editor tab');
    if(!fileTab('next.md')||!firstEditor.textContent.includes('keep this unsaved'))throw Error('Cancelling editor close lost the draft.');
    pressKey(firstTab,'Delete');
    (await waitFor(()=>button('Discard changes'),'Discard edits was unavailable')).click();
    await waitFor(()=>document.activeElement===secondTab,'Closing an editor tab did not focus its neighbour');
    pressKey(secondTab,'Delete');
    await waitFor(()=>document.activeElement?.matches('button[aria-label="Open new chat tab"],[aria-label="Open chats"] [role="tab"]'),'Closing the last editor did not move focus back to chats');
    document.querySelector('button[aria-label="Integrations"]').click();
    const tab = name => document.querySelector(`[role="tab"][aria-label="${name}"]`);
    const github = await waitFor(() => button('Sign in with GitHub'), 'GitHub pane did not load');
    const githubView=()=>document.querySelector('button[aria-label="GitHub view"]');
    if(githubView()?.textContent.trim()!=='Project repository')throw Error('GitHub did not default to the open project');
    const repoItems=()=>Array.from(document.querySelectorAll('a[aria-label="Open in GitHub"]'));
    const listProjectGitHub=project_id=>fetch('/api/integrations/github',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action:'list',project_id})});
    if((await listProjectGitHub('missing-project')).status!==404)throw Error('GitHub accepted a missing project scope');
    if (window.verifyGitHub) {
      const fetchBeforeGitHub=window.fetch;
      let accountChoice=false;
      let scopedRequests=0;
      window.fetch=(input,init)=>{
        if(input==='/api/integrations/github'){
          const body=JSON.parse(init?.body||'{}');
          if(body.action==='list'){
            if(body.project_id==='sample-project')scopedRequests++;
            else if(accountChoice)return Promise.resolve(Response.json({entries:[{id:'demo/work#1',title:'My work fixture',detail:'Issue'}]}));
            else throw Error('GitHub made an unrequested account-wide read');
          }
        }
        return fetchBeforeGitHub(input,init);
      };
      try{
        github.click();
        await waitFor(()=>{
          const alert=document.querySelector('[aria-label="Integrations"] [role="alert"]');
          if(alert)throw Error('GitHub live read failed: '+alert.textContent);
          return repoItems().length;
        },'GitHub did not return live project items',300);
        const assertScope=()=>{
          if(document.querySelector('[aria-label="GitHub project repository"]')?.textContent!=='octocat/Hello-World'
            ||repoItems().some(link=>!/^https:\/\/github\.com\/octocat\/Hello-World\/(issues|pull)\/\d+$/i.test(link.href)))
            throw Error('The live GitHub view returned an item outside the project origin');
        };
        assertScope();
        const chooseView=async name=>{
          const trigger=githubView();
          trigger.focus();pressKey(trigger,'ArrowDown');
          const option=await waitFor(()=>Array.from(document.querySelectorAll('[role="option"]')).find(item=>item.textContent.trim()===name),'Missing GitHub view '+name);
          option.focus();pressKey(option,'Enter');
          await waitFor(()=>trigger.textContent.trim()===name,'GitHub view did not switch');
        };
        accountChoice=true;
        await chooseView('My work');
        await waitFor(()=>document.body.textContent.includes('My work fixture'),'The account view did not load separately');
        if(repoItems().length)throw Error('The account view kept the previous project records');
        accountChoice=false;
        await chooseView('Project repository');
        await waitFor(()=>repoItems().length,'The live project view could not be reloaded');
        assertScope();
        if(scopedRequests!==2||document.body.textContent.includes('My work fixture'))throw Error('GitHub mixed project and account results');

        const picker=document.querySelector('button[aria-label="Active project"]');
        const activeProject=picker.textContent.trim();
        const switchProject=async name=>{
          picker.focus();pressKey(picker,'ArrowDown');
          const option=await waitFor(()=>Array.from(document.querySelectorAll('[role="option"]')).find(item=>item.textContent.trim()===name),'Missing project '+name);
          option.focus();pressKey(option,'Enter');
          await waitFor(()=>picker.textContent.trim()===name,'Project did not switch to '+name);
          document.querySelector('button[aria-label="Integrations"]').click();
        };
        await switchProject('Calendar fixture');
        const integrations=await waitFor(()=>document.querySelector('div[aria-label="Integrations"]'),'Integrations did not reopen without a project');
        await waitFor(()=>integrations.textContent.includes('Connected')&&integrations.textContent.includes('Open a project to see its GitHub repository.'),
          'GitHub did not offer an empty project view to the signed-in account');
        if(repoItems().length||document.querySelector('input[aria-label="Filter integration items"]'))
          throw Error('GitHub loaded account results without a project or an explicit choice');
        accountChoice=true;
        await chooseView('My work');
        await waitFor(()=>integrations.textContent.includes('My work fixture'),'My work was unavailable without an open project');
        accountChoice=false;
        await switchProject(activeProject);
        await waitFor(()=>repoItems().length,'Returning to the open project did not restore its GitHub view');
        assertScope();
        const beforeRefresh=scopedRequests;
        (await waitFor(()=>button('Refresh')&&!button('Refresh').disabled&&button('Refresh'),'The GitHub refresh action was unavailable')).click();
        await waitFor(()=>scopedRequests===beforeRefresh+1&&repoItems().length,'GitHub did not refresh the project repository');
        assertScope();
        (await waitFor(()=>button('Disconnect from Tiller'),'GitHub did not offer disconnect')).click();
        const reconnect=await waitFor(()=>button('Sign in with GitHub')&&!repoItems().length&&button('Sign in with GitHub'),
          'Disconnect did not clear GitHub records and return to the sign-in screen');
        reconnect.click();
        await waitFor(()=>repoItems().length,'GitHub did not reconnect with the existing CLI sign-in',300);
        assertScope();
      }finally{window.fetch=fetchBeforeGitHub;}
    } else {
      const response=await listProjectGitHub('sample-project');
      if(response.status!==400||!(await response.json()).error.includes('origin to a GitHub.com repository'))
        throw Error('A missing GitHub origin did not produce a targeted error');
    }
    window.ipc.postMessage('TRACE GitHub repository scope verified');
    for (const provider of ['Slack','Jira','Gmail','Calendar','Linear']) {
      tab(provider).dispatchEvent(new MouseEvent('mousedown', {bubbles:true, button:0}));
      await waitFor(() => button('Sign in with '+provider), provider+' pane did not load');
      if (document.querySelector('input[type=password]')) throw Error(provider+' still requests a local secret');
    }
    const theme = document.querySelector('.radix-themes');
    const colors = getComputedStyle(theme);
    if (theme.dataset.accentColor !== 'gray' || colors.getPropertyValue('--color-background').trim() !== '#161618' ||
        colors.getPropertyValue('--tiller-selection').trim() !== '#8cba9a') throw Error('Neutral dark theme or visible fern accent was not applied');
    const mark = document.querySelector('[data-tiller-accent-fill="brand"]');
    if (!mark || getComputedStyle(mark).backgroundColor !== 'rgb(140, 186, 154)') throw Error('The Tiller mark did not use the fern accent');
    button('Back to workspace').click();
    document.querySelector('button[aria-label="Open new chat tab"]').click();
    const send = await waitFor(() => document.querySelector('button[data-tiller-accent-fill="send"]:enabled'), 'The chat Send button was unavailable');
    if (getComputedStyle(send).backgroundColor !== 'rgb(140, 186, 154)') throw Error('The Send button did not use the fern accent');
    (await waitFor(()=>button('Context comparison fixture'),'The context fixture was unavailable')).click();
    (await waitFor(()=>[...document.querySelectorAll('[role="log"] button[aria-label="Inspect Pi context"]')].at(-1),
      'The replies did not expose their retained context')).click();
    (await waitFor(()=>button('Compare with previous turn'),'The reply offered no previous turn comparison')).click();
    const ruleChange=await waitFor(()=>[...document.querySelectorAll('[aria-label="Pi request comparison"] summary')]
      .find(item=>item.textContent==='Instruction text changed in AGENTS.md'),'An edited rule in the same file was not detected');
    ruleChange.click();
    if(!ruleChange.parentElement.open||!ruleChange.parentElement.textContent.includes('Original project instruction.')||
        !ruleChange.parentElement.textContent.includes('Updated project instruction.')) throw Error('The comparison omitted either rule version');
    document.querySelector('button[aria-label="Close pi request context"]').click();
    await waitFor(()=>!document.querySelector('button[aria-label="Close pi request context"]'),'Context inspector did not close');
    (await waitFor(()=>document.querySelector('button[aria-label="Session directory"]'),'No session directory control')).click();
    const directory=await waitFor(()=>document.querySelector('[role="main"] section[aria-label="Session directory"]'),
      'Session directory did not open after closing the inspector');
    const inboxTab=await waitFor(()=>directory.querySelector('[role="tab"][aria-label="Inbox"]'), 'The session directory had no inbox');
    inboxTab.focus();
    pressKey(inboxTab,'Enter');
    const sessionInbox=await waitFor(()=>document.querySelector('[aria-label="Session inbox"]'),'Session inbox did not open');
    const inboxRows=sessionInbox.querySelectorAll('summary');
    if(inboxRows.length!==1||!inboxRows[0].textContent.includes('What is on the delivered page?'))
      throw Error('The inbox did not consolidate the sender and recipient cards.');
    inboxRows[0].click();
    if(!sessionInbox.textContent.includes('The page has a heading.')||!sessionInbox.textContent.includes('Context comparison fixture → Browser output fixture'))
      throw Error('The inbox did not show the linked sessions and answer.');
    document.querySelector('button[aria-label="Close session directory"]').click();
    await waitFor(()=>!document.querySelector('button[aria-label="Close session directory"]'),'Session directory did not close');
    document.querySelector('button[aria-label="Close Context comparison fixture"]').click();
    window.ipc.postMessage('TRACE Pi context comparison and consolidated session inbox verified');
    (await waitFor(() => button('Message layout fixture'), 'The sample chat was unavailable')).click();
    const own = await waitFor(() => document.querySelector('[data-user-message]'), 'The user message did not have a separate bubble');
    const reply = own.closest('[role="log"]').querySelector('strong');
    if (!reply || reply.textContent !== 'README') throw Error('The assistant reply did not render Markdown');
    if (own.getBoundingClientRect().left <= reply.getBoundingClientRect().left + 40) throw Error('The user bubble was not aligned right of the Claude reply');
    if (getComputedStyle(own).backgroundColor === 'rgba(0, 0, 0, 0)') throw Error('The user bubble was not highlighted');
    files.click();
    (await waitFor(()=>fileRow('README.md'),'Project file was unavailable for attachment')).click();
    (await waitFor(()=>button('Add reference'),'File preview did not offer a reference')).click();
    await waitFor(()=>document.querySelector('pre[aria-label="Text sent to model"]')?.textContent.includes('Desktop Markdown'),'Reference preview did not show what would be sent');
    document.querySelector('[role="dialog"] [role="checkbox"]').click();
    const lineInput=label=>Array.from(document.querySelectorAll('[role="dialog"] label')).find(element=>element.textContent.trim()===label)?.querySelector('input');
    inputValue(await waitFor(()=>lineInput('Last line'),'The end line field was missing'),'3');
    inputValue(lineInput('First line'),'3');
    await waitFor(()=>document.querySelector('pre[aria-label="Text sent to model"]')?.textContent==='**Important** and `inline`.','Reference preview included text outside the selected line');
    (await waitFor(()=>button('Attach excerpt')&&!button('Attach excerpt').disabled&&button('Attach excerpt'),'Selected excerpt could not be attached')).click();
    (await waitFor(()=>button('README.md · 3–3'),'Selected range did not appear in the composer')).click();
    await waitFor(()=>lineInput('Last line')?.value==='3','Reopening the attachment lost its line range');
    button('Cancel').click();
    document.querySelector('button[aria-label="Remove attachment README.md · 3–3"]').click();
    const selectedEditor=await openEditor('README.md');
    selectedEditor.focus();
    const editKey=(key,options={})=>selectedEditor.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...options}));
    editKey('Home',{ctrlKey:true});
    editKey('ArrowDown');
    editKey('ArrowDown');
    editKey('l',{altKey:true});
    (await waitFor(()=>button('Attach selected lines')&&!button('Attach selected lines').disabled&&button('Attach selected lines'),'Editor selection could not be attached')).click();
    await waitFor(()=>lineInput('First line')?.value==='3'&&lineInput('Last line')?.value==='3','Selected editor line did not transfer to the preview');
    button('Cancel').click();
    document.querySelector('button[aria-label="Close editor README.md"]').click();
    document.querySelector('button[aria-label="Chats"]').click();
    const saveReply=await waitFor(()=>document.querySelector('button[aria-label="Save reply"]'),'The reply did not have a save action');
    saveReply.click();
    await waitFor(()=>document.querySelector('button[aria-label="Remove saved reply"]'),'The reply did not save');
    const savedRow=document.querySelector('#reply-sample-chat-1');
    const normalScroll=savedRow.scrollIntoView.bind(savedRow);
    let jumped=false;
    savedRow.scrollIntoView=(options)=>{jumped=options?.block==='center';normalScroll(options);};
    document.querySelector('button[aria-label="Saved replies"]').click();
    (await waitFor(()=>Array.from(document.querySelectorAll('[role="dialog"] button')).find(item=>item.textContent.includes('two nested folders')),'The saved reply was missing from the library')).click();
    await waitFor(()=>!document.querySelector('[role="dialog"]'),'Saved reply library did not close after opening a reply');
    await waitFor(()=>jumped,'Saved reply did not jump to the original message');
    const chatMenu = async (name, action) => {
      await waitFor(() => !document.querySelector('[role="dialog"],[role="menu"]'), 'A previous chat control stayed open');
      const actions = await waitFor(() => document.querySelector(`button[aria-label="Actions for ${name}"]`), 'The chat did not expose actions');
      actions.focus();
      actions.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:'ArrowDown'}));
      const entry = await waitFor(() => Array.from(document.querySelectorAll('[role="menuitem"]')).find(item => item.textContent.trim() === action), action+' missing');
      entry.click();
    };
    await chatMenu('Message layout fixture','Rename chat');
    const title = await waitFor(() => document.querySelector('input[aria-label="Chat name"]'), 'Rename dialog missing');
    inputValue(title,'Workspace review');
    button('Save name').click();
    const openChats = document.querySelector('[aria-label="Open chats"]');
    if(getComputedStyle(openChats).scrollbarWidth!=='none')throw Error('The chat strip still shows a horizontal scrollbar');
    const renamedTab=await waitFor(() => openChats.querySelector('[role="tab"][title="Workspace review"]'), 'Rename did not update the chat tab');
    const chatCount=openChats.querySelectorAll('[role="tab"]').length;
    document.querySelector('button[aria-label="Open new chat tab"]').click();
    const extraTab=await waitFor(()=>{
      const nodes=openChats.querySelectorAll('[role="tab"]');
      return nodes.length===chatCount+1&&nodes[nodes.length-1].getAttribute('aria-selected')==='true'&&nodes[nodes.length-1];
    },'Opening a chat did not add its tab');
    if(openChats.querySelectorAll('[role="tab"][tabindex="0"]').length!==1||extraTab.tabIndex!==0
      ||tabPanel(extraTab)?.getAttribute('aria-labelledby')!==extraTab.id)
      throw Error('Open chats must have one Tab stop and a labelled active panel');
    extraTab.focus();
    pressKey(extraTab,'ArrowLeft');
    if(document.activeElement!==renamedTab||extraTab.getAttribute('aria-selected')!=='true')
      throw Error('Left should focus the previous chat tab without switching chats');
    pressKey(renamedTab,' ');
    await waitFor(()=>renamedTab.getAttribute('aria-selected')==='true','Space did not activate the chat tab');
    openChats.style.maxWidth='145px';
    try{
      openChats.scrollLeft=0;
      pressKey(renamedTab,'End');
      if(document.activeElement!==extraTab)throw Error('End did not focus the last chat tab');
      const close=extraTab.parentElement.querySelector('button[aria-label^="Close "]');
      const strip=openChats.getBoundingClientRect();
      const tabBounds=extraTab.getBoundingClientRect();
      const closeBounds=close.getBoundingClientRect();
      if(closeBounds.left<tabBounds.right-1||closeBounds.right>strip.right+1
        ||Math.abs((closeBounds.top+closeBounds.bottom)-(tabBounds.top+tabBounds.bottom))>2)
        throw Error('The last chat tab close button was clipped or out of alignment');
    }finally{
      openChats.style.maxWidth='';
    }
    pressKey(extraTab,'Delete');
    await waitFor(()=>!extraTab.isConnected&&document.activeElement===renamedTab,'Closing a chat tab did not focus its neighbour');
    await chatMenu('Workspace review','Pin chat');
    const sample = async () => (await (await fetch('/api/state')).json()).chats.find(chat => chat.id==='sample-chat');
    for(let i=0;i<25&&!(await sample()).pinned;i++)await new Promise(resolve=>setTimeout(resolve,80));
    if(!(await sample()).pinned)throw Error('The pin was not saved');
    await chatMenu('Workspace review','Archive chat');
    await waitFor(()=>!Array.from(document.querySelectorAll('button')).some(element=>element.textContent.trim()==='Workspace review'&&!element.closest('#archived-chats')),'The archived chat remained in the active list');
    const archive=await waitFor(()=>document.querySelector('button[aria-controls="archived-chats"]'),'The visible archive section was missing');
    if(!archive.textContent.includes('Archived')||!archive.textContent.includes('1'))throw Error('The archive section did not show its count');
    await waitFor(()=>document.activeElement===archive,'Archiving did not focus the archive disclosure');
    archive.click();
    if(!button('New chat'))throw Error('Expanding Archived replaced the active history');
    (await waitFor(()=>button('Workspace review'),'The archived chat could not be reopened')).click();
    const restore = await waitFor(()=>button('Restore chat'),'The archived chat did not offer restoration');
    if(openChats.querySelector('[role="tab"][title="Workspace review"]'))throw Error('Reading archived history added an active tab');
    restore.focus();
    restore.click();
    await waitFor(()=>document.querySelector('textarea[aria-label="Chat message"]')&&openChats.querySelector('[role="tab"][title="Workspace review"][aria-selected="true"]'),'The restored chat could not be used');
    await waitFor(()=>document.activeElement===openChats.querySelector('[role="tab"][title="Workspace review"]'),'Restoring did not focus the reopened chat tab');
    document.querySelector('button[aria-label="Close Workspace review"]').click();
    await waitFor(()=>!openChats.querySelector('[role="tab"][title="Workspace review"]'),'The chat tab did not close');
    window.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'T',ctrlKey:true,shiftKey:true}));
    await waitFor(()=>openChats.querySelector('[role="tab"][title="Workspace review"][aria-selected="true"]'),'Reopen shortcut did not restore and select the tab');
    document.querySelector('textarea[aria-label="Chat message"]').dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'@'}));
    await waitFor(()=>document.querySelector('[role="dialog"] input[aria-label="Search files"]'),'The @ file picker did not open');
    (await waitFor(()=>Array.from(document.querySelectorAll('[role="dialog"] button')).find(element=>element.textContent.includes('README.md')),'The picker did not list README.md')).click();
    (await waitFor(()=>button('Attach excerpt')&&!button('Attach excerpt').disabled&&button('Attach excerpt'),'The picked file did not open its preview')).click();
    await waitFor(()=>document.querySelector('button[aria-label="Remove attachment README.md"]'),'The picked file did not attach to the chat');
    const composer = document.querySelector('textarea[aria-label="Chat message"]');
    await waitFor(()=>document.activeElement===composer,'Focus did not return to the composer');
    inputValue(composer,'An unsent draft');
    await waitFor(()=>{
      const drafts=JSON.parse(localStorage.getItem('tiller.drafts')||'{}');
      return drafts.text?.['sample-chat']==='An unsent draft'&&drafts.files?.['sample-chat']?.some(reference=>reference.path==='README.md'&&reference.version);
    },'The draft text and file reference were not saved together');
    let submissions = 0;
    composer.form.addEventListener('submit',(event)=>{event.preventDefault();event.stopImmediatePropagation();submissions++;},true);
    const shiftEnter = new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:'Enter',shiftKey:true});
    composer.dispatchEvent(shiftEnter);
    if(shiftEnter.defaultPrevented || submissions!==0)throw Error('Shift+Enter no longer inserts a standard newline');
    const composing = new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:'Enter',isComposing:true});
    composer.dispatchEvent(composing);
    if(composing.defaultPrevented || submissions!==0)throw Error('Enter interrupted IME composition');
    const enter = new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:'Enter'});
    composer.dispatchEvent(enter);
    if(!enter.defaultPrevented || submissions!==1)throw Error('Enter did not submit the composer exactly once');
    const original=document.querySelector('#reply-sample-chat-2');
    let userSearchJumped=false;
    const originalScroll=original.scrollIntoView.bind(original);
    original.scrollIntoView=options=>{userSearchJumped=true;originalScroll(options);};
    document.querySelector('button[aria-label="Search chats across projects"]').click();
    const chatSearch=await waitFor(()=>document.querySelector('input[aria-label="Search all chats"]'),'Workspace search did not open');
    inputValue(chatSearch,'Original-only follow-up');
    (await waitFor(()=>Array.from(document.querySelectorAll('[role="dialog"] button')).find(element=>element.textContent.includes('Original-only follow-up.')),'Workspace search did not index message text')).click();
    await waitFor(()=>userSearchJumped&&!document.querySelector('[role="dialog"]'),'Workspace search did not jump to the matching user message');
    document.querySelector('button[aria-label="Files"]').click();
    (await waitFor(()=>document.querySelector('button[aria-label="Search in files"]'),'The Files sidebar did not expose content search')).click();
    const fileSearch=await waitFor(()=>document.querySelector('input[aria-label="Search file contents"]'),'File content search did not open');
    inputValue(fileSearch,'assert.equal');
    button('Search').click();
    (await waitFor(()=>Array.from(document.querySelectorAll('[role="dialog"] button')).find(element=>element.textContent.includes('math.test.mjs:4')),'File search did not return the correct line')).click();
    await waitFor(()=>document.querySelector('mark[aria-label="Matched line 4"]')?.textContent.includes('assert.equal'),'The file search result did not select the matching line');
    document.querySelector('button[aria-label="Close file preview"]').click();
    (await waitFor(()=>button('Review plan'),'The chat did not return after closing the file')).click();
    await waitFor(()=>runTab('Run'),'The run inspector did not open');
    await verifyPaneDrag('Resize inspector','inspector','width',-42,'inspectWidth');
    window.ipc.postMessage('TRACE inspector drag and saved width verified');
    selectRunTab('Run');
    await waitFor(()=>document.querySelector('[aria-label="Run activity"]')?.textContent.includes('math.mjs'),'Compact activity did not show the file Pi read');
    const evidencePanel=document.querySelector('[aria-label="Run evidence"]');
    if(!evidencePanel?.textContent.includes('No timing recorded'))throw Error('The legacy fixture showed invented timing.');
    (await waitFor(()=>button('Export evidence'),'Run inspector did not offer a native export')).click();
    await waitFor(()=>evidencePanel.textContent.includes('Run evidence saved.'),'Run evidence was not saved from the native picker.',200);
    const activity=document.querySelector('[aria-label="Run activity"]');
    if(activity.textContent.includes('19 ms'))throw Error('Verbose details appeared with the switch off');
    activity.querySelector('[role="switch"]').click();
    await waitFor(()=>activity.textContent.includes('19 ms')&&activity.textContent.includes('From line 1')&&activity.textContent.includes('Pi · GPT'),'Verbose activity did not show outcome, model, timing and file range');
    await waitFor(()=>JSON.parse(localStorage.getItem('tiller.layout')||'{}').verboseRun===true,'Verbose preference did not persist');
    activity.querySelector('[role="switch"]').click();
    selectRunTab('Plan');
    (await waitFor(()=>button('Review and approve'),'The Plan did not open for review')).click();
    const approved = await waitFor(()=>document.querySelector('textarea[aria-label="Approved plan"]'),'The approval editor did not open');
    if(!approved.value.includes('Update only math.mjs'))throw Error('The proposed plan was not preserved');
    const editedPlan=approved.value+' Keep this change small.';
    inputValue(approved,editedPlan);
    if(window.verifyPlanBuild&&!window.verifySkipChecks){
      button('Approve and build').click();
      await waitFor(()=>!document.querySelector('[role="dialog"]'),'The approved build did not start');
      let build;
      for(let attempt=0;attempt<90;attempt++){
        const workspace=await (await fetch('/api/state')).json();
        build=workspace.runs.find(run=>run.source_plan==='sample-plan');
        if(build?.status==='Ready to apply'||build?.status==='Blocked')break;
        await new Promise(resolve=>setTimeout(resolve,1000));
      }
      const expectedVerification=window.verifySkipChecks?'Verification skipped.':'Checks passed.';
      if(build?.status!=='Ready to apply'||build.plan!==editedPlan||!build.checks.includes(expectedVerification))throw Error('Linked GPT build did not record the expected verification result');
      const again=await fetch('/api/runs/sample-plan/approve',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({plan:editedPlan,model:'GPT'})});
      if((await again.json()).runId!==build.id)throw Error('Retrying approval started a second build');
    } else {
      button('Cancel').click();
      const workspace=await (await fetch('/api/state')).json();
      if(workspace.runs.some(run=>run.source_plan==='sample-plan'))throw Error('Editing the plan started a build without approval');
    }
    await waitFor(()=>!document.querySelector('[role="dialog"]'),'Plan dialog did not close');
    button('New run').click();
    const directTask=await waitFor(()=>document.querySelector('textarea[aria-label="Run task"]'),'The project did not expose a direct run dialog');
    const revision=await waitFor(()=>{
      const revision=document.querySelector('[aria-label="Current project branch"]')?.textContent.split(' · ')[1];
      return revision?.length===8&&revision;
    },'The project run dialog did not show its Git revision');
    inputValue(directTask,'Read math.mjs, then fix double(value) so it returns twice the input. Leave the tests unchanged.');
    const choose=async (label,value)=>{
      const trigger=document.querySelector(`[role="dialog"] [aria-label="${label}"]`);
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:'ArrowDown'}));
      const option=await waitFor(()=>Array.from(document.querySelectorAll('[role="option"]')).find(option=>option.textContent.trim()===value),`Missing ${label} option ${value}`);
      option.focus();
      option.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:'Enter'}));
      await waitFor(()=>trigger.textContent.includes(value),`Could not select ${value} for ${label}`);
    };
    if(window.verifyPlanBuild&&window.verifySkipChecks){
      await choose('Run model','GPT');
      await choose('Model reviewer','Claude');
      button('Start project run').click();
      await waitFor(()=>!document.querySelector('[role="dialog"]'),'The project run did not start');
      let run;
      for(let attempt=0;attempt<125;attempt++){
        const workspace=await (await fetch('/api/state')).json();
        run=workspace.runs.find(entry=>entry.events.includes('Task started directly from the project.'));
        if(run?.status==='Ready to apply'||run?.status==='Blocked')break;
        await new Promise(resolve=>setTimeout(resolve,1000));
      }
      if(run?.status!=='Ready to apply'||run.model!=='Claude'||run.model_review!=='Passed'||!run.checks.includes('No project check command')||
        !run.events.some(event=>event.includes('Switched from GPT to Claude for review')))throw Error('Direct GPT build did not complete with Claude model review and skipped tests. '+(run?.events.at(-1)||''));
      if(!Object.values(run.tool_activity||{}).some(entry=>entry.model==='GPT'&&entry.tool==='read'&&entry.path==='math.mjs'&&entry.failed===false))throw Error('Live Pi run did not record the file it read');
      const buildContext=run.context_usage?.find(entry=>entry.provider==='openai-codex');
      const reviewContext=run.context_usage?.find(entry=>entry.provider==='claude-code-cli');
      if(!buildContext?.context_tokens||!buildContext.context_window||!reviewContext?.context_tokens||!reviewContext.context_window||
        buildContext.resumed||!reviewContext.resumed)throw Error('The model handoff did not record distinct window sizes and session continuity');
      if(buildContext.stage!=='Build'||reviewContext.stage!=='Review'||!buildContext.turn_usage?.output)throw Error('The run did not separate stages and reported token usage');
      selectRunTab('Context');
      await waitFor(()=>document.querySelector('[aria-label="Context usage"]')?.textContent.includes(reviewContext.model),'The Run Context tab did not display review usage');
      const earlier=await waitFor(()=>Array.from(document.querySelectorAll('summary')).find(node=>node.textContent.includes('Earlier model turns')),'Earlier model usage was not accessible');
      earlier.click();
      await waitFor(()=>Array.from(document.querySelectorAll('[aria-label="Context usage"]')).some(node=>node.textContent.includes(buildContext.model)),'The Context tab did not retain the GPT measurement');
      if(!run.base_revision?.startsWith(revision))throw Error('The run did not retain the Git revision shown in its setup');
      const endpoint='/api/projects/sample-project/files?path=math.mjs';
      const before=await (await fetch(endpoint)).json();
      if(!before.text.includes('=> value;'))throw Error('The run changed the working project before confirmation');
      const handoff=await waitFor(()=>Array.from(document.querySelectorAll('[aria-label="Run handoff"]')).find(node=>node.textContent.includes('math.mjs')),'The finished chat did not show its generated file');
      if(!handoff.textContent.includes('Agent working folder')||!handoff.textContent.includes('Proposed change'))throw Error('The output card did not describe the working project proposal');
      const info=await (await fetch(`/api/runs/${run.id}/handoff`)).json();
      if(info.cwd!==window.testProject||info.project!==window.testProject||info.checkout_available||info.outputs[0]?.matches_project!==false)throw Error('Reported output location did not match the working project');
      const follow=await fetch(`/api/chats/${run.chat_id}/messages`,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({text:'Where is it? Name the file, the destination folder, and tell me how to apply the proposal.',chat_model:'Claude',run_model:'Claude',auto:false,manual:false})});
      if(!follow.ok)throw Error('The linked chat did not accept a follow-up');
      let found=false;
      for(let attempt=0;attempt<120&&!found;attempt++){
        const current=await (await fetch('/api/state')).json();
        const chat=current.chats.find(entry=>entry.id===run.chat_id);
        const reply=chat.messages.at(-1);
        found=!chat.busy&&reply.speaker==='Claude'&&reply.text.includes('math.mjs')&&reply.text.toLowerCase().includes('apply');
        if(!found)await new Promise(resolve=>setTimeout(resolve,500));
      }
      if(!found)throw Error('The linked Claude turn did not locate the run output');
      const turnState=await (await fetch('/api/state')).json();
      const linkedReply=turnState.chats.find(entry=>entry.id===run.chat_id).messages.at(-1);
      if(!linkedReply.context_usage?.context_tokens||!linkedReply.context_usage.context_window)throw Error('The linked reply did not save its context measurement');
      document.querySelector('button[aria-label="Chat context usage"]').click();
      await waitFor(()=>Array.from(document.querySelectorAll('[aria-label="Context usage"]')).some(node=>node.textContent.includes(linkedReply.context_usage.model)&&node.textContent.includes('Fresh Pi session')),'The chat meter did not show a fresh measured session');
      document.querySelector('button[aria-label="Chat context usage"]').click();
      if((await (await fetch(endpoint)).json()).text!==before.text)throw Error('A read-only follow-up changed the working project');
      const stale=await fetch(`/api/runs/${run.id}/changes`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({reviewed:{'math.mjs':'stale version'}})});
      if(stale.status!==409||(await (await fetch(endpoint)).json()).text!==before.text)throw Error('The project accepted an unreviewed patch');
      selectRunTab('Changes');
      const changes=await waitFor(()=>document.querySelector('[aria-label="Run changes"]'),'The finished run did not expose its changes');
      (await waitFor(()=>Array.from(changes.querySelectorAll('button')).find(node=>node.textContent.trim()==='math.mjs'),'The changed file was not available for review')).click();
      (await waitFor(()=>changes.querySelector('[role="checkbox"][aria-label="Select math.mjs"]:not([disabled])'),'The diff could not be reviewed and selected')).click();
      (await waitFor(()=>button('Apply selected files (1)'),'The file was not selected')).click();
      (await waitFor(()=>button('Apply to project'),'Applying the selection did not require confirmation')).click();
      await waitFor(()=>Array.from(document.querySelectorAll('[role="status"]')).some(node=>node.textContent.includes('Applied 1 file')),'The selected patch did not apply');
      if((await (await fetch(endpoint)).json()).text===before.text)throw Error('Applying the run did not update the working project');
      const appliedInfo=await (await fetch(`/api/runs/${run.id}/handoff`)).json();
      if(appliedInfo.outputs[0]?.matches_project!==true)throw Error('The handoff did not identify the applied output');
      const diff=await (await fetch(`/api/runs/${run.id}/changes?path=math.mjs`)).json();
      const again=await fetch(`/api/runs/${run.id}/changes`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({reviewed:{'math.mjs':diff.version}})});
      if(!again.ok||(await again.json()).status!=='Completed')throw Error('Reapplying a verified patch should be idempotent');
      console.log('Direct project run completed: GPT build, Claude review passed, automated tests skipped.');
      document.querySelector('button[aria-label="Chats"]').click();
      (await waitFor(()=>button('Workspace review'),'Could not return to the original chat')).click();
    } else {
      button('Cancel').click();
    }
    await waitFor(()=>!document.querySelector('[role="dialog"]'),'The project run dialog did not close');
    (await waitFor(()=>document.querySelector('button[aria-label="Branch from reply"]'),'The reply did not have a branch action')).click();
    await waitFor(()=>openChats.querySelector('[role="tab"][title="Branch · Workspace review"][aria-selected="true"]'),'The branch tab did not open');
    const branchLog=document.querySelector('[role="log"]');
    if(!branchLog.textContent.includes('two nested folders')||branchLog.textContent.includes('Original-only follow-up.'))throw Error('Branch carried the wrong transcript');
    const snapshot=await (await fetch('/api/state')).json();
    const branch=snapshot.chats.find(chat=>chat.branch?.chat_id==='sample-chat');
    if(!branch?.branch.needs_seed||branch.messages.length!==2||!snapshot.chats.find(chat=>chat.id==='sample-chat').messages[1].saved)throw Error('Branch and saved reply were not independent');
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    window.ipc.postMessage('SNAPSHOT');
    document.querySelector('button[aria-label="Open source reply"]').click();
    await waitFor(()=>openChats.querySelector('[role="tab"][title="Workspace review"][aria-selected="true"]')&&document.querySelector('[role="log"]').textContent.includes('Original-only follow-up.'),'The branch could not jump back to its source conversation');
    if(window.verifyStream){
      const response=await fetch('/api/chats/sample-chat/messages',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({text:'Write a Markdown numbered list of 100 different foods, one full sentence per item. Begin immediately with the list.',chat_model:'GPT',run_model:'GPT',auto:false,manual:false}),
      });
      if(!response.ok)throw Error('The ordinary chat turn did not start');
      const progress=()=>document.querySelector('[aria-label="Reply in progress"]');
      let partial;
      for(let attempt=0;attempt<90&&!partial;attempt++){
        partial=progress();
        if(!partial)await new Promise(resolve=>setTimeout(resolve,500));
      }
      if(!partial)throw Error('The native chat never displayed an in-progress Markdown reply');
      await waitFor(()=>progress()?.querySelector('ol'),'The partial reply did not render a Markdown list');
      const viewport=document.querySelector('[role="log"]').parentElement;
      await waitFor(()=>progress()&&viewport.scrollHeight>viewport.clientHeight+100,'The partial reply did not grow enough to test scrolling');
      viewport.scrollTop=0;
      viewport.dispatchEvent(new Event('scroll'));
      const size=progress().textContent.length;
      await waitFor(()=>progress()?.textContent.length>size,'The partial reply did not keep streaming');
      if(viewport.scrollTop>10)throw Error('The chat moved away from the reader’s scroll position');
      let finished=false;
      for(let attempt=0;attempt<90&&!finished;attempt++){
        const chat=await sample();
        finished=!chat.busy&&chat.messages.at(-1)?.speaker==='GPT';
        if(!finished)await new Promise(resolve=>setTimeout(resolve,500));
      }
      if(!finished)throw Error('The Pi partial reply did not become a saved final message');
      await waitFor(()=>!progress()&&document.querySelector('[role="log"] ol'),'The saved Markdown did not replace its partial reply');
      console.log('A live GPT reply streamed in Markdown and preserved the reader’s scroll position.');
      const longPrompt='List 60 different trees using Markdown, with one sentence per tree. Start the list immediately.';
      const queuedPrompt='Reply with exactly READY_END.';
      const start=await fetch('/api/chats/sample-chat/messages',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({text:longPrompt,chat_model:'GPT',run_model:'GPT',auto:false,manual:false}),
      });
      if(!start.ok)throw Error('The reply to stop did not start');
      await waitFor(()=>button('Stop reply'),'The live reply did not expose Stop');
      const currentComposer=document.querySelector('textarea[aria-label="Chat message"]');
      inputValue(currentComposer,queuedPrompt);
      currentComposer.form.requestSubmit();
      await waitFor(()=>document.querySelector('button[aria-label="Remove queued message"]'),'The follow-up did not enter the queue');
      const queuedInfo=await waitFor(()=>JSON.parse(localStorage.getItem('tiller.drafts')||'{}').queue?.['sample-chat'],'The queued follow-up was not saved');
      button('Stop reply').click();
      await waitFor(()=>document.body.textContent.includes('Queue held')&&button('Send queued instead'),'Stopping did not hold the pending follow-up');
      (await waitFor(()=>button('Retry reply'),'Stopping did not make the prompt retryable')).click();
      await waitFor(()=>button('Stop reply'),'Retry did not start a fresh reply');
      let completedQueue=false;
      for(let attempt=0;attempt<120&&!completedQueue;attempt++){
        const chat=await sample();
        const userTexts=chat.messages.filter(message=>message.speaker==='You').map(message=>message.text);
        completedQueue=!chat.busy&&userTexts.filter(text=>text===longPrompt).length===1&&
          userTexts.filter(text=>text===queuedPrompt).length===1&&chat.messages.at(-1).text.trim()==='READY_END'&&
          chat.messages.some(message=>message.text==='Reply stopped.');
        if(!completedQueue)await new Promise(resolve=>setTimeout(resolve,500));
      }
      if(!completedQueue)throw Error('Stop, Retry, and the queued follow-up did not settle in order');
      await waitFor(()=>!document.querySelector('button[aria-label="Remove queued message"]'),'The sent follow-up remained queued');
      const replay=await fetch('/api/chats/sample-chat/messages',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(queuedInfo)});
      if(!queuedInfo.request_id||!replay.ok||(await sample()).messages.filter(message=>message.text===queuedPrompt).length!==1)throw Error('A queued submission was duplicated after a retry');
    }
    if(window.verifyDelivery){
      const projectFile=async name=>fetch('/api/projects/sample-project/files?path='+encodeURIComponent(name));
      const waitRun=async (task,expected)=>{
        for(let attempt=0;attempt<135;attempt++){
          const state=await (await fetch('/api/state')).json();
          const found=state.runs.find(entry=>entry.goal===task);
          if(found?.status===expected)return found;
          if(found?.status==='Blocked')throw Error('Delivery blocked: '+found.events.at(-1));
          await new Promise(resolve=>setTimeout(resolve,750));
        }
        throw Error('The run did not reach '+expected);
      };
      const create=async (name,automatic=false)=>{
        const task='Create '+name+' at this repository root as an HTML page with <h1>Hello, World!</h1>. Only create this file.';
        button('New run').click();
        inputValue(await waitFor(()=>document.querySelector('textarea[aria-label="Run task"]'),'Project run dialog did not open'),task);
        if(automatic)await choose('Edit delivery','Apply edits automatically');
        button('Start project run').click();
        await waitFor(()=>!document.querySelector('[role="dialog"]'),'The Hello World run did not start');
        return task;
      };
      const manualTask=await create('hello-world.html');
      const pending=await waitRun(manualTask,'Ready to apply');
      if((await projectFile('hello-world.html')).ok||pending.verified_files?.length)throw Error('Review edits wrote the working project before approval');
      const findCard=()=>Array.from(document.querySelectorAll('[aria-label="Run handoff"]')).find(node=>node.textContent.includes('hello-world.html')&&node.textContent.includes(window.testProject));
      const firstCard=await waitFor(findCard,'The chat did not show the file and the working destination');
      if(!firstCard.textContent.includes('Proposed change'))throw Error('Review did not show the file as a proposal');
      Array.from(firstCard.querySelectorAll('button')).find(node=>node.textContent.trim()==='Request revision').click();
      inputValue(await waitFor(()=>document.querySelector('textarea[aria-label="Review feedback"]'),'Review feedback did not open'),
        'Keep the existing Hello World heading and set the HTML title to Tiller Verified.');
      button('Send revision').click();
      await waitFor(()=>!document.querySelector('[role="dialog"]'),'The revision request was not accepted');
      const revised=await waitRun(manualTask,'Ready to apply');
      if(revised.id!==pending.id)throw Error('Review feedback left the original run');
      const revisedFile=await (await fetch(`/api/runs/${revised.id}/changes?path=hello-world.html`)).json();
      if(!revisedFile.patch?.includes('<title>Tiller Verified</title>')||(await projectFile('hello-world.html')).ok)throw Error('The requested revision did not update the proposed patch');
      const card=await waitFor(findCard,'The revised delivery card did not return');
      Array.from(card.querySelectorAll('button')).find(node=>node.textContent.trim()==='Apply to project').click();
      await waitFor(()=>document.querySelector('[role="dialog"]')?.textContent.includes(window.testProject),'Apply dialog did not confirm the target');
      button('Apply and verify').click();
      const manualDone=await waitRun(manualTask,'Completed');
      const verifyPage=async (run,name)=>{
        const page=await (await projectFile(name)).json();
        if(!run.verified_files?.includes(name)||!page.text?.includes('<h1>Hello, World!</h1>'))throw Error('Completed without verifying '+name+' in the project');
      };
      await verifyPage(manualDone,'hello-world.html');
      await checkHtmlOutput('hello-world.html', 'Working project', 'Tiller Verified');
      const automaticTask=await create('automatic-hello-world.html',true);
      await verifyPage(await waitRun(automaticTask,'Completed'),'automatic-hello-world.html');
      const command=await fetch('/api/projects/sample-project/terminal',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({command:'cat hello-world.html'})});
      const output=await command.json();
      if(!output.success||!output.output.includes('<h1>Hello, World!</h1>'))throw Error('Project terminal did not start in the working project');
      if(window.verifyTerminal){
        const desktopTerminal=async run_id=>fetch('/api/desktop/open-terminal',{
          method:'POST',headers:{'Content-Type':'application/json','x-tiller-desktop':'open-terminal'},
          body:JSON.stringify({project_id:'sample-project',run_id}),
        });
        const projectShell=await desktopTerminal(undefined);
        if(!projectShell.ok||(await projectShell.json()).cwd!==window.testProject)throw Error('Native terminal selected the wrong project folder');
        const checkoutShell=await desktopTerminal(manualDone.id);
        if(!checkoutShell.ok||(await checkoutShell.json()).cwd!==window.testProject)throw Error('Native terminal selected the wrong working project');
      }
      document.querySelector('button[aria-label="Chats"]').click();
      (await waitFor(()=>button('Workspace review'),'Could not return to the original chat after delivery')).click();
    }
    document.querySelector('button[aria-label="Manage projects"]').click();
    const projectName=await waitFor(()=>document.querySelector('input[aria-label="Project name"]'),'Project management did not open');
    inputValue(projectName,'Fixture renamed');
    (await waitFor(()=>button('Rename project')&&!button('Rename project').disabled&&button('Rename project'),'The project name could not be edited')).click();
    await waitFor(()=>document.querySelector('input[aria-label="Project name"]')?.value==='Fixture renamed'&&button('Fixture renamed'),'The project rename did not persist');
    await choose('Simultaneous runs','1');
    const projectSettings=await (await fetch('/api/state')).json();
    if(projectSettings.projects.find(project=>project.id==='sample-project')?.run_limit!==1)
      throw Error('The simultaneous run limit did not persist from the project editor.');
    button('Archive project').click();
    (await waitFor(()=>button('Confirm archive'),'An archive confirmation was missing')).click();
    const restoreProject=await waitFor(()=>button('Restore Fixture renamed'),'The archived project was not restorable');
    const archivedProject=await (await fetch('/api/state')).json();
    if(archivedProject.chats.find(chat=>chat.id==='sample-chat')?.project_id!=='sample-project')throw Error('Project archiving detached the chat history');
    restoreProject.click();
    await waitFor(()=>!button('Restore Fixture renamed')&&button('Fixture renamed'),'Restoring did not return the project to the picker');
    document.querySelector('[aria-label="Close manage projects"]').click();
    await waitFor(()=>!document.querySelector('[role="dialog"]'),'Project manager did not close');
    button('Connections').click();
    (await waitFor(()=>button('Check setup'),'Workspace checks were missing from Connections')).click();
    await waitFor(()=>document.querySelector('[aria-label="Workspace readiness"]')?.textContent.includes('PiReady'),'Workspace readiness did not detect bundled Pi');
    document.querySelector('[aria-label="Close subscription connections"]').click();
    const projectPicker=document.querySelector('[aria-label="Active project"]');
    projectPicker.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'Enter'}));
    const projectOption=await waitFor(()=>Array.from(document.querySelectorAll('[role="option"]')).find(item=>item.textContent.includes('Fixture renamed')),'Could not select the restored project');
    projectOption.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'Enter'}));
    await waitFor(()=>projectPicker.textContent.includes('Fixture renamed'),'Restored project was not opened');
    document.querySelector('button[aria-label="Connectors"]').click();
    await waitFor(()=>document.querySelector('nav[aria-label="MCP servers"] button'),
      'MCP management did not expose a dedicated server list');
    (await waitFor(()=>document.querySelector('[aria-label="Set up Slack MCP"]'),'Slack was missing from the connector directory')).click();
    await waitFor(()=>document.querySelector('[aria-label="Server preset"]')?.textContent==='Slack'&&[...document.querySelectorAll('input')].some(e=>e.value==='https://mcp.slack.com/mcp'),'The visible Slack preset did not populate the official server');
    const serverButton=name=>document.querySelector(`nav[aria-label="MCP servers"] button[aria-label="${name}"]`);
    const connectorLabel=name=>Array.from(document.querySelectorAll('div[aria-label="Connectors"] label')).find(label=>label.textContent.trim().startsWith(name));
    const choosePreset=async name=>{
      const trigger=await waitFor(()=>document.querySelector('[aria-label="Connectors"] [aria-label="Server preset"]'),'MCP server presets were unavailable');
      trigger.focus();
      pressKey(trigger,'ArrowDown');
      const option=await waitFor(()=>Array.from(document.querySelectorAll('[role="option"]')).find(item=>item.textContent.trim()===name),'Missing MCP preset '+name);
      option.focus();
      pressKey(option,'Enter');
      await waitFor(()=>trigger.textContent.trim()===name,'Could not select MCP preset '+name);
    };
    await choosePreset('Slack');
    const slackClient=await waitFor(()=>connectorLabel('Client ID')?.querySelector('input'),'Slack did not show its registered client ID field');
    if(!slackClient.required||!button('Add server').disabled||!button('Add and sign in').disabled)
      throw Error('Slack could be added from its preset without a registered client ID');
    inputValue(slackClient,'fixture-public-client');
    const slackCallback=connectorLabel('Registered callback URL').querySelector('input');
    if(!slackCallback.required||!button('Add server').disabled)throw Error('Slack did not require its registered callback');
    inputValue(slackCallback,'http://localhost:8765/callback');
    if(button('Add server').disabled)throw Error('Slack preset rejected its public client settings');
    await choosePreset('Notion');
    if(connectorLabel('Client ID').querySelector('input').value||connectorLabel('Registered callback URL').querySelector('input').value
      ||connectorLabel('Server URL').querySelector('input').value!=='https://mcp.notion.com/mcp')
      throw Error('Switching presets did not replace the URL and clear the prior OAuth client');
    const scopeInput=await waitFor(()=>connectorLabel('OAuth scopes')?.querySelector('input'),'The connector form did not offer OAuth scopes');
    scopeInput.closest('details').querySelector('summary').click();
    inputValue(scopeInput,'notes:read   pages:read');
    button('Add server').click();
    (await waitFor(()=>serverButton('notion'),'Notion preset could not be saved')).click();
    const presets=await (await fetch('/api/connectors')).json();
    if(presets.servers.notion?.url!=='https://mcp.notion.com/mcp'||presets.servers.notion?.oauth?.scope!=='notes:read pages:read'
      ||presets.servers.notion?.oauth?.clientId
      ||presets.sign_in.notion||Object.values(presets.projects).some(project=>project.notion))
      throw Error('Saving scopes changed sign-in or grants, lost the scopes, or required a client ID');
    await waitFor(()=>document.querySelector('[aria-label="Requested OAuth scopes"]')?.textContent.includes('notes:read pages:read'),
      'The saved server did not show its requested OAuth scopes');
    (await waitFor(()=>button('Remove server'),'Saved preset did not offer removal')).click();
    (await waitFor(()=>button('Remove'),'Preset removal had no confirmation')).click();
    await waitFor(()=>!serverButton('notion'),'Removing a saved preset did not clear it');
    button('Add MCP server').click();
    await choosePreset('Atlassian');
    if(connectorLabel('OAuth scopes').querySelector('input').value)throw Error('A new connector inherited the prior scopes');
    const originalFetch=window.fetch;
    let signInRequests=0;
    window.fetch=async(input,init)=>{
      const url=new URL(typeof input==='string'?input:input.url,location.href);
      if(url.pathname==='/api/connectors/server/atlassian'&&JSON.parse(init?.body||'{}').action==='login'){
        const saved=await (await originalFetch('/api/connectors')).json();
        if(saved.servers.atlassian?.url!=='https://mcp.atlassian.com/v2/mcp'
          ||Object.values(saved.projects).some(project=>project.atlassian))
          throw Error('Sign-in started before storing the server with no project grants');
        signInRequests++;
        return new Response(JSON.stringify({pending:true}),{headers:{'content-type':'application/json'}});
      }
      return originalFetch(input,init);
    };
    try{
      button('Add and sign in').click();
      await waitFor(()=>signInRequests===1&&button('Remove server')&&!button('Remove server').disabled,'Add and sign in did not request browser OAuth for the saved server');
    }finally{
      window.fetch=originalFetch;
    }
    button('Remove server').click();
    (await waitFor(()=>button('Remove'),'Atlassian preset removal had no confirmation')).click();
    await waitFor(()=>!serverButton('atlassian'),'Removing the Atlassian preset did not clear it');
    window.ipc.postMessage('TRACE MCP presets, saved grants and sign-in dispatch verified');
    if(window.verifyRouting){
      button('Add MCP server').click();
      inputValue(await waitFor(()=>connectorLabel('Server name')?.querySelector('input'),'MCP server form did not open'),'cancel-fixture');
      inputValue(connectorLabel('Server URL').querySelector('input'),'https://example.invalid/mcp');
      button('Add and sign in').click();
      for(let attempt=0;attempt<2;attempt++){
        const cancel=await waitFor(()=>button('Cancel sign-in'),'Pending connector sign-in could not be cancelled');
        await new Promise(resolve=>setTimeout(resolve,300));
        cancel.click();
        await waitFor(()=>document.querySelector('[aria-label="Connectors"] [role="status"]')?.textContent.includes('Sign-in cancelled.'),
          'Tiller did not confirm that the connector sign-in stopped');
        const retry=await waitFor(()=>button('Sign in with browser')&&!button('Sign in with browser').disabled&&button('Sign in with browser'),
          'Connector sign-in did not become retryable');
        if(!attempt)retry.click();
      }
      button('Remove server').click();
      (await waitFor(()=>button('Remove'),'Cancelled connector removal had no confirmation')).click();
      await waitFor(()=>!serverButton('cancel-fixture'),'The cancelled connector could not be removed');
      window.ipc.postMessage('TRACE connector browser sign-in cancellation and retry verified');
    }
    button('Add MCP server').click();
    const serverName=await waitFor(()=>connectorLabel('Server name')?.querySelector('input'),'MCP server name field did not open');
    inputValue(serverName,'fixture');
    const transport=document.querySelector('div[aria-label="Connectors"] [aria-label="Transport"]');
    transport.focus();
    transport.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:'ArrowDown'}));
    const local=await waitFor(()=>Array.from(document.querySelectorAll('[role="option"]')).find(option=>option.textContent.trim()==='Local executable'),'Local MCP transport was unavailable');
    local.focus();
    local.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:'Enter'}));
    const executable=await waitFor(()=>connectorLabel('Executable')?.querySelector('input'),'Local executable field did not open');
    inputValue(executable,window.mcpNode);
    inputValue(connectorLabel('Arguments, one per line').querySelector('textarea'),window.mcpArgs.join('\n'));
    inputValue(connectorLabel('Read-only files').querySelector('textarea'),window.mcpArgs[0]);
    if(!button('Add server').disabled)throw Error('Local connector was addable without explicit trust.');
    connectorLabel('I trust this executable').querySelector('[role="checkbox"]').click();
    (await waitFor(()=>button('Add server')?.disabled===false&&button('Add server'),'Trusted MCP server could not be added')).click();
    (await waitFor(()=>serverButton('fixture'),'Saved MCP server did not appear')).click();
    (await waitFor(()=>{const b=button('Check connection');return b&&!b.disabled&&b;},'The connector offered no connection check')).click();
    const sendTool = await waitFor(()=>{
      const hub=document.querySelector('div[aria-label="Connectors"]');
      const problem=hub?.querySelector('[role="alert"]');
      if(problem)throw Error(problem.textContent);
      if(hub?.textContent.includes('failed'))throw Error('Connector probe failed: '+hub.textContent);
      return Array.from(hub?.querySelectorAll('label')||[]).find(item=>item.textContent.trim()==='send_message');
    },'Pi did not discover the stdio tool',450);
    const serverList = document.querySelector('nav[aria-label="MCP servers"]');
    if(!serverList.querySelector('[aria-current="true"]')?.textContent.includes('fixture'))
      throw Error('The server list did not identify the selected server');
    const permissions = document.querySelector('section[aria-label="Project tool access"]');
    if(!permissions?.contains(sendTool)||!permissions.textContent.includes('0 of 2 tools enabled'))
      throw Error('The connector details did not summarize the current project grants');
    const toolFilter = permissions.querySelector('input[aria-label="Filter tools"]');
    inputValue(toolFilter,'does-not-match');
    await waitFor(()=>permissions.textContent.includes('No matching tools'),'The connector tool filter did not narrow results');
    inputValue(toolFilter,'');
    await waitFor(()=>Array.from(permissions.querySelectorAll('label')).some(label=>label.textContent.trim()==='send_message'),
      'Clearing the tool filter did not restore discovered tools');
    const restoredTool=Array.from(permissions.querySelectorAll('label')).find(label=>label.textContent.trim()==='send_message');
    restoredTool.querySelector('[role="checkbox"]').click();
    const disabledTool = restoredTool.parentElement.querySelector('label button[aria-checked=false]');
    if(!disabledTool)throw Error('The other connector tool did not default to off.');
    let configured=false;
    for(let i=0;i<40&&!configured;i++){
      const catalog=await (await fetch('/api/connectors')).json();
      configured=JSON.stringify(catalog.projects['sample-project']?.fixture)==='["send_message"]';
      if(!configured)await new Promise(resolve=>setTimeout(resolve,150));
    }
    if(!configured)throw Error('The project tool allowance was not saved.');
    await waitFor(()=>permissions.textContent.includes('1 of 2 tools enabled'),'The connector grant count did not update');
    window.fetch=async(input,init)=>{
      if(input==='/api/connectors/server/fixture'&&JSON.parse(init?.body||'{}').action==='inspect')
        return Response.json({error:'Connection check timed out'},{status:504});
      return originalFetch(input,init);
    };
    try{
      button('Check connection').click();
      const connection=document.querySelector('section[aria-label="Connection"]');
      await waitFor(()=>connection.querySelector('[role="alert"]')?.textContent==='Connection check timed out'
        &&serverButton('fixture').textContent.includes('Needs attention'),
        'A failed recheck did not clear the previous connected status');
    }finally{
      window.fetch=originalFetch;
    }
    button('Check connection').click();
    await waitFor(()=>serverButton('fixture').textContent.includes('Connected')&&permissions.textContent.includes('1 of 2 tools enabled'),
      'Retry did not recover the connection and retain the project grant');
    const longName='long-server-name-to-test-the-directory-width';
    const savedLongName=await fetch('/api/connectors',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({name:longName,type:'http',url:'https://example.invalid/mcp'})});
    if(!savedLongName.ok)throw Error('Could not create the long MCP directory fixture');
    const longRow=await waitFor(()=>serverButton(longName),'The server directory did not update');
    const directoryViewport=longRow.closest('.rt-ScrollAreaViewport');
    if(directoryViewport.scrollWidth>directoryViewport.clientWidth+1)
      throw Error('A long connector name forced the server list to scroll horizontally');
    const longRowStatus=document.getElementById(longRow.getAttribute('aria-describedby'));
    if(longRowStatus.getBoundingClientRect().bottom>longRow.getBoundingClientRect().bottom)
      throw Error('A long connector name pushed its status out of the row');
    const connectors=serverList.closest('[aria-label="Connectors"]');
    const detail=permissions.closest('.tiller-mcp-detail');
    connectors.style.inlineSize='22rem';
    try{
      await waitFor(()=>detail.getBoundingClientRect().top>=serverList.getBoundingClientRect().bottom-1
        &&detail.getBoundingClientRect().width>0&&detail.getBoundingClientRect().width<=connectors.getBoundingClientRect().width,
        'MCP management did not reflow in a narrow workspace');
    }finally{
      connectors.style.inlineSize='';
    }
    const removedLongName=await fetch('/api/connectors/server/'+longName,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action:'remove'})});
    if(!removedLongName.ok)throw Error('Could not remove the long MCP directory fixture');
    window.ipc.postMessage('TRACE MCP directory, connection retry, narrow layout and tool access verified');
    button('Back to chat').click();
    document.querySelector('button[aria-label="Chats"]').click();
    const chatButton=await waitFor(()=>button('Workspace review')||button('Message layout fixture'),'Project chat not available for MCP test');
    chatButton.click();
    const statusSelector='[role="status"][aria-live="off"][data-connector-approval-status]';
    const approvalStatus=await waitFor(()=>document.querySelector(statusSelector),
      'Desktop approval status was not configured for native speech');
    if(approvalStatus.textContent)throw Error('A connector approval was announced in an idle chat');
    const announcementPath='/api/desktop/announce-connector-approval';
    const deniedAnnouncement=await fetch(announcementPath,{method:'POST',body:'{}'});
    if(deniedAnnouncement.status!==403)throw Error('The announcement route accepted an unmarked request');
    const suppliedAnnouncement=await fetch(announcementPath,{method:'POST',
      headers:{'x-tiller-desktop':'announce-connector-approval'},body:'{"text":"custom message"}'});
    if(suppliedAnnouncement.status!==400)throw Error('The announcement route accepted arbitrary text');
    if(window.managedMcp){
      (await waitFor(()=>button('New chat'),'New chat action unavailable')).click();
      const id=await waitFor(()=>{
        const tab=document.querySelector('[aria-label="Open chats"] [aria-selected="true"]');
        return /^tiller-chat-tab-[a-f0-9-]{36}$/.test(tab?.id)&&tab.id.slice('tiller-chat-tab-'.length);
      },'A managed session was not selected');
      for(const [allow,message] of [[false,'denied-garden'],[true,'approved-garden']]){
        const result=await fetch('/api/chats/'+id+'/messages',{method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({text:'Call the local test connector mcp__fixture__send_message exactly once with message "'+message+'". Report its result and stop, including after a denial.',chat_model:'GPT',run_model:'GPT',mode:'Build',delivery:'direct',auto:true,manual:false})});
        if(!result.ok)throw Error('Managed prompt failed: '+await result.text());
        const card=await waitFor(()=>[...document.querySelectorAll('[aria-label="Connector approvals"] article')].find(e=>e.querySelector('pre')?.textContent.includes(message)),'Managed Pi did not request the exact connector action',700);
        [...card.querySelectorAll('button')].find(b=>b.textContent.trim()===(allow?'Allow once':'Deny')).click();
        let verified=false;
        for(let i=0;i<650&&!verified;i++){
          const view=await (await fetch('/api/v1/projects/sample-project/sessions/'+id)).json();
          const app=await (await fetch('/api/state')).json();
          verified=!app.chats.find(c=>c.id===id).busy&&view.entries.some(e=>e.role==='toolResult'&&e.tool==='mcp__fixture__send_message'&&(allow?e.text.includes('RECEIPT-'+message):e.text.toLowerCase().includes('denied')));
          if(!verified)await new Promise(r=>setTimeout(r,100));
        }
        if(!verified)throw Error('Managed Pi did not retain its connector decision: '+message);
      }
      window.ipc.postMessage('TRACE Managed Pi connector denial and approval verified in native history');
      window.ipc.postMessage('PASS');return;
    }
    if(window.mcpModel){
      const invoke=async (message,allow)=>{
        let status=document.querySelector(statusSelector);
        const composer=await waitFor(()=>document.querySelector('textarea[aria-label="Chat message"]'),'The chat composer is missing');
        composer.focus();
        const pendingInputs=()=>document.querySelector('[aria-label="Connector approvals"] pre');
        let spokenRequests=0;
        let speechResponse;
        let batchAnnouncements=0;
        let showConcurrentApprovals=false;
        const originalHasFocus=document.hasFocus;
        if(!allow)document.hasFocus=()=>false;
        window.fetch=async(input,init)=>{
          const response=await originalFetch(input,init);
          if(input===announcementPath){
            speechResponse=response.status;
            if(!response.ok)throw Error('The desktop could not deliver the native approval announcement');
            spokenRequests++;
            if(init.body==='{"multiple":true}')batchAnnouncements++;
          }
          if(showConcurrentApprovals&&input==='/api/connectors/approvals'){
            const snapshot=await response.json();
            const pending=snapshot.approvals.find(entry=>entry.request.input.message===message);
            if(pending){
              const other=['batch-fixture-a','batch-fixture-b'].map(nonce=>({
                ...pending,request:{...pending.request,nonce,input:{message:nonce}},
              }));
              return new Response(JSON.stringify({approvals:[...snapshot.approvals,...other]}),{headers:{'content-type':'application/json'}});
            }
            return new Response(JSON.stringify(snapshot),{headers:{'content-type':'application/json'}});
          }
          return response;
        };
        try{
          const turn=await fetch('/api/chats/sample-chat/messages',{method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({text:'Use the Pi tool mcp__fixture__send_message with {"message":"'+message+'"}. Call it exactly once, then quote its reply or say it was blocked. This is a test of a disposable local connector.',chat_model:window.mcpModel,run_model:window.mcpModel,auto:false,manual:false})});
          if(!turn.ok)throw Error('Connector chat turn was rejected.');
          await waitFor(()=>pendingInputs()?.textContent.includes(message),'Model did not request approval for '+message,650);
          if(!allow){
            if(spokenRequests!==0)throw Error('An approval interrupted another window');
            document.hasFocus=originalHasFocus;
            window.ipc.postMessage('FOCUS_WEBVIEW');
            await waitFor(()=>document.hasFocus(),'The test window did not regain native keyboard focus');
            window.dispatchEvent(new Event('focus'));
          }
          await waitFor(()=>spokenRequests===1,'Pending approval did not send a native notification').catch(error=>{
            throw Error(error.message+' (focused='+document.hasFocus()+', HTTP='+String(speechResponse)+', live='+status?.getAttribute('aria-live')+', visible='+status?.textContent+')');
          });
          if(document.activeElement!==composer)throw Error('The pending approval moved focus');
          await new Promise(resolve=>setTimeout(resolve,1000));
          if(spokenRequests!==1)throw Error('Repeated polls sent multiple notifications for the same approval');
          if(!allow){
            document.querySelector('button[aria-label="Connectors"]').click();
            await waitFor(()=>!status.isConnected,'Leaving chat did not unmount the approval panel');
            (await waitFor(()=>button('Back to chat'),'Could not return to the pending approval')).click();
            await waitFor(()=>pendingInputs()?.textContent.includes(message),'Pending approval did not return with its chat');
            status=document.querySelector(statusSelector);
            await new Promise(resolve=>setTimeout(resolve,1000));
            if(spokenRequests!==1)throw Error('Reopening the chat repeated speech for the same approval');
            showConcurrentApprovals=true;
            await waitFor(()=>batchAnnouncements===1,'Simultaneous approvals did not send a plural notification');
            showConcurrentApprovals=false;
            await waitFor(()=>!document.querySelector('[aria-label="Connector approvals"]').textContent.includes('batch-fixture'),
              'The disposable concurrent approvals did not clear');
            if(spokenRequests!==2)throw Error('The simultaneous approval batch was repeated');
          }
        }finally{
          window.fetch=originalFetch;
          document.hasFocus=originalHasFocus;
        }
        if(!status?.textContent.includes('waiting for approval')||!status.isConnected)
          throw Error('The pending action did not update the existing live region');
        const inputs=document.querySelector('[aria-label="Connector approvals"] pre[aria-label="Connector action inputs"]');
        inputs?.focus();
        if(!inputs||document.activeElement!==inputs||inputs.tabIndex!==0)throw Error('The connector inputs have no keyboard scroll target');
        const requestCard=inputs.closest('article');
        if(!requestCard||!requestCard.textContent.includes('Chat · Connector approval')
          ||!requestCard.textContent.includes('fixture / send_message'))
          throw Error('The chat approval did not identify the actual connector and tool');
        const approvalSnapshot=await (await originalFetch('/api/connectors/approvals')).json();
        const requestInput=approvalSnapshot.approvals.find(entry=>entry.request.input.message===message)?.request.input;
        if(inputs.textContent!==JSON.stringify(requestInput,null,2))
          throw Error('The approval card did not display the complete request inputs');
        if(allow){
          const allowOnce=button('Allow once');
          allowOnce.focus();
          allowOnce.click();
          await waitFor(()=>!status.textContent,'The announcement did not clear after approval');
          if(document.activeElement!==composer)throw Error('The approval did not return keyboard focus to the composer');
        }else{
          const snapshot=await (await originalFetch('/api/connectors/approvals')).json();
          const pending=snapshot.approvals.find(entry=>entry.request.input.message===message);
          const initialAnnouncement=status.firstChild;
          let replaceRequest=true;
          let releaseStale;
          let sendDenial;
          const responseFor=approvals=>new Response(JSON.stringify({approvals}),{headers:{'content-type':'application/json'}});
          window.fetch=(input,init)=>{
            if(input!=='/api/connectors/approvals')return originalFetch(input,init);
            if(replaceRequest)return Promise.resolve(responseFor([{
              ...pending,request:{...pending.request,nonce:'replacement-fixture',input:{message:'replacement-fixture'}},
            }]));
            return Promise.resolve(responseFor([pending]));
          };
          try{
            await waitFor(()=>pendingInputs()?.textContent.includes('replacement-fixture'),'The replacement approval did not arrive');
            if(status.firstChild===initialAnnouncement)throw Error('A new approval with the same count did not refresh the live region');
            replaceRequest=false;
            await waitFor(()=>pendingInputs()?.textContent.includes(message),'The real approval did not return');
            window.fetch=(input,init)=>{
              if(input==='/api/connectors/approvals'){
                if(!releaseStale)return new Promise(resolve=>{releaseStale=()=>resolve(responseFor([pending]));});
                return Promise.resolve(responseFor([]));
              }
              if(input==='/api/connectors/approvals/'+encodeURIComponent(pending.id)){
                // Hold the fixture's denial until the UI has handled the delayed read. This keeps
                // the chat busy so an idle-state transition cannot hide a resurfacing card.
                sendDenial=()=>originalFetch(input,init);
                return Promise.resolve(new Response('{}',{headers:{'content-type':'application/json'}}));
              }
              return originalFetch(input,init);
            };
            await waitFor(()=>releaseStale,'No approval poll overlapped the decision');
            button('Deny').click();
            await waitFor(()=>!status.textContent,'The announcement did not clear after denial');
            releaseStale();
            await new Promise(resolve=>setTimeout(resolve,200));
            if(status.textContent||pendingInputs())throw Error('A stale poll brought back the decided approval');
          }finally{
            window.fetch=originalFetch;
            releaseStale?.();
            if(sendDenial&&!(await sendDenial()).ok)throw Error('The fixture denial could not be saved');
          }
        }
        let reply;
        for(let i=0;i<210&&!reply;i++){
          const chat=(await (await fetch('/api/state')).json()).chats.find(entry=>entry.id==='sample-chat');
          if(!chat.busy)reply=chat.messages.at(-1)?.text;
          else await new Promise(resolve=>setTimeout(resolve,400));
        }
        if(!reply || (allow&&!reply.includes('RECEIPT-'+message)))throw Error('Pi did not return the connector receipt: '+reply);
      };
      await invoke('tiller-denied',false);
      await invoke('tiller-allowed',true);
      window.ipc.postMessage('TRACE native connector speech sent once per request after focus');
      window.ipc.postMessage('TRACE connector approval focus, replacement and delayed poll verified');
      if(window.mcpModel==='GPT'){
        const runRequest=(path,data)=>fetch('/api/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
        const limit=await runRequest('projects/sample-project',{action:'run_limit',limit:1});
        if(!limit.ok||(await limit.json()).projects.find(project=>project.id==='sample-project')?.run_limit!==1)
          throw Error('Could not set a one-worker project limit.');
        const task='Use Pi tool mcp__fixture__send_message once with {"message":"tiller-run"}. After approval, write the returned RECEIPT text to connector-proof.txt in the checkout.';
        button('New run').click();
        inputValue(await waitFor(()=>document.querySelector('textarea[aria-label="Run task"]'),'Run form did not open for connector test'),task);
        await choose('Run model','GPT');
        button('Start project run').click();
        const approval=await waitFor(()=>document.querySelector('[aria-label="Connector approvals"] pre')?.textContent.includes('tiller-run')&&button('Allow once'),'The build run did not show its connector approval in chat',650);
        if(!approval.closest('article')?.textContent.includes('Build run · Connector approval'))
          throw Error('The run approval did not identify its origin');
        const queued = await runRequest('projects/sample-project/runs',{
          task:'Review how to improve the example double function. Write a short read-only plan.',model:'GPT',mode:'Plan',
        });
        if(!queued.ok)throw Error('A second project run could not enter the queue.');
        const {runId:waitingId}=await queued.json();
        const readRun=async id=>(await (await fetch('/api/state')).json()).runs.find(entry=>entry.id===id);
        if((await readRun(waitingId)).status!=='Queued')throw Error('The second run exceeded the project worker limit.');
        (await waitFor(()=>document.querySelector('button[aria-label="Open run queue"]'),'Run queue did not open from the Runs sidebar')).click();
        await waitFor(()=>{
          const totals=document.querySelector('[aria-label="Run queue totals"]');
          const rows=document.querySelector('[aria-label="Runs across projects"]');
          return totals?.textContent.includes('1 active')&&totals.textContent.includes('1 queued')&&rows?.textContent.includes('Review how to improve');
        },'The queue overview did not display active and waiting work.');
        document.querySelector('button[aria-label="Close run queue"]').click();
        approval.click();
        let run;
        for(let i=0;i<125;i++){
          run=(await (await fetch('/api/state')).json()).runs.find(entry=>entry.goal===task);
          if(run?.status==='Ready to apply'||run?.status==='Blocked')break;
          await new Promise(resolve=>setTimeout(resolve,500));
        }
        if(run?.status!=='Ready to apply')throw Error('The connector run did not produce verified output: '+run?.events.at(-1));
        (await waitFor(()=>button('Apply to project'),'The connector run did not offer to apply its output')).click();
        (await waitFor(()=>button('Apply and verify'),'The connector run did not show its apply confirmation')).click();
        let applied=false;
        for(let i=0;i<60&&!applied;i++){
          const file=await fetch('/api/projects/sample-project/files?path=connector-proof.txt');
          applied=file.ok&&(await file.json()).text.includes('RECEIPT-tiller-run');
          if(!applied)await new Promise(resolve=>setTimeout(resolve,350));
        }
        if(!applied)throw Error('The connector receipt was not applied to the working project.');
        const record=await (await fetch('/api/runs/'+run.id+'/evidence')).json();
        for(const phase of ['queued','preparing','model','output','delivery']){
          const span=record.timing?.spans.find(entry=>entry.phase===phase);
          if(!span||span.end!=='completed'||span.ended_at_ms<span.started_at_ms)throw Error('Missing or invalid measured '+phase+' phase.');
        }
        if(record.changes?.verified_files[0]!=='connector-proof.txt'||!record.changes.patch.includes('RECEIPT-tiller-run'))
          throw Error('Run evidence did not include the verified change and patch.');

        let next;
        for(let i=0;i<110;i++){
          next=await readRun(waitingId);
          if(next.status==='Completed'||next.status==='Blocked')break;
          await new Promise(resolve=>setTimeout(resolve,500));
        }
        if(next?.status!=='Completed')throw Error('The waiting run did not start and complete after the worker released its slot.');
      }
    }
    if(window.mcpModel==='GPT'){
      const apiPost=(path,data)=>fetch('/api/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
      const chat = await (await apiPost('chats',{project_id:'sample-project'})).json();
      const path='next.md';
      const query=new URLSearchParams({path,start_line:'1',end_line:'1'});
      const preview=async()=>await (await fetch('/api/projects/sample-project/reference?'+query)).json();
      const rewrite=async text=>{
        const current=await readEditor(path);
        if(!(await apiPost('projects/sample-project/editor',{path,version:current.version,text})).ok)throw Error('Could not update the reference fixture');
      };
      const requestWith=version=>apiPost('chats/'+chat.id+'/messages',{
        text:'Repeat the single line in the attached text excerpt verbatim. Reply with that line only and use no tools.',
        chat_model:'GPT',run_model:'GPT',auto:false,manual:false,
        references:[{path,start_line:1,end_line:1,version}],
      });
      const stale=await preview();
      const captured='Tiller reference payload 794103';
      await rewrite(captured);
      const rejected=await requestWith(stale.version);
      if(rejected.ok||!(await rejected.json()).error.includes('changed'))throw Error('A stale text preview was accepted.');
      const current=await preview();
      if(current.text!==captured||!(await requestWith(current.version)).ok)throw Error('The reviewed text could not be sent.');
      await rewrite('Replacement after accepted reference');
      let complete;
      for(let i=0;i<180&&!complete;i++){
        const state=(await (await fetch('/api/state')).json()).chats.find(entry=>entry.id===chat.id);
        if(!state.busy)complete=state;
        else await new Promise(resolve=>setTimeout(resolve,500));
      }
      if(!complete?.messages[0].reference_context?.includes(captured)||
         complete.messages.at(-1).speaker!=='GPT'||!complete.messages.at(-1).text.includes(captured))
        throw Error('GPT did not receive the accepted text snapshot.');
    }
    if(window.mcpModel){
      const history=async query=>await (await fetch('/api/connectors/history?'+query)).json();
      const projectHistory=(await history('project=sample-project')).history;
      const chatHistory=(await history('project=sample-project&chat=sample-chat')).history;
      if(projectHistory.length!==(window.mcpModel==='GPT'?3:2)||chatHistory.length!==2)throw Error('Connector history did not separate this chat from other project runs.');
      if(!chatHistory.some(entry=>entry.allow&&entry.outcome==='reported_success')||
         !chatHistory.some(entry=>!entry.allow&&entry.outcome===null))throw Error('Connector history did not distinguish approval, denial, and the reported result.');
      if(JSON.stringify(projectHistory).includes('tiller-allowed')||JSON.stringify(projectHistory).includes('tiller-denied'))throw Error('Connector history leaked call arguments.');
      document.querySelector('button[aria-label="Chats"]').click();
      (await waitFor(()=>button('Workspace review')||button('Message layout fixture'),'Could not find the finished chat for approval history')).click();
      (await waitFor(()=>document.querySelector('button[aria-label="Connector approval history"]'),'Chat did not offer connector approval history')).click();
      const decisions=await waitFor(()=>document.querySelector('[aria-label="Recorded connector decisions"]'),'No completed approval history was visible');
      if(!decisions.textContent.includes('Allowed once')||!decisions.textContent.includes('Denied')||!decisions.textContent.includes('Pi reported tool success'))
        throw Error('The displayed history omitted decision or result status.');
      document.querySelector('button[aria-label="Close approval history"]').click();
    }
    if(!window.mcpModel){
      document.querySelector('button[aria-label="Runs"]').click();
      (await waitFor(()=>document.querySelector('button[aria-label="Open run queue"]'),'Run queue control missing')).click();
      await waitFor(()=>document.querySelector('[aria-label="Run queue totals"]')?.textContent.includes('0 queued'),'Empty run queue did not render');
      const switchQueueTab=async label=>{
        const tab=await waitFor(()=>document.querySelector(`[role="dialog"] [role="tab"][aria-label="${label}"]`),'Missing queue view '+label);
        tab.focus();
        pressKey(tab,'Enter');
        await waitFor(()=>tab.getAttribute('aria-selected')==='true','Could not open queue view '+label);
      };
      await switchQueueTab('Needs attention');
      if(!window.verifyPlanBuild)await waitFor(()=>button('Review plan'),'Pending plan was missing from the attention view');
      await switchQueueTab('Results');
      const filter=await waitFor(()=>document.querySelector('input[aria-label="Filter runs in queue"]'),'No run queue filter');
      inputValue(filter,'rendered-hello.html');
      await waitFor(()=>document.querySelector('[aria-label="Runs across projects"]')?.textContent.includes('rendered-hello.html'),'Completed artifact was missing from filtered results');
      button('Open result').click();
      await waitFor(()=>!document.querySelector('[role="dialog"]'),'Opening a result did not close the queue');
      await waitFor(()=>document.querySelector('[aria-label="Run details"]')?.textContent.includes('Create an HTML page')||
        document.querySelector('[aria-label="Run handoff"]')?.textContent.includes('rendered-hello.html'),'The result did not open its run');
      window.ipc.postMessage('TRACE run queue attention, result filter, and artifact handoff verified');
    }
    document.querySelector('button[aria-label="Chats"]').click();
    (await waitFor(()=>button('Browser output fixture'),'The HTML fixture chat was unavailable')).click();
    await checkHtmlOutput('rendered-hello.html', 'Working project', 'Rendered Hello', rendered => {
      if (rendered.querySelector('script, img, iframe, base, form, meta[http-equiv="refresh"], [href], [onclick]'))
        throw Error('The HTML preview retained executable or navigable content.');
      if (rendered.defaultView.getComputedStyle(rendered.querySelector('h1')).color !== 'rgb(12, 34, 56)')
        throw Error('The browser preview did not apply the page’s inline style.');
    });
    (await waitFor(() => button('Manage checkout'), 'The run handoff offered no checkout storage controls')).click();
    const checkoutDialog = await waitFor(() => document.querySelector('[aria-label="Checkout storage"]'), 'Checkout storage did not open');
    const checkoutStatus = () => checkoutDialog.querySelector('[aria-label="Checkout storage status"]')?.textContent;
    await waitFor(() => checkoutStatus()?.includes('In run folder') && checkoutDialog.textContent.includes('/runs/sample-html') &&
      /\d (?:B|KiB|MiB|GiB)/.test(checkoutDialog.textContent), 'Live checkout location or size was unavailable');
    const outputUrl = '/api/projects/sample-project/files?path=rendered-hello.html';
    const readCheckout = () => fetch(outputUrl+'&run_id=sample-html');
    const before = (await (await readCheckout()).json()).text;
    button('Preserve checkout').click();
    await waitFor(() => checkoutStatus()?.includes('Preserved'), 'The checkout was not preserved');
    if ((await readCheckout()).ok) throw Error('Preserved checkout remained at the active run path');
    button('Restore checkout').click();
    await waitFor(() => checkoutStatus()?.includes('In run folder'), 'The checkout was not restored');
    if ((await (await readCheckout()).json()).text !== before) throw Error('Restoring changed the run output');
    button('Preserve checkout').click();
    await waitFor(() => checkoutStatus()?.includes('Preserved'), 'The checkout was not preserved before cleanup');
    button('Delete checkout').click();
    await waitFor(() => button('Permanently delete checkout'), 'Checkout cleanup was not explicit');
    button('Permanently delete checkout').click();
    await waitFor(() => checkoutStatus()?.includes('Checkout unavailable'), 'Checkout cleanup did not finish');
    if ((await readCheckout()).ok || (await (await fetch(outputUrl)).json()).text !== before)
      throw Error('Checkout cleanup affected the delivered project file');
    document.querySelector('button[aria-label="Close manage run checkout"]').click();
    const retainedHandoff = () => Array.from(document.querySelectorAll('[aria-label="Run handoff"]'))
      .find(card => card.textContent.includes('rendered-hello.html') && card.textContent.includes('Open in working project'));
    await waitFor(retainedHandoff, 'The delivered file link disappeared when the checkout was removed');
    {
      if (!document.querySelector('[aria-label="Terminal dock"]')) {
        document.querySelector('button[aria-label="Toggle terminal dock"]').click();
      }
      (await waitFor(() => document.querySelector('[role="tab"][aria-label="Interactive shell"]'), 'The terminal dock offered no interactive shell'))
        .dispatchEvent(new KeyboardEvent('keydown', {bubbles:true,key:'Enter'}));
      const sessionStrip=()=>document.querySelector('[aria-label="Terminal sessions"]');
      const activeSession=()=>sessionStrip()?.querySelector('[role="tab"][aria-selected="true"]');
      const activeShell=()=>document.querySelector('[aria-label="Interactive shell session"] .xterm');
      const shellText=()=>activeShell()?.querySelector('.xterm-rows')?.textContent || '';
      const paste = (command, enter=true) => {
        const data = new DataTransfer();
        data.setData('text/plain', command);
        const input = activeShell().querySelector('textarea');
        input.dispatchEvent(new ClipboardEvent('paste', {bubbles:true,cancelable:true,clipboardData:data}));
        if(enter)input.dispatchEvent(new KeyboardEvent('keydown', {bubbles:true,cancelable:true,key:'Enter',code:'Enter',keyCode:13}));
      };
      const newTerminal=async()=>{
        (await waitFor(()=>button('New terminal')&&!button('New terminal').disabled&&button('New terminal'),
          'The dock did not offer a new terminal')).click();
        return await waitFor(()=>activeShell()?.querySelector('textarea')&&shellText().includes('$ ')&&activeSession(),
          'The new terminal did not attach to its shell');
      };
      const firstTab=await waitFor(()=>activeShell()?.querySelector('textarea')&&shellText().includes('$ ')&&activeSession(),
        'Opening the dock did not reconnect to its initial terminal');
      const firstName=firstTab.textContent.trim();
      const workingFolder=()=>document.querySelector('[aria-label="Terminal working folder"]')?.textContent.trim();
      if(workingFolder()!==window.testProject)throw Error('The working folder was not shown for the new terminal');
      const terminalInput=activeShell().querySelector('textarea');
      terminalInput.focus();
      focusPane(true);
      if(!paneFocused('workspace'))throw Error('Shift+F6 did not leave the xterm keyboard input');
      paste("pwd; printf '%s%s\\n' 'first-' 'session-only'");
      await waitFor(()=>shellText().includes('first-session-only'),'The interactive terminal did not accept input');
      const shellRequest = (data, guarded = true) => fetch('/api/desktop/shell', {method:'POST',
        headers:{'Content-Type':'application/json',...(guarded ? {'x-tiller-desktop':'shell'} : {})},body:JSON.stringify(data)});
      const projectTarget = {project_id:'sample-project'};
      const projectTabs = async ()=> (await (await shellRequest({action:'list',project_id:'sample-project'})).json()).tabs;
      if ((await shellRequest({action:'attach',target:projectTarget}, false)).status !== 403)
        throw Error('The native terminal protocol accepted an unguarded request');
      const [firstShell]=await projectTabs();
      button('New terminal').click();
      const secondTab=await waitFor(()=>{
        const selected=activeSession();
        return selected?.id!==firstTab.id&&selected&&shellText().includes('$ ')&&selected;
      }, 'A second terminal did not open in its own tab');
      const secondName=secondTab.textContent.trim();
      if(firstName===secondName||shellText().includes('first-session-only')||workingFolder()!==window.testProject)
        throw Error('The named terminals shared output or did not start in the working project');
      paste("printf '%s%s\\n' 'second-' 'session-only'");
      await waitFor(()=>shellText().includes('second-session-only'),'The second terminal did not accept input');
      const closeDock=()=>document.querySelector('button[aria-label="Close terminal"]');
      const dock=document.querySelector('[aria-label="Terminal dock"]');
      dock.style.maxWidth='230px';
      try{
        const commands=dock.querySelector('[role="tab"][aria-label="Read-only commands"]');
        const interactive=document.querySelector('[role="tab"][aria-label="Interactive shell"]');
        pressKey(commands,'Enter');
        await waitFor(()=>commands.getAttribute('aria-selected')==='true','Could not switch the narrow dock to Commands');
        const bounds=dock.getBoundingClientRect(), close=closeDock().getBoundingClientRect();
        if(close.left<bounds.left||close.right>bounds.right+1)throw Error('The terminal close button was outside a narrow dock');
        terminalToggle.click();
        await waitFor(()=>interactive.getAttribute('aria-selected')==='true','The terminal toolbar did not return from read-only commands to the interactive shell');
      }finally{dock.style.maxWidth='';}
      closeDock().click();
      await waitFor(()=>!document.querySelector('[aria-label="Terminal dock"]'),'Terminal dock did not hide');
      terminalToggle.click();
      await waitFor(()=>activeSession()?.id===secondTab.id&&shellText().includes('second-session-only'),
        'The selected terminal and its scrollback did not return with the dock');
      document.querySelector('button[aria-label="Reconnect terminal"]').click();
      await waitFor(()=>shellText().includes('second-session-only'),'Reconnect did not restore the selected shell');
      if (!(await projectTabs()).some(tab=>tab.id===firstShell.id))throw Error('Reopening the dock replaced a live shell');

      const registerFixture=await fetch('/api/projects',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({path:window.testTerminalProject})});
      if(!registerFixture.ok)throw Error('Could not register the second terminal project');
      const pickProject=async name=>{
        const picker=document.querySelector('[aria-label="Active project"]');
        picker.focus();
        pressKey(picker,'ArrowDown');
        const option=await waitFor(()=>Array.from(document.querySelectorAll('[role="option"]')).find(item=>item.textContent.trim()===name),
          'Missing terminal project '+name);
        option.focus();
        pressKey(option,'Enter');
        await waitFor(()=>picker.textContent.includes(name),'Could not switch to '+name);
      };
      const originalProject=document.querySelector('[aria-label="Active project"]').textContent.trim();
      await pickProject('terminal-fixture');
      const otherTab=await waitFor(()=>activeSession()&&workingFolder()===window.testTerminalProject&&shellText().includes('$ ')&&activeSession(),
        'Switching projects did not open a shell in the new project');
      if(otherTab.id===firstTab.id||otherTab.id===secondTab.id||shellText().includes('session-only'))
        throw Error('Switching projects exposed another project’s terminal');
      if(workingFolder()!==window.testTerminalProject)throw Error('New terminal used the previous project after switching');
      sessionStrip().querySelector('button[aria-label="Close '+otherTab.textContent.trim()+'"]').click();
      await waitFor(()=>!activeSession(),'Closing the other project terminal did not remove its tab');
      await pickProject(originalProject);
      await waitFor(()=>activeSession()?.id===secondTab.id&&shellText().includes('second-session-only'),
        'The earlier project did not reconnect to its selected terminal');
      (await waitFor(()=>button('Browser output fixture'),'Could not return to the browser output chat')).click();
      document.getElementById(firstTab.id).click();
      await waitFor(()=>shellText().includes('first-session-only')&&!shellText().includes('second-session-only'),
        'Returning to the first terminal did not restore its own output');

      const rows=async tag=>{
        paste(`printf '%s%s ' 'terminal-size-' '${tag}'; stty size`);
        return await waitFor(()=>shellText().match(new RegExp(`terminal-size-${tag} (\\d+) (\\d+)`)),
          'The shell did not report its PTY geometry');
      };
      const beforeSize=await rows('before');
      await verifyPaneDrag('Resize terminal dock','terminal','height',-48,'consoleHeight');
      await new Promise(resolve=>setTimeout(resolve,250));
      const afterSize=await rows('after');
      if(Number(afterSize[1])<=Number(beforeSize[1]))throw Error('The live shell did not receive the dock resize');
      paste(`printf '%s%s\\n' 'original-' 'shell-screen'; python3 -c 'import curses; curses.wrapper(lambda s: (s.addstr("TILLER-"+"FULLSCREEN"),s.refresh(),s.getch()))'`);
      await waitFor(()=>shellText().includes('TILLER-FULLSCREEN')&&!shellText().includes('original-shell-screen'),
        'A full-screen terminal program did not enter the alternate screen');
      paste('q',false);
      await waitFor(()=>!shellText().includes('TILLER-FULLSCREEN')&&shellText().includes('original-shell-screen'),
        'The terminal did not return to the original screen after exiting a full-screen program');
      for(const name of [firstName,secondName]){
        sessionStrip().querySelector('button[aria-label="Close '+name+'"]').click();
        await waitFor(()=>!sessionStrip().querySelector('button[aria-label="Close '+name+'"]'),'Closing a terminal did not remove its tab');
      }
      await newTerminal();
      const historyInput=activeShell().querySelector('textarea');
      historyInput.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:'ArrowUp',code:'ArrowUp',keyCode:38}));
      await waitFor(()=>shellText().includes('curses.wrapper'),'The new terminal did not recall private Bash history');
      sessionStrip().querySelector('button[aria-label="Close '+activeSession().textContent.trim()+'"]').click();
      await waitFor(()=>!activeSession(),'Closing the last session did not restore an empty dock');

      const openSystemTerminal=async cwd=>{
        if(!window.verifyTerminal)return;
        const fetchBeforeOpen=window.fetch;
        let launch;
        window.fetch=async(input,init)=>{
          const response=await fetchBeforeOpen(input,init);
          if(input==='/api/desktop/open-terminal')launch={status:response.status,body:await response.clone().json()};
          return response;
        };
        try{
          document.querySelector('button[aria-label="Open in system terminal"]').click();
          await waitFor(()=>launch,'The system terminal did not respond');
          if(launch.status!==200||launch.body.cwd!==cwd)throw Error('The system terminal opened in the wrong folder');
        }finally{window.fetch=fetchBeforeOpen;}
      };
      await newTerminal();
      await openSystemTerminal(window.testProject);
      const projectTabName=activeSession().textContent.trim();
      sessionStrip().querySelector('button[aria-label="Close '+projectTabName+'"]').click();
      await waitFor(()=>!activeSession(),'The system terminal test left a tab selected');

      const planGoal='Fix double(value) in math.mjs so it returns twice the input. Leave the tests unchanged.';
      document.querySelector('button[aria-label="Runs"]').click();
      (await waitFor(()=>button(planGoal),'The checkout run was unavailable')).click();
      const destinations=await waitFor(()=>document.querySelector('button[aria-label="Terminal destinations"]'),'No terminal destination selector');
      destinations.focus();
      pressKey(destinations,'ArrowDown');
      const checkoutOption=await waitFor(()=>document.querySelector('[role="menuitem"]')?.textContent.includes('New terminal in run checkout')
        &&document.querySelector('[role="menuitem"]'),'The dock did not offer an explicit checkout destination');
      checkoutOption.click();
      const runShell=await (async()=>{
        for(let attempt=0;attempt<40;attempt++){
          const sessions=await projectTabs();
          const target=sessions.find(tab=>tab.run_id==='sample-plan');
          if(target?.active&&target.cwd.endsWith('/runs/sample-plan'))return target;
          await new Promise(resolve=>setTimeout(resolve,100));
        }
        throw Error('The checkout terminal did not start in the selected run');
      })();
      const runTarget = {...projectTarget,run_id:'sample-plan'};
      if ((await shellRequest({action:'attach',target:{...runTarget,project_id:'unrelated'},id:runShell.id})).status !== 404)
        throw Error('A different project could attach to the run terminal');
      const preserve = () => fetch('/api/runs/sample-plan/checkout', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'preserve'})});
      if ((await preserve()).status !== 409) throw Error('An open terminal did not protect its run checkout');
      const checkoutTab=await waitFor(()=>Array.from(sessionStrip()?.querySelectorAll('[role="tab"]')||[]).find(node=>node.textContent.includes('Checkout')),
        'The checkout session did not appear with the project terminals');
      checkoutTab.click();
      await waitFor(()=>workingFolder()===runShell.cwd,'The checkout tab did not show its own folder');
      await openSystemTerminal(runShell.cwd);
      sessionStrip().querySelector('button[aria-label="Close '+checkoutTab.textContent.trim()+'"]').click();
      let released=false;
      for (let attempt=0;attempt<40&&!released;attempt++) {
        released=(await preserve()).ok;
        if(!released)await new Promise(resolve=>setTimeout(resolve,100));
      }
      if(!released)throw Error('The terminal did not release the checkout after exiting');
      closeDock().click();
      document.querySelector('button[aria-label="Chats"]').click();
      window.ipc.postMessage('TRACE named terminal tabs, project switch, reconnect, history, resize and alternate screen verified');
    }
    const reviewedText = window.verifyContextDelivery
      ? 'Create no files. Reply with exactly CONTEXT-REVIEW-794103 and use no tools.'
      : 'Show the checked input for this turn.';
    inputValue(await waitFor(() => document.querySelector('textarea[aria-label="Chat message"]'), 'Chat composer unavailable'), reviewedText);
    (await waitFor(() => button('Preview chat input'), 'The composer offered no chat input preview')).click();
    const contextPreview = await waitFor(() => document.querySelector('[aria-label="Prepared chat input"]'), 'No prepared chat input was displayed');
    if (!contextPreview.textContent.includes(reviewedText) || !contextPreview.textContent.includes(window.testProject))
      throw Error('The prepared input did not include the draft and project context.');
    (await waitFor(() => button('Trim to a fresh context'), 'The preview did not expose manual trimming')).click();
    await waitFor(() => document.querySelector('[aria-label="Fresh context settings"]'), 'Context trim settings were unavailable');
    button('Start fresh context').click();
    await waitFor(() => document.querySelector('[role="dialog"]')?.textContent.includes('Fresh Pi session') &&
      document.querySelector('[aria-label="Prepared chat input"]')?.textContent.includes(reviewedText), 'Trimming did not rebuild the prompt for a fresh Pi session');
    const contextChat = (await (await fetch('/api/state')).json()).chats.find(chat => chat.id === 'sample-html-chat');
    if (!contextChat.messages.some(message => message.text.includes('Delivered the HTML page')) || !contextChat.reply_session || !contextChat.context_seed)
      throw Error('Trimming lost the visible transcript or did not persist a fresh session.');
    if (window.verifyContextDelivery) {
      button('Send as chat').click();
      await waitFor(() => !document.querySelector('[aria-label="Prepared chat input"]'), 'The reviewed prompt did not send');
      let received;
      for (let attempt = 0; attempt < 150 && !received; attempt++) {
        const state = await (await fetch('/api/state')).json();
        const active = state.chats.find(chat => chat.id === contextChat.id);
        if (!active.busy && active.messages.some(message => message.speaker === 'You' && message.text === reviewedText)) {
          if (active.context_seed || state.runs.some(run => run.goal === reviewedText)) throw Error('A reviewed chat input used the wrong session or started a run');
          received = active.messages.at(-1);
        } else {
          await new Promise(resolve => setTimeout(resolve,500));
        }
      }
      if (received?.speaker !== 'GPT' || !received.text || !received.context_usage?.capture_id)
        throw Error('GPT did not complete with a recorded context: '+received?.text);
      document.querySelector('button[aria-label="Chat context usage"]').click();
      (await waitFor(()=>button('Inspect Pi context'),'Chat context had no Pi request snapshot')).click();
      await waitFor(()=>document.querySelector('[aria-label="Pi assembled request"]')?.textContent.includes(reviewedText),
        'Chat Pi context did not include the reviewed input');
      document.querySelector('button[aria-label="Close pi request context"]').click();
      const contextButton=document.querySelector('button[aria-label="Chat context usage"]');
      if (contextButton.getAttribute('aria-expanded')==='true') contextButton.click();
    }
    if (document.querySelector('button[aria-label="Close chat input preview"]'))
      document.querySelector('button[aria-label="Close chat input preview"]').click();
    button('New run').click();
    const reviewedRun = 'Create input-preview.html with the heading Run input verified. Edit only that file.';
    inputValue(await waitFor(() => document.querySelector('textarea[aria-label="Run task"]'), 'Direct run form did not open'),
      reviewedRun);
    if (window.verifyRunInputs) {
      await choose('Run model','GPT');
      await choose('Model reviewer','Claude');
    }
    (await waitFor(()=>button('Check test setup'),'New run did not offer a test preflight')).click();
    const testSetup=await waitFor(()=>document.querySelector('[aria-label="Test setup"]'),'Test setup did not show the selected commit');
    if(!testSetup.textContent.includes(revision)||!testSetup.textContent.includes('Test sandbox ready')||
      (!window.verifyRouting&&!/node v[0-9]/.test(testSetup.textContent)))
      throw Error('Preflight did not identify the selected commit or available runtimes');
    (await waitFor(() => button('Preview run input'), 'The run dialog offered no input preview')).click();
    const runPreview = await waitFor(() => document.querySelector('[aria-label="Prepared run input"]'), 'No run input preview was displayed');
    if (!runPreview.textContent.includes('input-preview.html') || !runPreview.textContent.includes('current working project') ||
        !runPreview.textContent.includes('rendered-hello.html'))
      throw Error('The preview omitted the task or the uncommitted file in the working project.');
    const projectRunRoute = '/api/projects/sample-project/runs';
    const post = (path, body) => fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const settings = {task: reviewedRun, mode:'Build', model:'GPT'};
    const response = await post(projectRunRoute+'/preview',settings);
    const review = await response.json();
    const stale = await post(projectRunRoute,{...settings,model:'Claude',preview_version:review.version});
    if (stale.status !== 409) throw Error('The server accepted a run with a stale input preview');
    if (window.verifyRunInputs) {
      const reviewedPrompt = runPreview.textContent;
      button('Start reviewed run').click();
      let run;
      for (let attempt=0; attempt<230; attempt++){
        const projectState = await (await fetch('/api/state')).json();
        run = projectState.runs.find(run=>run.goal===reviewedRun);
        if (run?.status==='Ready to apply' || run?.status==='Completed' || run?.status==='Blocked') break;
        await new Promise(resolve=>setTimeout(resolve,600));
      }
      if (!run || !['Ready to apply','Completed'].includes(run.status)) throw Error('The reviewed project run did not finish: '+run?.events.at(-1));
      const {turns} = await (await post('/api/runs/'+run.id+'/inputs',{})).json();
      const reviewTurn = turns.find(turn=>turn.model==='Claude'&&turn.stage==='Review');
      if (turns[0]?.model!=='GPT'||turns[0].text!==reviewedPrompt||
          !reviewTurn?.text.includes('input-preview.html')||!reviewTurn.text.includes('Diff:'))
        throw Error('The recorded build and reviewer inputs did not match the actual prompts.');
      selectRunTab('Context');
      const history = await waitFor(()=>document.querySelector('[aria-label="Run model inputs"]')?.querySelector('summary')?.textContent.includes('Review · Claude')&&document.querySelector('[aria-label="Run model inputs"]'),'Run Context did not show the reviewer input');
      history.querySelector('details').open=true;
      await waitFor(()=>history.querySelector('[aria-label="Prepared run input"]')?.textContent.includes('Diff:'),'The reviewer input was not inspectable');
      const buildSample = run.context_usage.find(sample=>sample.stage==='Build');
      const reviewSample = run.context_usage.find(sample=>sample.stage==='Review');
      for (const sample of [buildSample,reviewSample]) {
        if (!sample?.capture_id) throw Error('A model turn did not retain a Pi context snapshot');
        const {requests} = await (await post('/api/pi-context/'+sample.capture_id,{})).json();
        if (!requests[0]?.messages.some(entry=>entry.role==='system'&&entry.text.includes('toolsAdded')) ||
            !requests[0].messages.some(entry=>entry.role==='user'&&entry.text.includes('input-preview.html')))
          throw Error('Pi context omitted the run request or actual system tools');
      }
      (await waitFor(()=>button('Inspect Pi context'),'Run context had no Pi request inspector')).click();
      await waitFor(()=>document.querySelector('[aria-label="Pi assembled request"]')?.textContent.includes('System and tools'),
        'System context was not inspectable');
    }
    const stagedImage=await fetch('/api/projects/sample-project/reference?path=reference.png');
    const imagePreview=await stagedImage.json();
    if(!stagedImage.ok||imagePreview.source!=='image'||!imagePreview.image_url.startsWith('data:image/png;base64,'))
      throw Error('Project images are unavailable for reviewed attachments');
    const imageRef={path:'reference.png',start_line:null,end_line:null,version:imagePreview.version,image:true};
    if(window.verifyRouting){
      const state=async()=>(await (await fetch('/api/state')).json());
      const waitImage=async(read,description)=>{
        for(let attempt=0;attempt<100;attempt++){
          const result=await read();
          if(result)return result;
          await new Promise(resolve=>setTimeout(resolve,100));
        }
        throw Error(description);
      };
      const imageChat=await post('/api/chats/sample-chat/messages',{text:'IMAGE-CHAT: review the screenshot.',
        chat_model:'GPT',run_model:'GPT',auto:false,manual:false,references:[imageRef]});
      if(!imageChat.ok)throw Error('Chat rejected its approved image');
      await waitImage(async()=>{
        const source=(await state()).chats.find(chat=>chat.id==='sample-chat');
        return !source.busy&&source.messages.at(-1)?.text.includes('Pi did not complete the provider turn');
      },'The fixture chat did not become retryable');
      const imagePlan=await post('/api/chats/sample-html-chat/messages',{text:'IMAGE-PLAN: inspect the screenshot.',
        chat_model:'Claude',run_model:'Claude',auto:false,manual:true,mode:'Plan',references:[imageRef]});
      if(!imagePlan.ok)throw Error('A project image could not start a Plan run');
      const {runId:imageRunId}=await imagePlan.json();
      await waitImage(async()=>(await state()).runs.find(run=>run.id===imageRunId&&run.plan?.includes('Plan based on the approved image.')),
        'The Plan run did not receive the approved image');
      const savedImageRoute='/api/chats/sample-chat/image-reference?version='+imageRef.version;
      if((await fetch('/api/chats/no-access/image-reference?version='+imageRef.version)).status!==404)
        throw Error('An unrelated chat could open the saved image');
      window.ipc.postMessage('MUTATE_IMAGE_FIXTURE');
      await waitImage(async()=>{
        const updated=await (await fetch('/api/projects/sample-project/reference?path=reference.png')).json();
        return updated.version&&updated.version!==imageRef.version;
      },'The image fixture did not change');
      const savedImage=await (await fetch(savedImageRoute)).json();
      if(savedImage.image_url!==imagePreview.image_url)
        throw Error('Opening the sent image showed the new working-project bytes');
      const staleImage=await post('/api/chats/sample-chat/context/preview',{text:'Describe.',model:'GPT',references:[imageRef]});
      if(staleImage.status!==400)throw Error('Changed source image was accepted without re-review');
      const retryImage=await post('/api/chats/sample-chat/reply',{action:'retry',model:'Claude'});
      if(!retryImage.ok)throw Error('Retry could not load the saved image');
      await waitImage(async()=>(await state()).chats.find(chat=>chat.id==='sample-chat')
        .messages.some(message=>message.text==='The retry received the approved image.'),'Retry did not reuse the approved image');
      document.querySelector('button[aria-label="Close new project run"]')?.click();
      document.querySelector('button[aria-label="Close pi request context"]')?.click();
      document.querySelector('button[aria-label="Chats"]').click();
      const originalChat=(await state()).chats.find(chat=>chat.id==='sample-chat');
      (await waitFor(()=>button(originalChat.title),'The image chat was unavailable')).click();
      await waitFor(()=>!document.querySelector('[role=dialog]'),'A previous dialog covered the approved image control');
      const approvedImageButton=await waitFor(()=>document.querySelector('[role=log] button[aria-label="Open approved image reference.png"]'),
        'The chat had no approved image control');
      approvedImageButton.click();
      const closeApproved=await waitFor(()=>document.querySelector('button[aria-label="Close approved image"]'),
        'The approved image dialog did not open');
      const dialog=closeApproved.closest('[role=dialog]');
      const approvedPixels=await waitFor(()=>{
        if(dialog?.querySelector('[role=alert]'))throw Error(dialog.querySelector('[role=alert]').textContent);
        return dialog?.querySelector('img[alt="reference.png"]')?.naturalWidth===2&&dialog.querySelector('img');
      },
        'The approved image did not decode in WebKit');
      if(approvedPixels.getAttribute('src')!==imagePreview.image_url)
        throw Error('The approved image dialog displayed different pixels');
      closeApproved.click();
      window.ipc.postMessage('TRACE image chat, Plan, and retry verified');
    }
    const pdfPreview=await fetch('/api/projects/sample-project/reference?path=review.pdf');
    const pdfExcerpt=await pdfPreview.json();
    if(!pdfPreview.ok||pdfExcerpt.source!=='pdf'||pdfExcerpt.text?.trim()!=='Reviewed PDF fixture explains orbital motion.')
      throw Error('Unexpected excerpt from review.pdf: '+(pdfExcerpt.error||JSON.stringify(pdfExcerpt.text)));
    const pdfReference={path:'review.pdf',start_line:null,end_line:null,version:pdfExcerpt.version};
    const pdfPrompt={text:'Summarize the document.',model:'GPT',references:[pdfReference]};
    const beforeAttach=await post('/api/chats/sample-chat/context/preview',pdfPrompt);
    if(beforeAttach.status!==400)throw Error('Viewing PDF text was enough to send it without attaching');
    const confirmedPdf=await post('/api/projects/sample-project/reference',pdfReference);
    if(!confirmedPdf.ok)throw Error('The reviewed PDF excerpt could not be confirmed');
    const outgoingPdf=await post('/api/chats/sample-chat/context/preview',pdfPrompt);
    if(!outgoingPdf.ok||!(await outgoingPdf.json()).text.includes('Reviewed PDF fixture'))
      throw Error('The reviewed PDF text was missing from the outgoing prompt');
    const stalePdf=await post('/api/chats/sample-chat/context/preview',{text:'Summarize the document.',model:'GPT',
      references:[{...pdfReference,version:'unreviewed-by-user'}]});
    if(stalePdf.status!==400)throw Error('An unreviewed PDF attachment was accepted');
    if(window.verifyRouting){
      const sent=await post('/api/chats/sample-chat/messages',{text:'PDF-REFERENCE. Summarize this document.',
        chat_model:'Claude',run_model:'Claude',auto:false,manual:false,references:[pdfReference]});
      if(!sent.ok)throw Error('The reviewed PDF could not be sent');
      for(let attempt=0;attempt<100;attempt++){
        const source=(await (await fetch('/api/state')).json()).chats.find(chat=>chat.id==='sample-chat');
        if(source.messages.some(message=>message.speaker==='Claude'&&message.text==='The reviewed PDF excerpt reached Pi.')&&
          source.messages.some(message=>message.text.startsWith('PDF-REFERENCE')&&message.reference_context?.includes('Reviewed PDF fixture')))break;
        if(attempt===99)throw Error('The reviewed PDF was not retained or sent through Pi');
        await new Promise(resolve=>setTimeout(resolve,100));
      }
    }
    document.querySelector('button[aria-label="Close new project run"]')?.click();
    document.querySelector('button[aria-label="Close pi request context"]')?.click();
    document.querySelector('button[aria-label="Chats"]').click();
    const pdfChat=(await (await fetch('/api/state')).json()).chats.find(chat=>chat.id==='sample-chat');
    (await waitFor(()=>button(pdfChat.title),'The PDF had no active parent chat')).click();
    document.querySelector('button[aria-label="Files"]').click();
    (await waitFor(()=>fileRow('review.pdf'),'The PDF was missing from the project file tree')).click();
    await waitFor(()=>document.querySelector('[aria-label="File preview"]')?.textContent.includes('Reviewed PDF fixture'),
      'Opening the project PDF did not show extracted text');
    const addPdf = await waitFor(()=>button('Add reference'),'The PDF could not be selected as a reference');
    addPdf.click();
    await waitFor(()=>document.querySelector('[role=dialog]')?.textContent.includes('Extracted PDF text from the first 50 pages'),
      'The PDF reference did not explain its excerpt');
    (await waitFor(()=>{const attach=button('Attach excerpt');return attach&&!attach.disabled&&attach;},'PDF excerpt could not attach')).click();
    await waitFor(()=>!document.querySelector('[role=dialog]'),'PDF attachment did not close the review');
    document.querySelector('button[aria-label="Close file preview"]')?.click();
    await waitFor(()=>document.querySelector('button[aria-label="Remove attachment review.pdf"]'),
      'The confirmed PDF did not appear beside the composer');
    window.ipc.postMessage('TRACE PDF preview, confirmation and context verified');
    (await waitFor(()=>fileRow('reference.png'),'Approved image was absent from the tree')).click();
    (await waitFor(()=>button('Add reference'),'File viewer did not expose image attachment')).click();
    const imageButton=await waitFor(()=>{
      const buttonElement=button('Attach image');
      return buttonElement&&!buttonElement.disabled&&buttonElement;
    },'The reviewed image preview did not load');
    imageButton.click();
    await waitFor(()=>document.querySelector('button[aria-label="Remove attachment reference.png"]'),
      'The composer did not show the reviewed image');

    const initialFeed = await post('/api/workspace/changes', {});
    if (!initialFeed.ok) throw Error('The desktop has no workspace change feed');
    const initialSync = await initialFeed.json();
    if (!initialSync.cursor || !initialSync.snapshot?.chats.some(chat=>chat.id==='sample-chat'))
      throw Error('A new change-feed client did not receive the workspace snapshot');
    const noChange = await (await post('/api/workspace/changes',{cursor:initialSync.cursor})).json();
    if (noChange.snapshot || noChange.changes?.length) throw Error('An idle refresh resent workspace contents');
    const feedWait = post('/api/workspace/changes',{cursor:initialSync.cursor,wait_ms:3000});
    await post('/api/chats/sample-chat',{action:'rename',title:'Change feed renamed'});
    const changed = await (await feedWait).json();
    if (changed.snapshot || !changed.changes?.some(c=>c.chats?.edit?.some(item=>item.id==='sample-chat'&&item.set?.title==='Change feed renamed')) ||
        JSON.stringify(changed).includes('Original-only follow-up'))
      throw Error('A chat rename did not arrive as a field-level workspace change');
    document.querySelector('button[aria-label="Close new project run"]')?.click();
    document.querySelector('button[aria-label="Close pi request context"]')?.click();
    document.querySelector('button[aria-label="Chats"]').click();
    await waitFor(()=>button('Change feed renamed'),'The sidebar missed a workspace change made outside its own controls');
    window.ipc.postMessage('TRACE backup desktop controls');
    (await waitFor(()=>document.querySelector('button[aria-label="Workspace backups"]'),'Workspace backups were unavailable')).click();
    (await waitFor(()=>button('Export backup'),'The workspace backup dialog did not open')).click();
    await waitFor(()=>[...document.querySelectorAll('[role=status]')].some(e=>e.textContent==='Workspace backup saved.'),'Native workspace export failed');
    window.ipc.postMessage('TRACE backup exported');
    const beforeImport = await (await fetch('/api/state')).json();
    (await waitFor(()=>button('Choose backup'),'The workspace file chooser was unavailable')).click();
    await waitFor(()=>button('Confirm import'),'The backup did not open for preview');
    window.ipc.postMessage('TRACE backup opened');
    const duringPreview = await (await fetch('/api/state')).json();
    if (duringPreview.chats.length!==beforeImport.chats.length || duringPreview.runs.length!==beforeImport.runs.length)
      throw Error('Preview imported records without confirmation');
    button('Confirm import').click();
    await waitFor(()=>[...document.querySelectorAll('[role=status]')].some(e=>e.textContent.startsWith('Backup imported.')),'Backup import did not confirm');
    window.ipc.postMessage('TRACE backup imported');
    const afterImport = await (await fetch('/api/state')).json();
    if (afterImport.chats.length!==2*beforeImport.chats.length || afterImport.runs.length!==2*beforeImport.runs.length)
      throw Error('Confirmed backup did not add the chats and runs');
    const originalIds = new Set(beforeImport.runs.map(run=>run.id));
    const copies = afterImport.runs.filter(run=>!originalIds.has(run.id));
    if (!copies.length || copies.some(run=>run.status!=='Imported'||run.queue_order))
      throw Error('Imported runs were eligible to resume');
    if (!afterImport.chats.some(chat=>chat.id==='sample-chat'&&chat.title==='Change feed renamed') ||
        afterImport.projects.length!==beforeImport.projects.length)
      throw Error('Import overwrote a chat or duplicated the registered folders');
    const legacyBackup = {
      projects:[{id:'moved-project',name:'Moved test project',root:'/old/test/moved-project'}],
      chats:[{id:'legacy-chat',title:'Moved chat',model:'GPT',busy:false,project_id:'moved-project',messages:[]}],
      runs:[{id:'legacy-run',goal:'Moved plan',chat_id:'legacy-chat',project_id:'moved-project',
        model:'GPT',status:'Queued',checks:'',before:'',after:'',events:[],mode:'Plan',plan:'Inspect the existing interface.'}]
    };
    window.ipc.postMessage('TRACE legacy preview');
    const legacyPreview = await post('/api/workspace/backup/preview',legacyBackup);
    if (!legacyPreview.ok) throw Error('The private native runner did not migrate a legacy workspace');
    const {token:importToken} = await legacyPreview.json();
    window.ipc.postMessage('TRACE legacy preview token returned');
    const wrongToken = await post('/api/workspace/backup/confirm',{token:'00000000-0000-0000-0000-000000000000'});
    if (wrongToken.status!==409) throw Error('Import accepted the wrong confirmation token');
    const confirmed = await post('/api/workspace/backup/confirm',{token:importToken});
    if (!confirmed.ok || (await confirmed.json()).unlocated!==1) throw Error('A different project path was activated implicitly');
    if ((await post('/api/workspace/backup/confirm',{token:importToken})).status!==409) throw Error('Import accepted a replayed confirmation');
    window.ipc.postMessage('TRACE legacy import confirmed');
    const pendingState = await (await fetch('/api/state')).json();
    const pendingProject = pendingState.projects.find(project=>project.backup_folder==='/old/test/moved-project');
    const history = pendingState.runs.find(run=>run.goal==='Moved plan');
    if (!pendingProject?.archived || pendingProject.root || history.status!=='Imported' ||
        (await fetch('/api/projects/'+pendingProject.id+'/git')).status!==409 ||
        (await post('/api/projects/'+pendingProject.id,{action:'archive',archived:false})).status!==409 ||
        (await post('/api/runs/'+history.id,{action:'resume'})).status!==409)
      throw Error('Imported paths or queued runs could execute');
    document.querySelector('button[aria-label="Close workspace backups"]').click();
    document.querySelector('button[aria-label="Manage projects"]').click();
    (await waitFor(()=>button('Locate Moved test project'),'The relocated entry was not offered in project management')).click();
    window.ipc.postMessage('TRACE locating imported project');
    const destinationPicker=await waitFor(()=>document.querySelector('[aria-label="Existing project"]'),'The existing folder could not be selected');
    destinationPicker.focus();
    destinationPicker.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:'ArrowDown'}));
    const destinationProject = pendingState.projects.find(project=>project.root===window.testProject);
    window.ipc.postMessage('TRACE project picker opened');
    const destinationOption=await waitFor(()=>[...document.querySelectorAll('[role=option]')].find(e=>e.textContent===destinationProject.name),'The registered destination was not offered');
    destinationOption.focus();
    destinationOption.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:'Enter'}));
    (await waitFor(()=>button('Link history'),'The imported project could not link its history')).click();
    await waitFor(()=>!button('Locate Moved test project'),'The linked project still appeared as missing');
    window.ipc.postMessage('TRACE project history linked');
    const linkedState = await (await fetch('/api/state')).json();
    if (linkedState.projects.some(project=>project.id===pendingProject.id) ||
        linkedState.chats.find(chat=>chat.title==='Moved chat')?.project_id!==destinationProject.id ||
        linkedState.runs.find(run=>run.id===history.id)?.project_id!==destinationProject.id)
      throw Error('Linking a project did not move its chat and run history together');

    if (window.verifyRouting) {
      window.ipc.postMessage('TRACE routing settings');
      document.querySelector('button[aria-label="Close manage projects"]').click();
      await waitFor(()=>!document.querySelector('[role=dialog]'),'Project management did not close');
      document.querySelector('button[aria-label="Manage projects"]').click();
      const projectRow=await waitFor(()=>[...document.querySelectorAll('[role=dialog] button')].find(element=>element.textContent.trim()===destinationProject.name),'Project was missing from Manage projects');
      projectRow.click();
      const switchOption=await waitFor(()=>document.querySelector('[aria-label="Model routing"] [role=switch]'),'Project had no fallback control');
      if(switchOption.getAttribute('aria-checked')!=='false')throw Error('Automatic fallback was enabled by default');
      switchOption.click();
      inputValue(document.querySelector('input[aria-label="Per-run token budget"]'),'20');
      button('Save routing').click();
      const readState=async()=>(await fetch('/api/state')).json();
      const until=async(read,label)=>{
        for(let attempt=0;attempt<150;attempt++){
          const result=await read();
          if(result)return result;
          await new Promise(resolve=>setTimeout(resolve,100));
        }
        throw Error(label);
      };
      await until(async()=>{const p=(await readState()).projects.find(row=>row.id==='sample-project');return p.routing?.switch_on_limit&&p.routing?.token_budget===20;},'Routing settings were not stored');
      document.querySelector('button[aria-label="Close manage projects"]').click();
      const byGoal=(goal,status)=>until(async()=>{
        const run=(await readState()).runs.find(run=>run.goal===goal);
        if(run?.status===status)return run;
        if(status==='Completed'&&run?.status==='Blocked')throw Error(goal+' blocked with '+run.model+': '+run.events.slice(-5).join(' | '));
      },'Run did not reach '+status+' for '+goal);
      const choose=async(label,text)=>{
        const trigger=await waitFor(()=>document.querySelector('[role=dialog] [aria-label="'+label+'"]'),'Missing '+label);
        trigger.focus();
        trigger.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:'ArrowDown'}));
        const option=await waitFor(()=>[...document.querySelectorAll('[role=option]')].find(option=>option.textContent.trim()===text),'Missing '+text);
        option.focus();
        option.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:'Enter'}));
        await waitFor(()=>trigger.textContent.trim()===text&&trigger.getAttribute('aria-expanded')==='false', label+' did not select '+text);
      };
      button('New run').click();
      const taskField=await waitFor(()=>document.querySelector('textarea[aria-label="Run task"]'),'Run task field was unavailable');
      await choose('Run mode','Plan only');
      await choose('Run model','GPT');
      inputValue(taskField,'ROUTING-LIMIT');
      (await waitFor(()=>{const start=button('Start project run');return start&&!start.disabled&&start;},'Project run could not be submitted')).click();
      await waitFor(()=>!document.querySelector('textarea[aria-label="Run task"]'),'Routing run submission did not close the dialog');
      const switched=await byGoal('ROUTING-LIMIT','Completed');
      if(switched.model!=='Claude'||switched.fallback_from!=='GPT'||switched.routing_tokens!==25||
        !switched.events.some(x=>x.includes('Switching to Claude in the same working project.'))||
        !switched.events.some(x=>x.includes('Plan finished with Claude.')))
        throw Error('Run did not record the fallback provider, result and usage');
      window.ipc.postMessage('TRACE routing plan switched providers');

      const budget=await post(projectRunRoute,{task:'ROUTING-BUDGET',model:'Claude',mode:'Build',review_model:'GPT',delivery:'review'});
      if(!budget.ok)throw Error('Budget test run could not start');
      const blocked=await byGoal('ROUTING-BUDGET','Blocked');
      if(blocked.routing_tokens!==25||!blocked.review_pending||blocked.model_review||
        !blocked.events.some(x=>x.includes('20-token budget')))
        throw Error('The budget opened another turn or discarded usage');
      const raised=await post('/api/projects/sample-project',{action:'routing',routing:{switch_on_limit:true,token_budget:100}});
      if(!raised.ok)throw Error('Could not raise the budget for the same run');
      const wrongReviewer=await post('/api/runs/'+blocked.id,{action:'resume',model:'Claude'});
      if(wrongReviewer.status!==409)throw Error('The pending GPT review could be silently replaced');
      document.querySelector('button[aria-label="Runs"]').click();
      (await waitFor(()=>button('ROUTING-BUDGET'),'Blocked run was missing from the sidebar')).click();
      await waitFor(()=>document.querySelector('[aria-label="Run details"]')?.textContent.includes('Review with GPT'),'Resume did not show the assigned reviewer');
      (await waitFor(()=>button('Resume'),'Blocked run could not resume from the inspector')).click();
      const ready=await byGoal('ROUTING-BUDGET','Ready to apply');
      if(ready.id!==blocked.id||ready.routing_tokens!==38||ready.model_review!=='Passed')
        throw Error('Resume did not reuse the output or keep metering');
      window.ipc.postMessage('TRACE routing budget and resume');

      const reverse=await post(projectRunRoute,{task:'ROUTING-REVERSE',model:'Claude',mode:'Build',delivery:'automatic'});
      if(!reverse.ok)throw Error('Could not start a reverse fallback build');
      const verified=await byGoal('ROUTING-REVERSE','Completed');
      const builtPage=await (await fetch('/api/projects/sample-project/files?path=routing-fallback.html')).json();
      if(verified.fallback_from!=='Claude'||verified.model!=='GPT'||!verified.verified_files?.includes('routing-fallback.html')||
        !builtPage.text?.includes('<h1>Fallback built this page</h1>'))
        throw Error('The reverse fallback build completed without verifying the working project file');
      window.ipc.postMessage('TRACE reverse routing build delivered');
      const doubleLimit=await post(projectRunRoute,{task:'ROUTING-DOUBLE-LIMIT',model:'GPT',mode:'Plan'});
      if(!doubleLimit.ok)throw Error('Could not start the double-limit fixture');
      const bothLimited=await byGoal('ROUTING-DOUBLE-LIMIT','Blocked');
      if(bothLimited.fallback_from!=='GPT'||bothLimited.model!=='Claude'||
        bothLimited.events.filter(x=>x.includes('Switching to')).length!==1||
        !bothLimited.events.some(x=>x.includes('Both providers were tried')))
        throw Error('The run did not stop after one fallback');
      (await waitFor(()=>button('ROUTING-DOUBLE-LIMIT'),'The double-limit run was missing from the sidebar')).click();
      await waitFor(()=>document.querySelector('[aria-label="Resume with model"]')?.textContent.trim()==='Claude',
        'Resume did not default to the fallback provider');
      const guarded=await post(projectRunRoute,{task:'ROUTING-CONNECTOR',model:'GPT',mode:'Build'});
      if(!guarded.ok)throw Error('Could not start connector replay guard fixture');
      const connectorBlocked=await byGoal('ROUTING-CONNECTOR','Blocked');
      if(connectorBlocked.fallback_from||!connectorBlocked.events.some(x=>x.includes('Check the connector history')))
        throw Error('An attempted connector call could be automatically replayed');

      const reviewedInput={task:'ROUTING-LIMIT reviewed',model:'GPT',mode:'Plan'};
      const approvedPreview=await post(projectRunRoute+'/preview',reviewedInput);
      if(!approvedPreview.ok)throw Error('Could not prepare a reviewed input');
      const reviewedStart=await post(projectRunRoute,{...reviewedInput,preview_version:(await approvedPreview.json()).version});
      if(!reviewedStart.ok)throw Error('Could not start reviewed input');
      const reviewedLimit=await byGoal(reviewedInput.task,'Blocked');
      if(reviewedLimit.fallback_from||!reviewedLimit.events.some(x=>x.includes('Retry with the reviewed model')))
        throw Error('The exact reviewed input was permitted to switch models');
      const settingsControl=await waitFor(()=>document.querySelector('button[aria-label="Project settings"]'),'Project settings were unavailable for dependency preparation');
      settingsControl.click();
      const setupInput=await waitFor(()=>document.querySelector('input[aria-label="Dependency setup command"]'),'Dependency setup command field was unavailable');
      setupInput.closest('details').querySelector('summary').click();
      const prepareScript=String.raw`if touch /work/should-stay-private 2>/dev/null; then exit 20; fi; test ! -e "$TILLER_DEPS/bin/tiller-test-tool" && mkdir -p "$TILLER_DEPS/bin" && printf '#!/bin/sh\nprintf prepared\n' > "$TILLER_DEPS/bin/tiller-test-tool" && chmod +x "$TILLER_DEPS/bin/tiller-test-tool" && mkdir -p "$PYTHONPATH" && cp vendor/tiller_fixture_dependency.py "$PYTHONPATH/"`;
      const verifyScript=String.raw`test "$(tiller-test-tool)" = prepared && test -f environment-check.html && python3 -B -c 'from tiller_fixture_dependency import STATUS; assert STATUS == "prepared"' && printf 'prepared dependency available\n'`;
      inputValue(document.querySelector('#project-verification'),verifyScript);
      inputValue(setupInput,prepareScript);
      button('Suggest test commands').click();
      const pinPython=await waitFor(()=>document.querySelector('button[aria-label="Pin python3 version"]'),'Python version was unavailable in the actual sandbox');
      pinPython.click();
      await waitFor(()=>pinPython.getAttribute('aria-pressed')==='true','Runtime pin was not selected');
      button('Save project').click();
      await waitFor(()=>!document.querySelector('[role=dialog]'),'Dependency setup settings did not save');
      const settingsState=await readState();
      const stored=settingsState.projects.find(row=>row.id==='sample-project');
      if(stored.verification_setup!==prepareScript||stored.check!==verifyScript||!stored.verification_runtimes?.python3)throw Error('Project did not save the configured environment');
      const envStart=await post(projectRunRoute,{task:'ENV-SETUP',model:'Claude',mode:'Build',delivery:'automatic'});
      if(!envStart.ok)throw Error('Could not start dependency setup fixture');
      const environment=await byGoal('ENV-SETUP','Completed');
      if(!environment.verified_files?.includes('environment-check.html')||
         !environment.checks.includes('Dependency setup completed.')||!environment.checks.includes('prepared dependency available')||
         environment.verification_plan?.setup!==prepareScript||environment.verification_plan?.runtimes?.python3!==stored.verification_runtimes.python3)
        throw Error('The isolated setup did not deliver verified output with its recorded environment');
      const exportedEnvironment=await (await fetch('/api/runs/'+environment.id+'/evidence')).json();
      if(!exportedEnvironment.verification?.environment?.dependency_setup||
        exportedEnvironment.verification.environment.pinned_runtimes.python3!==stored.verification_runtimes.python3||
        JSON.stringify(exportedEnvironment).includes(prepareScript))
        throw Error('Run evidence omitted the environment or included the raw dependency command');
      if((await fetch('/api/projects/sample-project/files?path=should-stay-private')).ok)
        throw Error('Dependency preparation wrote into the working project');

      const watchedInput={task:'ENV-SETUP-FAIL',model:'Claude',mode:'Build',delivery:'automatic'};
      const priorPreview=await post(projectRunRoute+'/preview',watchedInput);
      if(!priorPreview.ok)throw Error('Could not preview the recorded verification plan');
      const watchedVersion=(await priorPreview.json()).version;
      const changedPlan=await post('/api/projects',{path:window.testProject,check:"printf 'tests must not run'",verification_setup:"echo fixture-setup-failure; exit 17"});
      if(!changedPlan.ok)throw Error('Could not configure failing setup fixture');
      const stalePlan=await post(projectRunRoute,{...watchedInput,preview_version:watchedVersion});
      if(stalePlan.status!==409)throw Error('A changed verification plan used an earlier run approval');
      const previous=await post('/api/runs/'+environment.id+'/terminal',{verification:true});
      const previousCheck=await previous.json();
      if(!previous.ok||!previousCheck.success||!previousCheck.output.includes('prepared dependency available'))
        throw Error('Rerunning a settled run did not use its original environment');
      const badSetup=await post(projectRunRoute,{task:'ENV-SETUP-FAIL',model:'Claude',mode:'Build',delivery:'automatic'});
      if(!badSetup.ok)throw Error('Could not start failing dependency setup fixture');
      const failure=await byGoal('ENV-SETUP-FAIL','Blocked');
      if(failure.evidence?.failure!=='verification_setup'||!failure.checks.includes('fixture-setup-failure')||
         failure.checks.includes('tests must not run')||
         !(await fetch('/api/projects/sample-project/files?path=environment-failed.html')).ok)
        throw Error('A failing setup did not block tests and completion after applying the patch');
      const mismatch=await post('/api/projects',{path:window.testProject,check:"echo test-phase-must-not-start",verification_setup:"echo setup-phase-must-not-start",
        verification_runtimes:{python3:'Python 0.0.0'}});
      if(!mismatch.ok)throw Error('Could not configure a mismatched runtime pin');
      const pinRun=await post(projectRunRoute,{...watchedInput,task:'ENV-SETUP-FAIL PIN'});
      if(!pinRun.ok)throw Error('Could not start runtime pin fixture');
      const rejected=await byGoal('ENV-SETUP-FAIL PIN','Blocked');
      if(rejected.evidence?.failure!=='verification_setup'||!rejected.checks.includes('Pinned runtime check failed')||
         rejected.checks.includes('setup-phase-must-not-start')||rejected.checks.includes('test-phase-must-not-start'))
        throw Error('A mismatched runtime pin allowed setup or verification to run');
      const shadowScript=String.raw`mkdir -p "$TILLER_DEPS/bin" && printf '#!/bin/sh\nprintf "Python 0.0.0\\n"\n' > "$TILLER_DEPS/bin/python3" && chmod +x "$TILLER_DEPS/bin/python3"`;
      const shadow=await post('/api/projects',{path:window.testProject,check:"echo test-phase-must-not-start",verification_setup:shadowScript,
        verification_runtimes:{python3:stored.verification_runtimes.python3}});
      if(!shadow.ok)throw Error('Could not configure the prepared runtime guard fixture');
      const shadowedRun=await post(projectRunRoute,{...watchedInput,task:'ENV-SETUP-FAIL SHADOW'});
      if(!shadowedRun.ok)throw Error('Could not start the prepared runtime guard fixture');
      const shadowed=await byGoal('ENV-SETUP-FAIL SHADOW','Blocked');
      if(shadowed.evidence?.failure!=='verification_setup'||!shadowed.checks.includes('found Python 0.0.0')||
        shadowed.checks.includes('test-phase-must-not-start'))
        throw Error('Dependency setup changed a pinned runtime without blocking tests');
      window.ipc.postMessage('TRACE dependency setup, rerun, and failed preparation verified');

      const integrationRows=[{id:'fixture/repo#7',title:'Reviewed source',detail:'approved integration detail'},
        {id:'fixture/repo#8',title:'Other source',detail:'unreviewed integration detail'}];
      const beforeIntegration=window.fetch;
      window.fetch=async(input,init)=>{
        if(input==='/api/integrations'){
          const status=await (await beforeIntegration(input,init)).json();
          return Response.json({...status,github:{available:true,connected:true,pending:false}});
        }
        if(input==='/api/integrations/github'&&JSON.parse(init?.body||'{}').action==='list')
          return Response.json({repository:'fixture/repo',entries:integrationRows});
        return beforeIntegration(input,init);
      };
      try {
        const previousChat=JSON.parse(localStorage.getItem('tiller.selection')).chat;
        document.querySelector('button[aria-label="Open new chat tab"]').click();
        const draft=await waitFor(()=>JSON.parse(localStorage.getItem('tiller.selection')).chat!==previousChat
          &&document.querySelector('textarea[aria-label="Chat message"]'),'No new chat for the integration attachment');
        inputValue(draft,'INTEGRATION-RECORD-CHAT');
        const reviewRecord=async()=>{
          if(!document.querySelector('[role="main"][aria-label="Integrations workspace"]'))
            document.querySelector('button[aria-label="Integrations"]').click();
          (await waitFor(()=>document.querySelector('button[aria-label="Review attachment fixture/repo#7"]'),'No integration record review action')).click();
          return await waitFor(()=>document.querySelector('pre[aria-label="Integration text sent to model"]'),'The review did not show the exact record text');
        };
        const recordText=(await reviewRecord()).textContent;
        if(!recordText.includes(integrationRows[0].detail)||recordText.includes(integrationRows[1].detail))throw Error('Review did not isolate the selected record');
        document.querySelector('button[aria-label="Close review integration record"]').click();
        await waitFor(()=>!document.querySelector('[role="dialog"]'),'The record preview did not close');
        const selection=JSON.parse(localStorage.getItem('tiller.selection'));
        const drafts=JSON.parse(localStorage.getItem('tiller.drafts')||'{}');
        if(drafts.files?.[selection.chat]?.length||drafts.runRecords?.[selection.project]?.length)
          throw Error('Closing the record preview added a reference without explicit confirmation');
        if((await reviewRecord()).textContent!==recordText)throw Error('Reopening the record changed the preview');
        button('Attach to chat').click();
        await waitFor(()=>document.querySelector('button[aria-label="Remove attachment GitHub · fixture/repo#7"]'),'The chat draft did not receive the reviewed reference');
        (await waitFor(()=>button('Preview chat input'),'No chat input preview')).click();
        const context=await waitFor(()=>document.querySelector('pre[aria-label="Prepared chat input"]'),'Chat input preview unavailable');
        if(!context.textContent.includes(recordText)||context.textContent.includes(integrationRows[1].detail))throw Error('Chat input was broader than the reviewed record');
        button('Send as chat').click();
        await waitFor(()=>document.querySelector('[role="log"]')?.textContent.includes('The reviewed integration record reached Pi.'),'The chat model did not receive the reviewed integration record');
        await reviewRecord();
        button('Attach to project run').click();
        const runTask=await waitFor(()=>document.querySelector('[role="dialog"] textarea[aria-label="Run task"]'),'The record did not open a project run draft');
        inputValue(runTask,'INTEGRATION-RECORD-RUN');
        await choose('Run mode','Plan only');
        button('Preview run input').click();
        const runInput=await waitFor(()=>document.querySelector('[aria-label="Prepared run input"]'),'No reviewed project run input');
        if(!runInput.textContent.includes(recordText)||runInput.textContent.includes(integrationRows[1].detail))throw Error('The project run preview did not contain exactly the selected record');
        button('Start reviewed run').click();
        const withRecord=await byGoal('INTEGRATION-RECORD-RUN','Completed');
        if(!withRecord.plan?.includes('Plan uses the reviewed integration record.')||!withRecord.reference_context.includes(recordText))
          throw Error('The run did not use the exact reviewed record');
        window.ipc.postMessage('TRACE reviewed integration record delivered in chat and project run');
      } finally {window.fetch=beforeIntegration;}

    }
    if(window.verifyRouting){
      const projectPicker=document.querySelector('[aria-label="Active project"]');
      projectPicker.focus();
      pressKey(projectPicker,'ArrowDown');
      const fixture=await waitFor(()=>[...document.querySelectorAll('[role="option"]')].find(option=>option.textContent.trim()==='Calendar fixture'),'Calendar fixture was unavailable');
      fixture.focus();
      pressKey(fixture,'Enter');
      await waitFor(()=>JSON.parse(localStorage.getItem('tiller.selection')).project==='','Could not open the fixture workspace');
      document.querySelector('button[aria-label="Open new chat tab"]').click();
      const message=await waitFor(()=>document.querySelector('textarea[aria-label="Chat message"]'),'No chat for the project destination check');
      const task='build me a simple portfolio page';
      inputValue(message,task);
      pressKey(message,'Enter');
      (await waitFor(()=>button('Choose project'),'An unscoped build did not offer its destination')).click();
      const dialog=await waitFor(()=>document.querySelector('[role="dialog"]')?.textContent.includes('Choose a project for this build')&&document.querySelector('[role="dialog"]'),'The destination dialog did not open');
      const sampleProject=(await (await fetch('/api/state')).json()).projects.find(project=>project.id==='sample-project');
      const destination=[...dialog.querySelectorAll('button')].find(element=>element.textContent.trim()===sampleProject.name);
      if(!destination)throw Error('The destination picker omitted the available project');
      destination.click();
      const taskField=await waitFor(()=>document.querySelector('textarea[aria-label="Run task"]'),'The destination did not open the build');
      if(taskField.value!==task)throw Error('The project build did not carry the original request');
      button('Cancel').click();
      window.ipc.postMessage('TRACE natural-language build asked for its project and carried the original task');
      const createNamedChat=async title=>{
        const response=await post('/api/chats',{project_id:'sample-project'});
        const {id}=await response.json();
        if(!id)throw Error('Could not create a session messaging fixture');
        const renamed=await post('/api/chats/'+id,{action:'rename',title});
        if(!renamed.ok)throw Error('Could not name a session messaging fixture');
        return id;
      };
      const claudePeer=await createNamedChat('Claude Peer');
      const gptOrigin=await createNamedChat('GPT Origin');
      const peerSeed=await post('/api/chats/'+claudePeer+'/messages',{
        text:'CROSS-CHAT-SEED: Remember that we decided on cobalt.',
        chat_model:'Claude',run_model:'Claude',auto:false,manual:false,
      });
      if(!peerSeed.ok)throw Error('Could not seed the Claude chat');
      const readChat=async id=>(await (await fetch('/api/state')).json()).chats.find(chat=>chat.id===id);
      for(let attempt=0;attempt<80;attempt++){
        const peer=await readChat(claudePeer);
        if(!peer.busy&&peer.messages.at(-1)?.text==='I remember the color.')break;
        if(attempt===79)throw Error('Claude chat did not save the initial turn');
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      (await waitFor(()=>button('GPT Origin'),'The GPT chat was not visible')).click();
      let originDraft=await waitFor(()=>document.querySelector('textarea[aria-label="Chat message"]'),'The GPT composer did not open');
      // Select GPT as the visible chat provider for the real submit path.
      const providerPicker=document.querySelector('[aria-label="Chat model"]');
      providerPicker.focus();
      pressKey(providerPicker,'ArrowDown');
      const gptOption=await waitFor(()=>[...document.querySelectorAll('[role="option"]')].find(option=>option.textContent.trim()==='GPT'),'No GPT provider choice');
      gptOption.focus();pressKey(gptOption,'Enter');
      await waitFor(()=>providerPicker.textContent.trim()==='GPT','GPT was not selected');
      inputValue(originDraft,'CROSS-CHAT-SOURCE: Ask my Claude Peer chat which color we decided on and bring back the reply.');
      pressKey(originDraft,'Enter');
      await waitFor(()=>document.querySelector('[role="log"]')?.textContent.includes('Claude Peer says: The agreed color is cobalt.'),'The answer did not return to the GPT chat',200);
      if(JSON.parse(localStorage.getItem('tiller.selection')).chat!==gptOrigin)throw Error('Cross-session messaging changed the selected tab');
      const peer=await readChat(claudePeer);
      if(!peer.messages.some(message=>message.related_chat===gptOrigin&&message.exchange?.incoming&&message.exchange?.status==='replied'&&message.exchange?.question.includes('Which color did we decide on?'))||
        peer.messages.at(-1)?.text!=='The agreed color is cobalt.')throw Error('The existing Claude chat did not receive and answer the question');
      const exchangeCard=await waitFor(()=>[...document.querySelectorAll('[aria-label="Session exchange"]')].find(card=>
        card.textContent.includes('To Claude Peer')&&card.textContent.includes('Replied')),'The GPT chat omitted its linked exchange');
      if(![...exchangeCard.querySelectorAll('button')].some(link=>link.textContent.includes('Open Claude Peer')))
        throw Error('The exchange card did not link to the Claude chat');
      (await waitFor(()=>document.querySelector('[aria-label="Ask another session"]'),'The manual session action was missing')).click();
      (await waitFor(()=>document.querySelector('[aria-label="Ask Claude Peer"]'),'The directory did not list the Claude chat')).click();
      const explicitQuestion=await waitFor(()=>document.querySelector('[aria-label="Question for this session"]'),'The directory did not open the question composer');
      inputValue(explicitQuestion,'CROSS-CHAT-RECEIVE: Confirm the color from the directory.');
      button('Send question').click();
      await waitFor(()=>document.querySelector('[aria-label="Session inbox"]'),'Sending from the directory did not open the inbox');
      document.querySelector('button[aria-label="Close session directory"]').click();
      originDraft=await waitFor(()=>document.querySelector('textarea[aria-label="Chat message"]'),'The originating composer did not reopen');
      await waitFor(()=>[...document.querySelectorAll('[aria-label="Session exchange"]')].find(card=>
        card.textContent.includes('Confirm the color from the directory')&&card.textContent.includes('Replied')),
        'The manual question did not return to its exchange card',200);
      if(JSON.parse(localStorage.getItem('tiller.selection')).chat!==gptOrigin)throw Error('A directory question changed the selected chat');
      await post('/api/chats/'+claudePeer+'/messages',{
        text:'CROSS-CHAT-FAIL: Keep the original conversation and fail this turn.',
        chat_model:'Claude',run_model:'Claude',auto:false,manual:false,
      });
      let unresolved;
      for(let attempt=0;attempt<80;attempt++){
        unresolved=await readChat(claudePeer);
        if(!unresolved.busy&&unresolved.retry_message!==undefined)break;
        if(attempt===79)throw Error('The Claude retry fixture did not fail');
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      inputValue(originDraft,'CROSS-CHAT-PENDING: Ask my Claude Peer chat again.');
      pressKey(originDraft,'Enter');
      await waitFor(()=>document.querySelector('[role="log"]')?.textContent.includes('Claude Peer needs to resolve its previous turn.'),'A target with a pending retry was not reported',200);
      const preserved=await readChat(claudePeer);
      if(preserved.retry_message!==unresolved.retry_message||preserved.reply_session!==unresolved.reply_session||
        preserved.messages.length!==unresolved.messages.length)throw Error('Cross-session messaging consumed the Claude retry');
      window.ipc.postMessage('TRACE GPT asked the existing Claude chat and returned the answer without switching tabs');
      await post('/api/chats/'+gptOrigin+'/messages',{
        text:'PI-COMPOSER-FIXTURE',chat_model:'GPT',run_model:'GPT',auto:false,manual:false,
      });
      await waitFor(()=>document.querySelector('[role="log"]')?.textContent.includes('Pi composer fixture ready.'),'Pi did not report fixture resources');
      inputValue(originDraft,'/skill:till');
      const option=await waitFor(()=>document.querySelector('[aria-label="Pi command suggestions"] [role="option"]'),'Pi did not autocomplete a discovered skill');
      if(!option.textContent.includes('/skill:tiller-composer'))throw Error('Pi suggested the wrong skill');
      pressKey(originDraft,'ArrowDown');
      await waitFor(()=>option.getAttribute('aria-selected')==='true','The keyboard did not select the Pi suggestion');
      pressKey(originDraft,'Tab');
      await waitFor(()=>originDraft.value==='/skill:tiller-composer ','Pi did not insert the selected command');
      (await waitFor(()=>document.querySelector('[aria-label="Pi skills and prompts"]'),'The Pi resource picker was missing')).click();
      (await waitFor(()=>button('Preview'),'The resource picker did not offer a preview')).click();
      await waitFor(()=>document.querySelector('[aria-label="Pi resource preview"]')?.textContent.includes('Verified skill preview body.'),
        'The preview did not load the observed skill file');
      const unreported=await post('/api/projects/sample-project/pi/resources/preview',{
        kind:'skill',path:sampleProject.root+'/README.md',
      });
      if(unreported.status!==404)throw Error('The skill preview accepted a file Pi did not report');
      window.ipc.postMessage('TRACE Pi composer completion, skill preview, and project inventory boundary verified');


    }
    window.ipc.postMessage('PASS');
  } catch (error) { window.ipc.postMessage(String(error)); }
});
