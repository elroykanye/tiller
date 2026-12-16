// Every model provider Pi knows, signed in or not, as one JSON line. Only these fields leave Pi's registry: a provider's
// configuration may carry secret headers or URLs. First import: reads and closes the provider-key fd.
import './provider-keys.mjs';
import {pathToFileURL} from 'node:url';

const {ModelRuntime} = await import(pathToFileURL(process.env.WORKBENCH_PI_SDK).href);
const runtime = await ModelRuntime.create({allowModelNetwork: false});
const usable = new Map();
for (const {provider} of await runtime.getAvailable()) usable.set(provider, (usable.get(provider) ?? 0) + 1);
process.stdout.write(JSON.stringify(runtime.getProviders().map(({id, name, auth}) => ({
  id, name, acceptsKey: auth?.apiKey !== undefined,
  models: runtime.getModels(id).length,
  // Models Pi would offer now. 0 beside a saved key means Pi needs more than the key for this provider.
  available: usable.get(id) ?? 0,
}))) + '\n');
