// Connect to Tiller's native session service. On Windows, verify the server on
// this exact connected pipe before sending any session data.
import {createConnection} from 'node:net';
import {spawn} from 'node:child_process';
import {join} from 'node:path';

export async function openNativePipe(directory, kind, signal) {
  if (!['service','live'].includes(kind)) throw Error('Invalid native service.');
  if (signal?.aborted) throw Error('The operation was stopped.');
  const windows=process.platform==='win32';
  const address=windows
    ? process.env[kind==='service'?'TILLER_NATIVE_SERVICE_PIPE':'TILLER_NATIVE_LIVE_PIPE']
    : join(directory,'..',kind+'.sock');
  const helper=process.env.TILLER_NATIVE_IDENTITY_HELPER;
  if (!address || (windows && !helper)) throw Error('Tiller native coordination is unavailable.');
  const socket=createConnection(address);
  // A caller installs its own listener; this also covers the verification gap.
  socket.on('error',()=>{});
  let verifier;
  const abort=()=>{verifier?.kill();socket.destroy(Error('The operation was stopped.'));};
  signal?.addEventListener('abort',abort,{once:true});
  try {
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{socket.destroy();reject(Error('Tiller native connection timed out.'));},3000);
      const done=error=>{clearTimeout(timer);socket.off('connect',connected);socket.off('error',failed);socket.off('close',closed);error?reject(error):resolve();};
      const connected=()=>done();
      const failed=error=>done(error);
      const closed=()=>done(Error('Tiller native connection closed.'));
      socket.once('connect',connected);socket.once('error',failed);socket.once('close',closed);
    });
    if (windows) {
      await new Promise((resolve,reject)=>{
        try { verifier=spawn(helper,['--internal-verify-native-server'],{stdio:[socket,'ignore','ignore'],windowsHide:true}); }
        catch(error) { reject(error); return; }
        const timer=setTimeout(()=>{verifier.kill();reject(Error('Tiller native verification timed out.'));},2500);
        const done=error=>{clearTimeout(timer);error?reject(error):resolve();};
        verifier.once('error',done);
        verifier.once('exit',(code,exitSignal)=>done(code===0&&!exitSignal?null:Error('Tiller native server could not be verified.')));
      });
    }
    if (signal?.aborted || socket.destroyed) throw Error('Tiller native connection closed.');
    return socket;
  } catch(error) {
    socket.destroy();
    if (signal?.aborted) throw Error('The operation was stopped.');
    throw error;
  } finally {
    signal?.removeEventListener('abort',abort);
  }
}
