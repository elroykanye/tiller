// Compose with the verified Pi ownership patch in a private disposable stage.
import { createHash } from 'node:crypto';
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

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
const file = await safeFile('node_modules/@earendil-works/pi-ai/dist/api/openai-codex-responses.js');
let source = await readFile(file, 'utf8');
const digest = createHash('sha256').update(source).digest('hex');
if (digest !== '339c75c5799ec3baca669114e3779988f819a5479e2b2c43dfa0b0f05b921c92') {
  throw new Error('Unexpected pinned GPT adapter');
}
const loopFile = await safeFile('node_modules/@earendil-works/pi-agent-core/dist/agent-loop.js');
let loopSource = await readFile(loopFile, 'utf8');
if (createHash('sha256').update(loopSource).digest('hex') !== 'd2fafd48734c80281ea9aac1668a4936456109b7cb586a110a3aa0ace029f943') {
  throw new Error('Unexpected pinned Pi agent loop');
}
const bundleFile = await safeFile('node_modules/@earendil-works/pi-coding-agent/dist/bundle/chunks/openai-codex-responses-JQR3IK2C.js');
let bundle = await readFile(bundleFile, 'utf8');
if (createHash('sha256').update(bundle).digest('hex') !== 'c4ad0deeb305feb114f7f546bbe20db31ef73af6036fdc3d6a763c558c106c67') throw new Error('Unexpected pinned bundled GPT adapter');
function replaceOnce(before, after) {
  const position = source.indexOf(before);
  if (position < 0 || source.indexOf(before, position + before.length) !== -1) {
    throw new Error(`Missing or repeated GPT adapter anchor: ${before.slice(0, 80)}`);
  }
  source = source.slice(0, position) + after + source.slice(position + before.length);
}

replaceOnce('    const stream = new AssistantMessageEventStream();\n    const normalizedContext',
  '    const stream = new AssistantMessageEventStream();\n    let terminalObserved = false;\n    options = { ...options, tillerTerminal: () => { if (!options.signal?.aborted) terminalObserved = true; } };\n    const normalizedContext');
replaceOnce('                    websocketStarted = false;\n                    try {',
  '                    websocketStarted = false;\n                    terminalObserved = false;\n                    try {');
replaceOnce('            const compressedBody = compressRequestBodyZstd(bodyJson);',
  '            terminalObserved = false;\n            const compressedBody = compressRequestBodyZstd(bodyJson);');
replaceOnce('                        if (options?.signal?.aborted) {\n                            throw new Error("Request was aborted");\n                        }\n                        assertSuccessfulOutput(output);',
  '                        if (options?.signal?.aborted && !terminalObserved) {\n                            throw new Error("Request was aborted");\n                        }\n                        assertSuccessfulOutput(output);');
replaceOnce('            if (options?.signal?.aborted) {\n                throw new Error("Request was aborted");\n            }\n            assertSuccessfulOutput(output);',
  '            if (options?.signal?.aborted && !terminalObserved) {\n                throw new Error("Request was aborted");\n            }\n            assertSuccessfulOutput(output);');
replaceOnce('            output.stopReason = options?.signal?.aborted ? "aborted" : "error";',
  '            output.stopReason = options?.signal?.aborted && !terminalObserved ? "aborted" : "error";');
replaceOnce('mapCodexEvents(parseSSE(response, options?.signal), output, model, options?.onProviderStreamEvent)',
  'mapCodexEvents(parseSSE(response, options?.signal), output, model, options?.onProviderStreamEvent, options?.tillerTerminal)');
replaceOnce('mapCodexEvents(parseWebSocket(socket, options?.signal, idleTimeoutMs), output, model, options?.onProviderStreamEvent)',
  'mapCodexEvents(parseWebSocket(socket, options?.signal, idleTimeoutMs), output, model, options?.onProviderStreamEvent, options?.tillerTerminal)');
replaceOnce('async function* mapCodexEvents(events, output, model, onProviderStreamEvent) {\n    for await (const event of events) {\n        try {',
  `async function* mapCodexEvents(events, output, model, onProviderStreamEvent, onTerminal) {
    for await (const event of events) {
        const terminalType = ["response.completed", "response.done", "response.incomplete", "response.failed", "error"].includes(event.type);
        if (terminalType) onTerminal?.();
        try {`);
replaceOnce('            const response = event.response;\n            if (typeof response?.end_turn === "boolean") {',
  `            const response = event.response;
            if (!response || !["completed", "incomplete", "failed", "cancelled"].includes(response.status)) {
                throw new Error("Codex terminal frame has invalid response status");
            }
            if ((type === "response.completed" && response.status !== "completed") ||
                (type === "response.incomplete" && response.status !== "incomplete")) {
                throw new Error("Codex terminal frame conflicts with response status");
            }
            if (typeof response?.end_turn === "boolean") {`);
const guardAnchor = 'async function prepareToolCall(currentContext, assistantMessage, toolCall, config, signal, tools = currentContext.tools ?? []) {\n    const tool = tools.find((t) => t.name === toolCall.name);';
const guardPosition = loopSource.indexOf(guardAnchor);
if (guardPosition < 0 || loopSource.indexOf(guardAnchor, guardPosition + guardAnchor.length) !== -1) {
  throw new Error('Missing or repeated Pi tool preparation anchor');
}
loopSource = loopSource.slice(0, guardPosition) + guardAnchor.replace(
  '    const tool = tools.find',
  '    if (signal?.aborted) return { kind: "immediate", result: createErrorToolResult("Operation aborted"), isError: true };\n    const tool = tools.find',
) + loopSource.slice(guardPosition + guardAnchor.length);
const hookAnchor = '        const validatedArgs = validateToolArguments(tool, preparedToolCall);\n        if (config.beforeToolCall) {';
const hookPosition = loopSource.indexOf(hookAnchor);
if (hookPosition < 0 || loopSource.indexOf(hookAnchor, hookPosition + hookAnchor.length) !== -1) {
  throw new Error('Missing or repeated Pi pre-tool hook anchor');
}
loopSource = loopSource.slice(0, hookPosition) + hookAnchor.replace(
  '        if (config.beforeToolCall) {',
  '        if (signal?.aborted) return { kind: "immediate", result: createErrorToolResult("Operation aborted"), isError: true };\n        if (config.beforeToolCall) {',
) + loopSource.slice(hookPosition + hookAnchor.length);
function replaceBundle(before, after, count = 1) {
  const parts = bundle.split(before);
  if (parts.length !== count + 1) throw new Error(`Unexpected bundled GPT anchor count: ${before.slice(0, 80)}`);
  bundle = parts.join(after);
}
replaceBundle('var stream=(model,context,options)=>{let stream2=new AssistantMessageEventStream,normalizedContext=',
  'var stream=(model,context,options)=>{let terminalObserved=!1;options={...options,tillerTerminal:()=>{options.signal?.aborted||(terminalObserved=!0)}};let stream2=new AssistantMessageEventStream,normalizedContext=');
replaceBundle('for(;;){websocketStarted=!1;try{if(await processWebSocketStream(',
  'for(;;){websocketStarted=!1;terminalObserved=!1;try{if(await processWebSocketStream(');
replaceBundle('let compressedBody=compressRequestBodyZstd(bodyJson);',
  'terminalObserved=!1;let compressedBody=compressRequestBodyZstd(bodyJson);');
replaceBundle('grammarToolInputProperties,options),options?.signal?.aborted)throw new Error("Request was aborted");assertSuccessfulOutput(output)',
  'grammarToolInputProperties,options),options?.signal?.aborted&&!terminalObserved)throw new Error("Request was aborted");assertSuccessfulOutput(output)', 2);
replaceBundle('output.stopReason=options?.signal?.aborted?"aborted":"error"',
  'output.stopReason=options?.signal?.aborted&&!terminalObserved?"aborted":"error"');
replaceBundle('mapCodexEvents(parseSSE(response,options?.signal),output,model,options?.onProviderStreamEvent)',
  'mapCodexEvents(parseSSE(response,options?.signal),output,model,options?.onProviderStreamEvent,options?.tillerTerminal)');
replaceBundle('mapCodexEvents(parseWebSocket(socket,options?.signal,idleTimeoutMs),output,model,options?.onProviderStreamEvent)',
  'mapCodexEvents(parseWebSocket(socket,options?.signal,idleTimeoutMs),output,model,options?.onProviderStreamEvent,options?.tillerTerminal)');
replaceBundle('async function*mapCodexEvents(events,output,model,onProviderStreamEvent){for await(let event of events){try{',
  'async function*mapCodexEvents(events,output,model,onProviderStreamEvent,onTerminal){for await(let event of events){["response.completed","response.done","response.incomplete","response.failed","error"].includes(event.type)&&onTerminal?.();try{');
replaceBundle('let response=event.response;typeof response?.end_turn=="boolean"',
  'let response=event.response;if(!response||!["completed","incomplete","failed","cancelled"].includes(response.status))throw new Error("Codex terminal frame has invalid response status");if(type==="response.completed"&&response.status!=="completed"||type==="response.incomplete"&&response.status!=="incomplete")throw new Error("Codex terminal frame conflicts with response status");typeof response?.end_turn=="boolean"');
// This additive mail handoff runs only after the pinned ownership and GPT
// inputs above have passed their existing integrity checks.
const sessionFile = await safeFile('node_modules/@earendil-works/pi-coding-agent/dist/core/agent-session.js');
let session = await readFile(sessionFile, 'utf8');
const rpcFile = await safeFile('node_modules/@earendil-works/pi-coding-agent/dist/modes/rpc/rpc-mode.js');
let rpc = await readFile(rpcFile, 'utf8');
if (createHash('sha256').update(rpc).digest('hex') !== 'c6fa9b9be113283f71be4a1bfdd8d248ad6f01886e556b6b75a824c71a8b342a') throw new Error('Unexpected pinned modular Pi RPC');
const sessionBundleFile = await safeFile('node_modules/@earendil-works/pi-coding-agent/dist/bundle/chunks/chunk-MM3LKT73.js');
let sessionBundle = await readFile(sessionBundleFile, 'utf8');
if (createHash('sha256').update(session).digest('hex') !== 'b87b7ed26b703d6af3655b075f764f981009ecadad2313bd3cee54c918f0b866') throw new Error('Unexpected pinned modular Pi session');
function replaceSession(before, after) {
  const parts = session.split(before);
  if (parts.length !== 2) throw new Error(`Unexpected modular mail anchor: ${before.slice(0, 80)}`);
  session = parts.join(after);
}
function replaceSessionBundle(before, after) {
  const parts = sessionBundle.split(before);
  if (parts.length !== 2) throw new Error(`Unexpected bundled mail anchor: ${before.slice(0, 80)}`);
  sessionBundle = parts.join(after);
}
const rpcShutdown = 'shutdownHandler: () => {\n                shutdownRequested = true;\n            },';
if (rpc.split(rpcShutdown).length !== 2) throw new Error('Unexpected modular RPC shutdown anchor');
rpc = rpc.replace(rpcShutdown, 'shutdownHandler: () => {\n                shutdownRequested = true;\n                if (process.env.TILLER_NATIVE_SURFACE === "headless") setImmediate(() => { if (shuttingDown) return; if (session.isIdle) void checkShutdownRequested(); else { shutdownRequested = false; process.emit("tiller:headless-shutdown-cancelled"); } });\n            },');
replaceSessionBundle('shutdownHandler:()=>{shutdownRequested=!0},onError:err=>', 'shutdownHandler:()=>{shutdownRequested=!0,process.env.TILLER_NATIVE_SURFACE==="headless"&&setImmediate(()=>{shuttingDown||(session.isIdle?checkShutdownRequested():(shutdownRequested=!1,process.emit("tiller:headless-shutdown-cancelled")))})},onError:err=>');
const mailScopeBefore = '        let inputIds;\n        let revision;';
const mailScopeAfter = `        // Mail settlement is tracked independently of single-owner Stop.
        // Only inputs actually present in this provider projection qualify.
        const mailInputs = relevant.filter(message => message.customType === "tiller.delivery" &&
            typeof message.details?.key === "string" && typeof message.details?.tillerMailNonce === "string");
        const mailInputsPersisted = mailInputs.every(message => persistedIds.has(this._entryIdsByMessage.get(message)));
        // Native-owner legitimately filters system tool declarations for the
        // current session profile. Permit only ordered removal of those tools;
        // retain exact comparison of all message content and provider input.
        const orderedSubset = (original = [], filtered = []) => {
            if (!Array.isArray(original) || !Array.isArray(filtered)) return false;
            let index = 0;
            for (const item of original) if (index < filtered.length && JSON.stringify(item) === JSON.stringify(filtered[index])) index++;
            return index === filtered.length;
        };
        const mailProjectionMatches = projection.messages.length === messages.length && projection.messages.every((original, index) => {
            const actual = messages[index];
            if (original.role !== "system" || actual?.role !== "system") return JSON.stringify(original) === JSON.stringify(actual);
            const { toolsAdded: oldAdded, toolsRemoved: oldRemoved, ...oldRest } = original;
            const { toolsAdded: newAdded, toolsRemoved: newRemoved, ...newRest } = actual;
            return JSON.stringify(oldRest) === JSON.stringify(newRest) && orderedSubset(oldAdded, newAdded) && orderedSubset(oldRemoved, newRemoved);
        });
        const mailProviderMatches = JSON.stringify(convertToLlm(messages)) === JSON.stringify(llmMessages);
        if (!mailProjectionMatches || !mailProviderMatches || !mailInputsPersisted) this._tillerMailScope = undefined;
        else if (mailInputs.length) {
            const prior = this._tillerMailScope?.deliveries ?? [];
            this._tillerMailScope = { operationId: this._tillerMailScope?.operationId ?? globalThis.crypto.randomUUID(),
                deliveries: [...prior, ...mailInputs.map(message => ({key: message.details.key, nonce: message.details.tillerMailNonce}))] };
        }
        let inputIds;
        let revision;`;
replaceSession(mailScopeBefore, mailScopeAfter);
replaceSessionBundle(mailScopeBefore, mailScopeAfter);
replaceSession('const operationId = trigger.tillerOperationId ?? globalThis.crypto.randomUUID();\n        this._tillerReservation = undefined;',
  'const operationId = trigger.tillerOperationId ?? globalThis.crypto.randomUUID();\n        this._tillerMailScope = undefined;\n        this._tillerReservation = undefined;');
replaceSessionBundle('let operationId=trigger.tillerOperationId??globalThis.crypto.randomUUID();this._tillerReservation=void 0;',
  'let operationId=trigger.tillerOperationId??globalThis.crypto.randomUUID();this._tillerMailScope=void 0;this._tillerReservation=void 0;');
replaceSession('const operationId = aborted ? this._tillerAbortedOperation : this._tillerReceiptOperation;\n            this._emit({ type: "agent_settled", aborted, operationId });',
  'const operationId = aborted ? this._tillerAbortedOperation : this._tillerReceiptOperation;\n            this._emit({ type: "agent_settled", aborted, operationId });\n            if (this._tillerMailScope) process.emit("tiller:mail-settled", this._tillerMailScope);\n            this._tillerMailScope = undefined;');
replaceSessionBundle('this._emit({type:"agent_settled",aborted,operationId:aborted?this._tillerAbortedOperation:this._tillerReceiptOperation})',
  '(this._emit({type:"agent_settled",aborted,operationId:aborted?this._tillerAbortedOperation:this._tillerReceiptOperation}),this._tillerMailScope&&process.emit("tiller:mail-settled",this._tillerMailScope),this._tillerMailScope=void 0)');
replaceSession('await this._extensionRunner.emit({ type: "agent_settled", aborted });',
  'await this._extensionRunner.emit({ type: "agent_settled", aborted, tillerMailDeliveries: this._tillerMailScope?.deliveries ?? [] });');
replaceSessionBundle('this._extensionRunner.emit({type:"agent_settled",aborted})',
  'this._extensionRunner.emit({type:"agent_settled",aborted,tillerMailDeliveries:this._tillerMailScope?.deliveries??[]})');
await writeFile(file, source);
await writeFile(loopFile, loopSource);
await writeFile(bundleFile, bundle);
await writeFile(sessionBundleFile, sessionBundle);
await writeFile(sessionFile, session);
await writeFile(rpcFile, rpc);
