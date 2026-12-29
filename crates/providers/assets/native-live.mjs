// Transient work events for a locally owned terminal or headless Pi session.
// Never write thinking, tool arguments or output to the lease, ledger or sync.
import {basename} from 'node:path';
import {openNativePipe} from './native-pipe.mjs';

const MAX_FRAME = 16 * 1024 * 1024;
const MAX_BUFFERED = 16 * 1024 * 1024;

function tail(text) {
  let value = String(text ?? '');
  let truncated = false;
  const lines = value.split('\n');
  const count = lines.length - (lines.at(-1) === '' ? 1 : 0);
  if (count > 40) {
    value = lines.slice(count - 40).join('\n');
    truncated = true;
  }
  const bytes = Buffer.from(value, 'utf8');
  if (bytes.length > 8192) {
    let start = bytes.length - 8192;
    while (start < bytes.length && (bytes[start] & 0xc0) === 0x80) start++;
    value = bytes.subarray(start).toString('utf8');
    truncated = true;
  }
  return {value, truncated};
}
function output(result) {
  if (!result) return {result:null, truncated:false};
  const content = typeof result.content === 'string' ? result.content
    : (Array.isArray(result.content) ? result.content.map(item => typeof item?.text === 'string' ? item.text : null).filter(item => item !== null).join('\n') : '');
  const clipped = tail(content);
  return {result:{content:[{type:'text',text:clipped.value}]},truncated:clipped.truncated};
}

export function installNativeLive(pi, lease) {
  if (!['terminal', 'headless'].includes(process.env.TILLER_NATIVE_SURFACE)) return;
  let socket;
  let connected = false;
  let connecting = false;
  let generation = 0;
  let active = false;
  let retry;
  let journal = [];
  let journalBytes = 0;
  let overflow = false;
  function connect() {
    if (connecting || (socket && !socket.destroyed)) return;
    connecting = true;
    const request = ++generation;
    openNativePipe(lease.dir,'live').then(current => {
      if (!active || generation !== request) { current.destroy(); return; }
      socket = current;
      current.on('error', () => {});
      current.on('close', () => { if (socket === current) { socket = undefined; connected = false; } });
      connected = true;
      current.write(JSON.stringify({v:1,session:basename(lease.dir),epoch:lease.epoch}) + '\n');
      for (const line of journal) current.write(line);
    }).catch(()=>{}).finally(()=>{if(generation===request)connecting=false;});
  }
  function send(event) {
    let line;
    try { line = JSON.stringify(event) + '\n'; }
    catch { line = JSON.stringify({type:'stream_problem',reason:'invalid'}) + '\n'; }
    if (Buffer.byteLength(line) > MAX_FRAME) line = JSON.stringify({type:'stream_problem',reason:'size'}) + '\n';
    const bytes = Buffer.byteLength(line);
    if (!overflow && journalBytes + bytes <= MAX_BUFFERED) {
      journal.push(line);
      journalBytes += bytes;
    } else if (!overflow) {
      overflow = true;
      const warning = JSON.stringify({type:'stream_problem',reason:'buffer'}) + '\n';
      journal.push(warning);
      if (connected && socket && !socket.destroyed) socket.write(warning);
    }
    if (connected && socket && !socket.destroyed) {
      if (socket.writableLength + bytes > MAX_BUFFERED) socket.destroy();
      else socket.write(line);
    }
  }
  pi.on('agent_start', (_, ctx) => {
    if (process.env.TILLER_NATIVE_SURFACE === 'terminal') {
      try { pi.appendEntry('tiller.terminal-turn', {version:1}); }
      catch { ctx?.ui?.notify('Tiller could not mark this terminal turn in Pi history.', 'warning'); }
    }
    active = true; journal = []; journalBytes = 0; overflow = false;
    send({type:'agent_start'});
    connect();
    clearInterval(retry);
    retry = setInterval(() => { if (active) connect(); }, 500);
    retry.unref();
  });
  pi.on('message_update', event => {
    if (!active) return;
    const update = event.assistantMessageEvent;
    if (['thinking_delta','thinking_end','text_start','text_delta'].includes(update?.type))
      send({type:'message_update',assistantMessageEvent:{type:update.type,delta:update.delta}});
  });
  pi.on('message_end', () => { if (active) send({type:'message_end'}); });
  pi.on('tool_execution_start', event => {
    if (active) send({type:'tool_execution_start',toolCallId:event.toolCallId,toolName:event.toolName,args:event.args});
  });
  pi.on('tool_execution_update', event => {
    if (!active) return;
    const clipped = output(event.partialResult);
    send({type:'tool_execution_update',toolCallId:event.toolCallId,partialResult:clipped.result,tillerTruncated:clipped.truncated});
  });
  pi.on('tool_execution_end', event => {
    if (!active) return;
    const clipped = output(event.result);
    send({type:'tool_execution_end',toolCallId:event.toolCallId,isError:event.isError,result:clipped.result,tillerTruncated:clipped.truncated});
  });
  pi.on('agent_settled', () => { if (active) send({type:'agent_settled'}); active = false; generation++; connecting = false; clearInterval(retry); journal = []; journalBytes = 0; if (socket && !socket.destroyed) socket.end(); socket = undefined; connected = false; });
  pi.on('session_shutdown', () => { active = false; generation++; connecting = false; clearInterval(retry); journal = []; journalBytes = 0; if (socket && !socket.destroyed) socket.end(); socket = undefined; connected = false; });
}
