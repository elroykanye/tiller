'use client';

import { useEffect, useState } from 'react';
import { Badge, Button, Flex, ScrollArea, Text, TextArea } from '@radix-ui/themes';
import { Choice, Dialog, request, type ProjectReference, type Provider } from './workspace';

type Prepared = { text: string; version: string; fresh: boolean; native?:boolean };

export function ChatInputPreview({ chatId, draft, model, references, onClose, onSent, onTrimmed }: {
  chatId: string; draft: string; model: Provider; references: ProjectReference[];
  onClose: () => void; onSent: () => void; onTrimmed: () => void;
}) {
  const [result, setPrepared] = useState<{input:Prepared;key:string}>();
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [trimming, setTrimming] = useState(false);
  const [compacting, setCompacting] = useState(false);
  const [compactionNote, setCompactionNote] = useState('');
  const [keep, setKeep] = useState('0');
  const [notice, setNotice] = useState('');
  const endpoint = `chats/${chatId}`;
  const text = draft.trim();
  const key = JSON.stringify([model,text,references]);
  const prepared = result?.key===key ? result.input : undefined;

  useEffect(() => {
    if (!text) return;
    let current = true;
    void request<Prepared>(`${endpoint}/context/preview`, { text, model, references }).then(value => {
      if (current) setPrepared({input:value,key});
    }).catch((error: Error) => {
      if (current) setProblem(error.message);
    });
    return () => { current = false; };
  }, [endpoint, text, model, references, refresh, key]);

  async function compact() {
    if(busy)return;
    setBusy(true);
    setProblem('');
    try {
      await request(`${endpoint}/context/compact`,{instructions:compactionNote.trim()});
      onTrimmed();
      onClose();
    } catch(error) {
      setProblem((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function trim() {
    if (busy) return;
    setBusy(true);
    setProblem('');
    try {
      const result = await request<{kept:number}>(`${endpoint}/context/trim`, {keep:Number(keep)});
      setNotice(result.kept === 0 ? 'Fresh Pi session · No earlier chat messages' : `Fresh Pi session · Up to ${result.kept} recent messages`);
      setTrimming(false);
      setPrepared(undefined);
      setRefresh(value => value + 1);
      onTrimmed();
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function send() {
    if (busy || !prepared) return;
    setBusy(true);
    setProblem('');
    try {
      await request(`${endpoint}/messages`, {
        text, chat_model:model, run_model:model, auto:false, manual:false, references, context_version:prepared.version,
      });
      onSent();
    } catch (error) {
      setProblem((error as Error).message);
      setPrepared(undefined);
    } finally {
      setBusy(false);
    }
  }

  return <Dialog title="Chat input preview" subtitle="Review the text Tiller will give Pi for a chat reply." maxWidth="720px" onClose={() => { if (!busy) onClose(); }}>
    <Flex direction="column" gap="3">
      <Flex gap="2" align="center" wrap="wrap">
        <Badge>{model}</Badge>
        {prepared?.fresh && <Badge color="green">Fresh Pi session</Badge>}
        {notice && <Text size="2" color="gray" role="status">{notice}</Text>}
      </Flex>
      <Text size="2" color="gray">{prepared?.fresh
        ? 'Pi still supplies model instructions and tool definitions.'
        : 'A continuing Pi session can add earlier messages. Pi also supplies model instructions and tool definitions.'}</Text>
      {prepared ? <ScrollArea style={{maxHeight:'46vh', border:'1px solid var(--gray-a6)', borderRadius:'var(--radius-2)'}}>
        <pre aria-label="Prepared chat input" style={{margin:0,padding:12,whiteSpace:'pre-wrap',overflowWrap:'anywhere',fontSize:13}}>{prepared.text}</pre>
      </ScrollArea> : !problem && <Text size="2" color="gray">{text ? 'Preparing chat input…' : 'Write a draft to preview its input.'}</Text>}
      {trimming && <Flex direction="column" gap="2" role="region" aria-label="Fresh context settings">
        <Text size="2">Start a new Pi session. The chat transcript stays visible. Recent messages can be shortened to fit the carryover limit. Project details, linked-run context, and chosen attachments remain available.</Text>
        <Flex gap="2" align="center" wrap="wrap">
          <Choice label="Recent chat messages to keep" value={keep}
            items={[[ '0','Keep none' ],[ '4','Keep last 4' ],[ '8','Keep last 8' ],[ '16','Keep last 16' ]]} onChange={setKeep}/>
          <Button size="2" disabled={busy} onClick={() => void trim()}>Start fresh context</Button>
          <Button size="2" variant="ghost" color="gray" disabled={busy} onClick={() => setTrimming(false)}>Cancel trim</Button>
        </Flex>
      </Flex>}
      {compacting&&<Flex direction="column" gap="2" role="region" aria-label="Native compaction">
        <Text size="2">Pi summarizes its earlier history with the chat’s model. This can use subscription quota. Tiller keeps the visible transcript and posts the result in this chat.</Text>
        <TextArea aria-label="Compaction instructions" placeholder="What should the summary remember? (optional)" value={compactionNote} maxLength={4000}
          onChange={event=>setCompactionNote(event.target.value)}/>
        <Flex gap="2">
          <Button size="2" disabled={busy} onClick={()=>void compact()}>Compact with Pi</Button>
          <Button size="2" variant="ghost" color="gray" disabled={busy} onClick={()=>setCompacting(false)}>Cancel compaction</Button>
        </Flex>
      </Flex>}
      {problem && <Text role="alert" color="red" size="2">{problem}</Text>}
      <Flex align="center" justify="between" gap="2" wrap="wrap">
        {!trimming&&!compacting&&<Flex gap="2" wrap="wrap">
          <Button size="2" variant="soft" color="gray" disabled={busy} onClick={() => setCompacting(true)}>Compact now</Button>
          {prepared&&!prepared.native&&<Button size="2" variant="soft" color="gray" disabled={busy} onClick={() => setTrimming(true)}>Trim to a fresh context</Button>}
        </Flex>}
        <Flex gap="2" ml="auto">
          {text && problem && <Button size="2" variant="soft" disabled={busy} onClick={() => { setProblem(''); setPrepared(undefined); setRefresh(value => value + 1); }}>Refresh preview</Button>}
          <Button size="2" disabled={!prepared || busy || trimming || compacting} onClick={() => void send()}>Send as chat</Button>
        </Flex>
      </Flex>
    </Flex>
  </Dialog>;
}
