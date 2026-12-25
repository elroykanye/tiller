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
await writeFile(file, source);
await writeFile(loopFile, loopSource);
await writeFile(bundleFile, bundle);
