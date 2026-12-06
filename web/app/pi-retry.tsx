'use client';

import { useEffect, useState } from 'react';
import { Button, Flex, Text } from '@radix-ui/themes';
import { request } from './workspace';

const reasons = {
  rate_limited: 'The provider is rate limiting requests',
  timeout: 'The provider request timed out',
  provider_unavailable: 'The provider is temporarily unavailable',
  connection: 'The connection to the provider dropped',
  temporary_failure: 'The provider returned a temporary error',
};

export type PiRetry = {
  id: string;
  attempt: number;
  max_attempts: number;
  next_attempt_at_ms: number;
  reason: keyof typeof reasons;
};

export function PiRetryNotice({retry, busy, onCancel}: {
  retry: PiRetry;
  busy: boolean;
  onCancel: (id: string) => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, []);
  const remaining = Math.max(0, Math.ceil((retry.next_attempt_at_ms - now) / 1000));
  return <Flex gap="2" align="center" wrap="wrap">
    <Text size="2" color="amber">
      <span role="status">{reasons[retry.reason] ?? reasons.temporary_failure}. Retry {retry.attempt} of {retry.max_attempts}</span>
      {remaining > 0 ? ` in ${remaining}s` : ' starting…'}
    </Text>
    {remaining > 0 && <Button type="button" variant="soft" size="1" color="amber" disabled={busy}
      onClick={() => onCancel(retry.id)}>Cancel retry</Button>}
  </Flex>;
}

export function RunPiRetry({id, onError, onCancelled}: {
  id: string;
  onError: (problem: unknown) => void;
  onCancelled: () => void;
}) {
  const [retry, setRetry] = useState<PiRetry>();
  const [busy, setBusy] = useState(false);
  const endpoint = `runs/${id}/live-retry`;
  useEffect(() => {
    const abort = new AbortController();
    let timer: number;
    async function poll() {
      try {
        const value = await request<{retry: PiRetry | null}>(endpoint, undefined, undefined, abort.signal);
        if (!abort.signal.aborted) setRetry(previous => previous?.id === value.retry?.id ? previous : value.retry ?? undefined);
      } catch {
        if (!abort.signal.aborted) setRetry(undefined);
      }
      if (!abort.signal.aborted) timer = window.setTimeout(poll, 350);
    }
    void poll();
    return () => {
      abort.abort();
      window.clearTimeout(timer);
    };
  }, [endpoint]);
  async function cancel(retryId: string) {
    setBusy(true);
    try {
      await request(endpoint, {retry_id: retryId});
      setRetry(undefined);
      onCancelled();
    } catch (problem) {
      onError(problem);
    } finally {
      setBusy(false);
    }
  }
  return retry && <Flex px="3" py="2">
    <PiRetryNotice key={retry.id} retry={retry} busy={busy} onCancel={id => void cancel(id)}/>
  </Flex>;
}
