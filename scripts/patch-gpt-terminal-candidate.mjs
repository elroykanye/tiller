// Hosted fixture only. This candidate is not included in the desktop bundle.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const file = 'crates/desktop/pi/node_modules/@earendil-works/pi-ai/dist/api/openai-codex-responses.js';
let source = await readFile(file, 'utf8');
const digest = createHash('sha256').update(source).digest('hex');
if (digest !== '339c75c5799ec3baca669114e3779988f819a5479e2b2c43dfa0b0f05b921c92') {
  throw new Error('Unexpected pinned GPT adapter');
}
const loopFile = 'crates/desktop/pi/node_modules/@earendil-works/pi-agent-core/dist/agent-loop.js';
let loopSource = await readFile(loopFile, 'utf8');
if (createHash('sha256').update(loopSource).digest('hex') !== '22ee81f9977e211044c1ad41a763876c793ca7fc1c5b39b9fa7f76f3cb281129') {
  throw new Error('Unexpected pinned Pi agent loop');
}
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
await writeFile(file, source);
await writeFile(loopFile, loopSource);
