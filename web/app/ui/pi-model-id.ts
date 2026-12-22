// Mirrors the runtime service's provider/model validation for compaction overrides.
export function validCompactionModel(value: string): boolean {
  return new TextEncoder().encode(value).length <= 200
    && /^[a-zA-Z0-9_.:@~\-]+\/[a-zA-Z0-9_.:/@~\-]+$/.test(value)
    && !['__proto__', 'constructor', 'prototype'].includes(value.split('/')[0]);
}
