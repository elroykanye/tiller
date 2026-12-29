import {join,toNamespacedPath} from 'node:path';
import {pathToFileURL} from 'node:url';
const {installNativeWriter}=await import(pathToFileURL(process.env.TILLER_TEST_WRITER_MODULE));
class Manager {
  constructor(dir,id) {
    this.persist=true; this.flushed=false;
    this.sessionFile=join(toNamespacedPath(dir),`fixture_${id}.jsonl`);
    this.fileEntries=[{type:'session',id},{type:'message',content:'first'}];
  }
  _hasConversation(){return true;}
  _persist(){}
  _setSessionFile(path){this.sessionFile=path;}
  newSession(){}
}
const dir=process.env.TILLER_TEST_SESSION, id=process.env.TILLER_TEST_SESSION_ID;
const lease=installNativeWriter(Manager,dir,'desktop');
const manager=new Manager(dir,id);
manager._persist(manager.fileEntries.at(-1));
manager.fileEntries.push({type:'message',content:'second'});
manager._persist(manager.fileEntries.at(-1));
lease.saveContext({input:42});
global.gc();
console.log('ready');
process.stdin.once('data',()=>process.exit(0));
