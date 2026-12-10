const MAX_MESSAGE_BYTES = 8_000;

export const MESSAGE_LIMIT_NOTICE = 'The message limit is 8,000 bytes. Shorten this draft to send it.';

export function messageExceedsLimit(text: string): boolean {
  return new TextEncoder().encode(text.trim()).byteLength > MAX_MESSAGE_BYTES;
}
