import {pathToFileURL} from 'node:url';
const {SessionManager}=await import(pathToFileURL(process.env.WORKBENCH_PI_SDK));
const manager=SessionManager.create(process.cwd(),process.env.TILLER_NATIVE_SESSION_DIR,{id:process.env.TILLER_TEST_SESSION_ID});
manager.appendMessage({role:'user',content:'Windows writer fixture',timestamp:Date.now()});
console.log('ready');
process.stdin.once('data',()=>process.exit(0));
