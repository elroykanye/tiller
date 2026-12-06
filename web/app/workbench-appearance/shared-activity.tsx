'use client';

import { Badge, Button, Card, Flex, Heading, Text, TextArea } from '@radix-ui/themes';
import { Feedback, type Operation } from './role-workflows';
import styles from './role-workflows.module.css';

export type MessageOrigin = { sessionId: string; messageId: string };
export type InboxEntry = {
  id: string; sender: string; preview: string; unread: boolean;
  delivery: 'Queued' | 'Delivered' | 'Replied' | 'Held' | 'Failed';
  origin: MessageOrigin;
};

export function WorkspaceInbox({ entries, onOpen }: {
  entries: readonly InboxEntry[];
  onOpen?: (origin: MessageOrigin) => void;
}) {
  return <section className={styles.pane} aria-label="Workspace inbox">
    <Heading size="4">Inbox</Heading>
    {!entries.length && <Text color="gray">No messages in this view.</Text>}
    {entries.map(entry => <Card key={entry.id} size="2">
      <Flex align="center" gap="2" wrap="wrap">
        <Text weight="bold">{entry.sender}</Text><Badge color="gray">{entry.delivery}</Badge>
        {entry.unread && <Badge>Unread</Badge>}
      </Flex>
      <Text as="p" size="2">{entry.preview}</Text>
      {onOpen && <Button size="2" variant="soft" onClick={() => onOpen(entry.origin)}>Open source message</Button>}
    </Card>)}
  </section>;
}

export type WorkspaceDecision = {
  id: string; revision: string; origin: MessageOrigin; originLabel: string;
  title: string; context: string;
  options: readonly { id: string; label: string; preview: string }[];
  recommendedId?: string;
  state: 'pending' | 'answered' | 'stale';
  answer?: { label: string; at: string };
};

export function WorkspaceDecisions({ decisions, other, operations, onOpen, onOther, onAnswer }: {
  decisions: readonly WorkspaceDecision[];
  other: Readonly<Record<string, string>>;
  operations?: Readonly<Record<string, Operation>>;
  onOpen?: (origin: MessageOrigin) => void;
  onOther?: (id: string, text: string) => void;
  onAnswer?: (intent: { id: string; revision: string } & ({ optionId: string } | { text: string })) => void;
}) {
  return <section className={styles.pane} aria-label="Workspace decisions">
    <Heading size="4">Decisions</Heading>
    {!decisions.length && <Text color="gray">No decisions in this view.</Text>}
    {decisions.map(decision => {
      const op = operations?.[decision.id];
      const custom = other[decision.id] ?? '';
      const intent = { id: decision.id, revision: decision.revision };
      return <Card key={decision.id} size="2">
        <Flex direction="column" align="start" gap="2">
          <Badge color={decision.state === 'pending' ? 'amber' : 'gray'}>
            {decision.state === 'pending' ? 'Pending' : decision.state === 'answered' ? 'Answered' : 'Stale'}
          </Badge>
          <Heading size="3">{decision.title}</Heading>
          <Text size="2">{decision.context}</Text>
          {onOpen ? <Button size="2" variant="soft" color="gray" onClick={() => onOpen(decision.origin)}>{decision.originLabel}</Button>
            : <Text size="2" color="gray">{decision.originLabel}</Text>}
          {decision.answer && <Text size="2">{decision.answer.label} · <time dateTime={decision.answer.at}>{decision.answer.at}</time></Text>}
        </Flex>
        {decision.state === 'pending' && <Flex direction="column" gap="2" mt="3">
          {decision.options.map(option => <Flex key={option.id} align="start" direction="column" gap="1">
            <Text size="2" weight="medium">{option.label} {option.id === decision.recommendedId && <Badge>Recommended</Badge>}</Text>
            <Text size="2" color="gray">{option.preview}</Text>
            {onAnswer && <Button size="2" variant="soft" disabled={op?.pending} onClick={() => onAnswer({ ...intent, optionId: option.id })}>Choose {option.label}</Button>}
          </Flex>)}
          {onAnswer && onOther && <>
            <TextArea aria-label={`Other answer for ${decision.title}`} value={custom} onChange={event => onOther(decision.id, event.target.value)}/>
            <Button size="2" variant="soft" disabled={op?.pending || !custom.trim()} onClick={() => onAnswer({ ...intent, text: custom.trim() })}>Submit other answer</Button>
          </>}
        </Flex>}
        <Feedback operation={op}/>
      </Card>;
    })}
  </section>;
}
