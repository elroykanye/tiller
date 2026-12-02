'use client';

import { useEffect, useState } from 'react';
import { Button, Code, Flex, Text } from '@radix-ui/themes';
import { HardDrive } from 'lucide-react';
import { Dialog, request } from './workspace';

type Checkout = {
  place: 'live' | 'preserved' | 'cleanup' | 'missing';
  location: string | null;
  bytes: number | null;
  can_change: boolean;
  can_delete: boolean;
};
type Action = 'preserve' | 'restore' | 'delete';

const checkoutLabels: Record<Checkout['place'], string> = {
  live: 'In run folder',
  preserved: 'Preserved',
  cleanup: 'Cleanup incomplete',
  missing: 'Checkout unavailable',
};

function formatBytes(bytes: number) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let index = 0;
  while (bytes >= 1024 && index < units.length - 1) {
    bytes /= 1024;
    index++;
  }
  return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(bytes)} ${units[index]}`;
}

export function ManageCheckoutButton({ runId, onChanged }: { runId: string; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button size="1" variant="ghost" color="gray" onClick={() => setOpen(true)}>
      <HardDrive size={13}/> Manage checkout
    </Button>
    {open && <CheckoutStorage key={runId} runId={runId} onChanged={onChanged} onClose={() => setOpen(false)}/>}
  </>;
}

function CheckoutStorage({ runId, onChanged, onClose }: { runId: string; onChanged: () => void; onClose: () => void }) {
  const endpoint = `runs/${runId}/checkout`;
  const [info, setInfo] = useState<Checkout>();
  const [problem, setProblem] = useState('');
  const [pending, setPending] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let current = true;
    void request<Checkout>(endpoint).then(result => {
      if (current) setInfo(result);
    }).catch((error: Error) => {
      if (current) setProblem(error.message);
    });
    return () => { current = false; };
  }, [endpoint, refresh]);

  async function change(action: Action) {
    setPending(true);
    setProblem('');
    try {
      await request(endpoint, { action, ...(action === 'delete' ? { confirm: true } : {}) });
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      setConfirmDelete(false);
      setInfo(undefined);
      setRefresh(value => value + 1);
      setPending(false);
      onChanged();
    }
  }

  return <Dialog title="Manage run checkout" onClose={() => { if (!pending) onClose(); }}>
    <Flex direction="column" gap="3" role="region" aria-label="Checkout storage">
      <Flex direction="column" gap="1">
        <Text size="2" weight="medium" role="status" aria-label="Checkout storage status">
          {pending ? 'Updating checkout…' : info ? checkoutLabels[info.place] : problem ? 'Checkout storage unavailable' : 'Reading checkout storage…'}
        </Text>
        {info?.location && <>
          <Code size="1" style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{info.location}</Code>
          <Text size="1" color="gray">{info.bytes === null ? 'Disk size unavailable' : `${formatBytes(info.bytes)} on disk`}</Text>
        </>}
      </Flex>
      {problem && <Text size="2" color="red" role="alert">{problem}</Text>}
      {info?.place === 'live' && <Text size="2" color="gray">Preserve the checkout to keep its files and Git history for later. Close any external terminals using this folder before moving it.</Text>}
      {info?.place === 'preserved' && <Text size="2" color="gray">Restore this copy to review the checkout. Cancel an unfinished run before deleting its checkout.</Text>}
      {info?.place === 'cleanup' && <Text size="2" color="gray">Retry cleanup to remove the remaining checkout files.</Text>}
      {info?.location && !info.can_change && <Text size="2" color="gray">Wait for the run to stop before moving its checkout.</Text>}
      {confirmDelete && <Text size="2" color="red">Permanently remove this isolated checkout and any changes still held there? Files in the working project and the run record will be kept.</Text>}
      <Flex gap="2" wrap="wrap">
        {info?.location && !info.can_change && <Button size="2" variant="ghost" color="gray" onClick={() => setRefresh(value => value + 1)}>Refresh</Button>}
        {confirmDelete ? <>
          <Button size="2" variant="soft" color="gray" disabled={pending} onClick={() => setConfirmDelete(false)}>Keep checkout</Button>
          <Button size="2" color="red" disabled={pending} onClick={() => void change('delete')}>Permanently delete checkout</Button>
        </> : <>
          {info?.place === 'live' && <Button size="2" disabled={pending || !info.can_change} onClick={() => void change('preserve')}>Preserve checkout</Button>}
          {info?.place === 'preserved' && <Button size="2" disabled={pending || !info.can_change} onClick={() => void change('restore')}>Restore checkout</Button>}
          {info?.can_delete && (info.place === 'preserved' || info.place === 'cleanup') &&
            <Button size="2" variant="soft" color="red" disabled={pending} onClick={() => setConfirmDelete(true)}>{info.place === 'cleanup' ? 'Retry cleanup' : 'Delete checkout'}</Button>}
        </>}
      </Flex>
    </Flex>
  </Dialog>;
}
