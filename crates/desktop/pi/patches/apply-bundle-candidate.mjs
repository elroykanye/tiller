// Candidate only: port the reviewed modular hooks into the pinned Pi 1.4.0 bundled chunks.
// The build is not wired to this script until both paths are independently reviewed and tested.
import { createHash } from 'node:crypto';
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
if (!process.argv[2]) throw new Error('An isolated npm staging directory is required');
const stage = resolve(process.argv[2]);
const stageStat = await lstat(stage);
if (!stageStat.isDirectory() || stageStat.isSymbolicLink() || (stageStat.mode & 0o077) !== 0 ||
    (typeof process.getuid === 'function' && stageStat.uid !== process.getuid())) throw new Error('Pi staging directory must be private and owned');
const realStage = await realpath(stage);
async function safeFile(relative) {
  let current = stage;
  const parts = relative.split('/');
  if (parts.some(part => !part || part === '.' || part === '..')) throw new Error('Invalid Pi staging path');
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const info = await lstat(current);
    if (info.isSymbolicLink() || (index === parts.length - 1 ? !info.isFile() : !info.isDirectory())) throw new Error('Linked or invalid Pi staging path');
  }
  if (!(await realpath(current)).startsWith(realStage + sep)) throw new Error('Pi path escapes its staging tree');
  return current;
}
const corePath = await safeFile('node_modules/@earendil-works/pi-coding-agent/dist/bundle/chunks/chunk-MM3LKT73.js');
const lazyPath = await safeFile('node_modules/@earendil-works/pi-coding-agent/dist/bundle/chunks/chunk-4GGCU36O.js');
let core = await readFile(corePath, 'utf8');
let lazy = await readFile(lazyPath, 'utf8');
const digest = text => createHash('sha256').update(text).digest('hex');
if (digest(core) !== 'aa4c8b091657bda611f6fd58343561fa44cda1070ae4cd5dbd09ffe1d9a34aab' ||
    digest(lazy) !== '375a2f235e159c680f0b44eb4135ed1dc79cf3f51bff3fe0b2cba29ed1be5029') {
  throw new Error('Bundled Pi 1.4.0 chunk digest mismatch');
}
const modular = await readFile(await safeFile('node_modules/@earendil-works/pi-coding-agent/dist/core/agent-session.js'), 'utf8');
const modularLazy = await readFile(await safeFile('node_modules/@earendil-works/pi-ai/dist/api/lazy.js'), 'utf8');
const manifest = JSON.parse(await readFile(join(here, 'pi-turn-owner-1.4.0-modular.manifest.json'), 'utf8'));
const expectedTargets = [
  'pi-coding-agent/dist/core/agent-session.js', 'pi-coding-agent/dist/modes/rpc/rpc-mode.js',
  'pi-coding-agent/dist/core/extensions/loader.js', 'pi-coding-agent/dist/core/extensions/runner.js',
  'pi-agent-core/dist/agent.js', 'pi-agent-core/dist/agent-loop.js',
  'pi-coding-agent/dist/core/model-runtime.js', 'pi-ai/dist/api/lazy.js',
];
if (JSON.stringify(Object.keys(manifest.postimage_sha256 ?? {})) !== JSON.stringify(expectedTargets)) throw new Error('Unexpected modular Pi postimage manifest');
for (const [name, expected] of Object.entries(manifest.postimage_sha256 ?? {})) {
  const file = await safeFile(`node_modules/@earendil-works/${name}`);
  if (digest(await readFile(file, 'utf8')) !== expected) throw new Error(`Patched modular Pi source digest mismatch: ${name}`);
}
const between = (text, start, end) => {
  const a = text.indexOf(start), b = text.indexOf(end, a + start.length);
  if (a < 0 || b < 0 || text.indexOf(start, a + 1) >= 0) throw new Error(`Missing or duplicate modular anchor: ${start}`);
  return text.slice(a + start.length, b);
};
const replace = (text, old, replacement) => {
  const at = text.indexOf(old);
  if (at < 0 || text.indexOf(old, at + old.length) >= 0) throw new Error(`Missing or duplicate bundled anchor: ${old.slice(0, 90)}`);
  return text.slice(0, at) + replacement + text.slice(at + old.length);
};
const ownerInit = between(modular, '        this.agent = config.agent;\n', '        this.sessionManager = config.sessionManager;');
const ownerMethods = between(modular, '    _tillerSetRequestScope(', '    async abort() {');
core = replace(core, 'constructor(config){this.agent=config.agent,this.sessionManager=', `constructor(config){this.agent=config.agent;${ownerInit}this.sessionManager=`);
core = replace(core, 'this._emit({type:"agent_settled",aborted})', '(this._emit({type:"agent_settled",aborted,operationId:aborted?this._tillerAbortedOperation:this._tillerReceiptOperation}),this._tillerOperation=void 0,this._tillerReceiptOperation=void 0,this._tillerAbortedOperation=void 0)');
core = replace(core, 'entryId&&this._entryIdsByMessage.set(event.message,entryId),event.message.role==="assistant"){', 'entryId&&this._entryIdsByMessage.set(event.message,entryId),entryId&&event.message.role==="assistant"&&this._tillerReceiptOperation&&this._emit({type:"operation_message_persisted",operationId:this._tillerReceiptOperation,entryId,stopReason:event.message.stopReason}),event.message.role==="assistant"){');
core = replace(core, 'async _startRun(trigger,onStarted){this._isAgentRunActive=!0,this._agentRunAbortRequested=!1;', 'async _startRun(trigger,onStarted){if(trigger.tillerOperationId&&trigger.tillerOperationId!==this._tillerReservation)throw new Error("stale_operation");let operationId=trigger.tillerOperationId??globalThis.crypto.randomUUID();this._tillerReservation=void 0;this._tillerOperation=this._tillerAbortPending?void 0:operationId;this._tillerReceiptOperation=operationId;this._isAgentRunActive=!0;if(this._tillerOperation)this._emit({type:"operation_started",operationId:this._tillerOperation,requestId:trigger.tillerRequestId});this._agentRunAbortRequested=!1;');
core = replace(core, 'catch(error){throw this._isAgentRunActive=!1,this._flushPendingBashMessages(),this._flushPendingCustomMessages(),this._resolveIdleWaitIfIdle(),error}this._flushPendingBashMessages()', 'catch(error){throw this._isAgentRunActive=!1,this._tillerReceiptOperation===operationId&&(this._tillerInvalidate(),this._tillerReceiptOperation=void 0,this._emit({type:"operation_failed",operationId})),this._flushPendingBashMessages(),this._flushPendingCustomMessages(),this._resolveIdleWaitIfIdle(),error}let initiating=messages.filter(message=>message.role===trigger.messageType);initiating.length===1&&this._tillerQueuedOwners.set(initiating[0],{operationId,revision:this._tillerRevision});this._flushPendingBashMessages()');
core = replace(core, 'async prompt(text,options){if(this._isEmittingAgentSettled)', 'async prompt(text,options){if(this._tillerAbortPending)await this._tillerStopFinished;if(options?.source==="extension")this._tillerInvalidate();if(this._isEmittingAgentSettled)');
core = replace(core, 'this._startRun({messageType:"user",prompt:expandedText,images:currentImages},()=>preflightResult?.("started"))', 'this._startRun({messageType:"user",prompt:expandedText,images:currentImages,tillerOperationId:options?.tillerOperationId,tillerRequestId:options?.tillerRequestId},()=>preflightResult?.("started"))');
for (const method of ['Steer', 'FollowUp']) core = replace(core, `async _queue${method}(text,images){`, `async _queue${method}(text,images){if(this._tillerAbortPending){await this._tillerStopFinished;if(this.isIdle)throw new Error("operation_stopped_resend_instruction");}`);
core = replace(core, 'async sendCustomMessage(message,options){', 'async sendCustomMessage(message,options){if(this._tillerAbortPending)await this._tillerStopFinished;this._tillerInvalidate();');
core = replace(core, 'get resourceLoader(){return this._resourceLoader}async abort(){', `get resourceLoader(){return this._resourceLoader}_tillerSetRequestScope(${ownerMethods}    async abort(){`);
core = replace(core, 'runner.bindCore({sendMessage:', 'runner.bindCore({sendMessageAccepted:(message,options)=>{if(this._tillerAbortPending)return Promise.reject(new Error("operation_stopping"));return this.sendCustomMessage(message,options)},sendMessage:');
core = replace(core, 'this.runtime.sendMessage=actions.sendMessage,this.runtime.sendUserMessage=', 'this.runtime.sendMessage=actions.sendMessage,this.runtime.sendMessageAccepted=actions.sendMessageAccepted,this.runtime.sendUserMessage=');
core = replace(core, 'runtime={sendMessage:notInitialized,sendUserMessage:notInitialized,', 'runtime={sendMessage:notInitialized,sendMessageAccepted:notInitialized,sendUserMessage:notInitialized,');
core = replace(core, 'sendMessage(message,options){assertActive(),runtime.sendMessage(message,options)},sendUserMessage', 'sendMessage(message,options){assertActive(),runtime.sendMessage(message,options)},sendMessageAccepted(message,options){return assertActive(),runtime.sendMessageAccepted(message,options)},sendUserMessage');
core = replace(core, 'case"prompt":{let preflightSucceeded=!1;session.prompt(command.message,{images:command.images,streamingBehavior:command.streamingBehavior,source:"rpc",preflightResult:disposition=>{preflightSucceeded=!0,output(success(id,"prompt",{disposition}))}}).catch(e=>{preflightSucceeded||output(error(id,"prompt",e.message))});return}', 'case"prompt":{let preflightSucceeded=!1,tillerOperationId=session.tillerReservePrompt(command.message);session.prompt(command.message,{images:command.images,streamingBehavior:command.streamingBehavior,source:"rpc",tillerOperationId,tillerRequestId:id,preflightResult:disposition=>{preflightSucceeded=!0,output(success(id,"prompt",{disposition,operationId:disposition==="started"?tillerOperationId:void 0}))}}).then(()=>session.tillerReleaseReservation(tillerOperationId)).catch(e=>{session.tillerReleaseReservation(tillerOperationId);preflightSucceeded||output(error(id,"prompt",e.message))});return}');
core = replace(core, 'case"abort":return await session.abort(),success(id,"abort");', 'case"abort_if_current":return await session.tillerAbortIfCurrent(command.expectedOperationId),success(id,"abort_if_current");case"abort":return await session.abort(),success(id,"abort");');
core = replace(core, 'getApiKey:this.getApiKey,getSteeringMessages:', 'getApiKey:this.getApiKey,tillerRequestScope:this.tillerRequestScope,getSteeringMessages:');
core = replace(core, 'await runLoop(currentContext,newMessages,config,signal,emit,streamFn??getDefaultStreamFn()),newMessages}async function runAgentLoopContinue', 'await runLoop(currentContext,newMessages,config,signal,emit,streamFn??getDefaultStreamFn(),initialMessages),newMessages}async function runAgentLoopContinue');
core = replace(core, 'async function runLoop(initialContext,newMessages,initialConfig,signal,emit,streamFunction){let currentContext=initialContext,config=initialConfig,', 'async function runLoop(initialContext,newMessages,initialConfig,signal,emit,streamFunction,initialInputs=[]){let firstRequest=!0,currentContext=initialContext,config=initialConfig,');
core = replace(core, 'async function prepareToolCall(currentContext,assistantMessage,toolCall,config,signal,tools=currentContext.tools??[]){let tool=', 'async function prepareToolCall(currentContext,assistantMessage,toolCall,config,signal,tools=currentContext.tools??[]){if(signal?.aborted)return{kind:"immediate",result:createErrorToolResult("Operation aborted"),isError:!0};let tool=');
core = replace(core, 'validatedArgs=validateToolArguments(tool,preparedToolCall);if(config.beforeToolCall){', 'validatedArgs=validateToolArguments(tool,preparedToolCall);if(signal?.aborted)return{kind:"immediate",result:createErrorToolResult("Operation aborted"),isError:!0};if(config.beforeToolCall){');
core = replace(core, '}for(let message2 of declareToolChanges(currentContext,[...preparedMessages,...pendingMessages]))', '}let tillerRequestInputs=[...(firstRequest?initialInputs:[]),...preparedMessages,...pendingMessages];firstRequest=!1;for(let message2 of declareToolChanges(currentContext,[...preparedMessages,...pendingMessages]))');
core = replace(core, 'let message=await streamAssistantResponse(currentContext,config,signal,emit,streamFunction);', 'config.tillerRequestInputs=tillerRequestInputs;let message=await streamAssistantResponse(currentContext,config,signal,emit,streamFunction);');
core = replace(core, 'resolvedApiKey=(config.getApiKey?await config.getApiKey(config.model.provider):void 0)||config.apiKey,response=await streamFunction', 'resolvedApiKey=(config.getApiKey?await config.getApiKey(config.model.provider):void 0)||config.apiKey;config.tillerRequestScope?.({inputs:config.tillerRequestInputs??[],messages,llmMessages:llmContext.messages});let response=await streamFunction');
core = replace(core, 'return prepared.provider.stream(prepared.model,transcript,prepared.options)})}complete(model,context,options)', 'return prepared.provider.stream(prepared.model,transcript,prepared.options)},void 0,options?.signal)}complete(model,context,options)');
core = replace(core, 'return this.streamSimple(route.model,context,{...rest,...auth,maxTokens,reasoning})}):lazyStream', 'return this.streamSimple(route.model,context,{...rest,...auth,maxTokens,reasoning})},void 0,options?.signal):lazyStream');
core = replace(core, 'return prepared.provider.streamSimple(prepared.model,transcript,prepared.options)})}completeSimple', 'return prepared.provider.streamSimple(prepared.model,transcript,prepared.options)},void 0,options?.signal)}completeSimple');
const setupError = 'function createSetupErrorMessage' + between(modularLazy, 'function createSetupErrorMessage', 'function hasResult');
const stream = 'function lazyStream' + between(modularLazy, 'export function lazyStream', 'export function lazyApi');
const oldSetup = 'function createSetupErrorMessage' + between(lazy, 'function createSetupErrorMessage', 'function hasResult');
const oldStream = 'function lazyStream' + between(lazy, 'function lazyStream', 'function lazyApi');
lazy = replace(lazy, oldSetup, setupError);
lazy = replace(lazy, oldStream, stream);
// Write only after every exact-version transformation has been prepared successfully.
await writeFile(corePath, core);
await writeFile(lazyPath, lazy);
