// Pi handles the OAuth flow and writes its own credential store.
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { homedir } from 'node:os';

const entry = process.env.WORKBENCH_PI_SDK ||
  join(homedir(), '.pi/agent/install/releases/1.4.0/node_modules/@earendil-works/pi-coding-agent/dist/index.js');
const { ModelRuntime } = await import(pathToFileURL(entry).href);
const runtime = await ModelRuntime.create({ refreshOnCreate: false, allowModelNetwork: false });
if (process.argv[2] === 'status') {
  console.log(JSON.stringify({ connected: (await runtime.listCredentials()).some(
    (credential) => credential.providerId === 'openai-codex' && credential.type === 'oauth',
  ) }));
} else {
  const signal = AbortSignal.timeout(180_000);
  try {
    await runtime.login('openai-codex', 'oauth', {
      signal,
      prompt: async (prompt) => {
        if (prompt.type === 'select') return prompt.options[0].id;
        // Pi's loopback callback completes normal browser login.
        return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
      },
      notify: (event) => {
        if (event.type === 'auth_url') console.log(JSON.stringify({ url: event.url }));
      },
    });
    console.log(JSON.stringify({ connected: true }));
  } catch {
    console.log(JSON.stringify({ error: 'ChatGPT sign-in did not finish. Try Connect again.' }));
    process.exitCode = 1;
  }
}
