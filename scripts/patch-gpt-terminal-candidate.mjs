// Hosted fixture only. This candidate is not included in the desktop bundle.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const file = 'crates/desktop/pi/node_modules/@earendil-works/pi-ai/dist/api/openai-codex-responses.js';
let source = await readFile(file, 'utf8');
const digest = createHash('sha256').update(source).digest('hex');
if (digest !== '339c75c5799ec3baca669114e3779988f819a5479e2b2c43dfa0b0f05b921c92') {
  throw new Error('Unexpected pinned GPT adapter');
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
await writeFile(file, source);
