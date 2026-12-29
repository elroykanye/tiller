import { request } from '../../lib/runner';

/** Bound local settings reads so a stalled service leaves a recoverable error. */
export async function boundedSettingsRead<T>(path: string, readRequest?: object, signal?: AbortSignal): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([request<T>(path, readRequest, undefined, controller.signal), new Promise<never>((_, reject) => {
      timer = setTimeout(() => { reject(new Error('Tiller did not respond in time.')); controller.abort(); }, 30_000);
    })]);
  } finally { if (timer) clearTimeout(timer); signal?.removeEventListener('abort', abort); }
}
