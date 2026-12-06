'use client';

import { Badge, Box, Button, Callout, Card, Flex, Heading, Separator, Text, TextArea } from '@radix-ui/themes';
import { BookMarked, CalendarDays, Files, LibraryBig, NotebookPen, Quote } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { citationKey, citationStatus, nextPracticeCard, savedGrades, taskOutcome } from './workflow-state';
import type { Assessment, GradeReceipt, SourceRef, TaskReceipt } from './workflow-state';
import styles from './role-workflows.module.css';

export type Operation = { pending?: boolean; error?: string };
export type WorkflowScope = { projectId: string; sessionId: string };

export function Feedback({ operation }: { operation?: Operation }) {
  return <>
    {operation?.pending && <Text role="status" size="2">Working…</Text>}
    {operation?.error && <Callout.Root color="red" role="alert"><Callout.Text>{operation.error}</Callout.Text></Callout.Root>}
  </>;
}

export type ChangeFile = { id: string; path: string };
export type OwnedTask = TaskReceipt & {
  id: string; ownerChatId: string; command: string; cwd: string; elapsedMs: number;
};
export type DeveloperVerificationProps = {
  scope: WorkflowScope;
  patch?: { id: string; revision: string; files: readonly ChangeFile[] };
  fileId?: string;
  tasks: readonly OwnedTask[];
  taskId?: string;
  operation?: Operation;
  diff?: ReactNode;
  apply?: ReactNode;
  onSelectFile: (id: string) => void;
  onSelectTask: (id: string) => void;
  onVerify?: (intent: WorkflowScope & { patchId: string; revision: string }) => void;
  onOpenChat?: (id: string) => void;
  onStopTask?: (intent: WorkflowScope & { taskId: string; ownerChatId: string }) => void;
};

export function DeveloperVerification(props: DeveloperVerificationProps) {
  const { scope, patch, tasks, operation } = props;
  const task = tasks.find(row => row.id === props.taskId);
  return <section className={styles.pane} aria-label="Verify change">
    <Flex align="center" gap="2"><Files size={17}/><Heading size="4">Verify change</Heading></Flex>
    {!patch && <Text color="gray">Select a patch from Changes to inspect and verify it.</Text>}
    {patch && <Card size="2">
      <Flex align="center" justify="between" wrap="wrap" gap="2">
        <Heading size="3">Patch <Text color="gray" size="2">{patch.revision}</Text></Heading>
        <Flex gap="2" wrap="wrap">{props.apply}
          {props.onVerify && <Button size="2" disabled={operation?.pending} onClick={() =>
            props.onVerify?.({ ...scope, patchId: patch.id, revision: patch.revision })}>Run verification</Button>}
        </Flex>
      </Flex>
      <Flex gap="2" wrap="wrap" mt="3" aria-label="Changed files">
        {patch.files.map(file => <Button key={file.id} size="2" variant="soft" color="gray"
          aria-pressed={file.id === props.fileId} className={styles.rowButton}
          onClick={() => props.onSelectFile(file.id)}>{file.path}</Button>)}
      </Flex>
      {props.diff && <Box mt="3" className={styles.output}>{props.diff}</Box>}
    </Card>}
    <Feedback operation={operation}/>
    <Card size="2">
      <Heading size="3">Verification tasks</Heading>
      {!tasks.length && <Text color="gray" size="2">No task receipts yet.</Text>}
      <Flex direction="column" align="start" gap="2" mt="2">
        {tasks.map(row => <Button key={row.id} size="2" variant="soft" color="gray" aria-pressed={row.id === props.taskId}
          className={styles.rowButton} onClick={() => props.onSelectTask(row.id)}>
          {row.command} · {taskOutcome(row)} · {row.ownerChatId}
        </Button>)}
      </Flex>
      {task && <Box mt="3">
        <Text as="div" size="2"><strong>{taskOutcome(task)}</strong> · {Math.floor(task.elapsedMs / 1000)} s</Text>
        <Text as="div" size="2">Working directory · {task.cwd}</Text>
        {task.output ? <pre className={styles.output} tabIndex={0} aria-label="Task output">{task.output}</pre>
          : <Text as="div" size="2" color="gray">{task.output === '' ? 'No output recorded.' : 'Output unavailable.'}</Text>}
        <Flex gap="2" wrap="wrap" mt="2">
          {props.onOpenChat && <Button size="2" variant="soft" onClick={() => props.onOpenChat?.(task.ownerChatId)}>Open originating chat</Button>}
          {task.phase === 'running' && props.onStopTask && <Button size="2" color="red" variant="soft" disabled={operation?.pending}
            onClick={() => props.onStopTask?.({ ...scope, taskId: task.id, ownerChatId: task.ownerChatId })}>Stop selected task</Button>}
        </Flex>
      </Box>}
    </Card>
  </section>;
}

export type PracticeCard = {
  id: string; expected?:string|null; question: string; prompt: string; hint: string; explanation: string; source: SourceRef;
};
export type PracticeProps = {
  scope: WorkflowScope;
  course: string;
  deck?: { id: string; revision: string; cards: readonly PracticeCard[] };
  attemptId: string;
  drafts: Readonly<Record<string, { answer: string; hint: boolean; revealed: boolean }>>;
  grades: readonly GradeReceipt[];
  operation?: Operation;
  generation?: 'generating' | 'failed';
  plan?: ReactNode;
  materials?: ReactNode;
  onDraft: (cardId: string, draft: { answer: string; hint: boolean; revealed: boolean }) => void;
  onGrade?: (intent: WorkflowScope & { deckId: string; revision: string; attemptId: string; cardId: string; answer: string; assessment: Assessment }) => void;
  onOpenSource?: (source: SourceRef) => void;
};

export function StudentPractice(props: PracticeProps) {
  const { scope, deck, attemptId, grades, operation } = props;
  const cards = deck?.cards ?? [];
  const saved = savedGrades(grades, attemptId).filter(grade => cards.some(card => card.id === grade.cardId));
  const card = nextPracticeCard(cards, saved, attemptId);
  const draft = card ? props.drafts[card.id] ?? { answer: '', hint: false, revealed: false } : undefined;
  const review = saved.filter(grade => grade.assessment === 'review');
  const currentStep = card?.id ?? 'summary';
  const previousStep = useRef(currentStep);
  const questionHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (previousStep.current !== currentStep) questionHeading.current?.focus();
    previousStep.current = currentStep;
  }, [currentStep]);
  return <section className={styles.pane} aria-label="Practice">
    <Flex align="center" gap="2" wrap="wrap"><BookMarked size={17}/><Heading size="4">Study session</Heading><Badge color="gray">{props.course}</Badge></Flex>
    <div className={styles.studyGrid}>
      <Card size="2">
        <Flex align="center" gap="2" mb="2"><Text weight="medium">{cards.some(c=>c.expected)?'Source quiz':'Recall practice'}</Text>
          {!!cards.length && <Badge color="gray">{Math.min(saved.length + 1, cards.length)} of {cards.length}</Badge>}
        </Flex>
        {!!cards.length && <progress className={styles.progress} aria-label="Saved practice grades" value={saved.length} max={cards.length}/>}
        {props.generation === 'generating' && <Text role="status">Generating practice from course materials…</Text>}
        {props.generation === 'failed' && <Callout.Root color="red" role="alert"><Callout.Text>Practice generation failed.</Callout.Text></Callout.Root>}
        {!cards.length && !props.generation && <Text color="gray">Choose course notes to start practice.</Text>}
        {deck && card && draft && <Flex direction="column" gap="3" mt="2">
          <Heading size="4" ref={questionHeading} tabIndex={-1}>{card.question}</Heading>
          <Text size="2" color="gray">{card.prompt}</Text>
          <TextArea aria-label="Your attempt" placeholder="Write your explanation…" rows={3}
            value={draft.answer} readOnly={draft.revealed}
            onChange={event => props.onDraft(card.id, { ...draft, answer: event.target.value })}/>
          <Flex gap="2" wrap="wrap">
            {card.expected&&props.onGrade&&<Button disabled={operation?.pending||!draft.answer.trim()} onClick={()=>props.onGrade?.({...scope,deckId:deck.id,revision:deck.revision,attemptId,cardId:card.id,answer:draft.answer,assessment:'review'})}>Check answer</Button>}
            {!card.expected&&!draft.revealed && <Button variant="soft" color="gray" disabled={!draft.answer.trim()}
              onClick={() => props.onDraft(card.id, { ...draft, revealed: true })}>Reveal explanation</Button>}
            {!draft.hint && !draft.revealed && <Button variant="ghost" color="gray" disabled={!draft.answer.trim()}
              onClick={() => props.onDraft(card.id, { ...draft, hint: true })}>Hint</Button>}
            {props.onOpenSource && <Button variant="soft" color="gray" onClick={() => props.onOpenSource?.(card.source)}>
              {card.source.locator.page === undefined ? 'Open notes · page unknown' : `Open notes · p. ${card.source.locator.page}`}
            </Button>}
          </Flex>
          {draft.hint && <Text size="2"><strong>Hint</strong> · {card.hint}</Text>}
          {draft.revealed && <>
            <Text><strong>Explanation</strong> · {card.explanation}</Text>
            {props.onGrade ? <Flex gap="2" wrap="wrap">
              {(['review', 'got-it'] as const).map(assessment => <Button key={assessment} variant="soft"
                disabled={operation?.pending} onClick={() => props.onGrade?.({
                  ...scope, deckId: deck.id, revision: deck.revision, attemptId, cardId: card.id, answer: draft.answer, assessment,
                })}>{assessment === 'review' ? 'Mark for review' : 'I got it'}</Button>)}
            </Flex> : <Text size="2" color="gray">Saving grades is unavailable.</Text>}
          </>}
        </Flex>}
        {!!cards.length && !card && <Box mt="2"><Heading size="4" ref={questionHeading} tabIndex={-1}>Practice complete</Heading>
          <Text role="status">{saved.length} saved · {review.length} marked for review</Text>
          {cards.some(c=>c.expected)&&saved.map(g=><Text as="p" size="2" key={g.cardId}>{g.assessment==='review'?'Review again':'Correct'} · {cards.find(c=>c.id===g.cardId)?.explanation}</Text>)}
          {!!review.length && <ul>{review.map(grade => <li key={grade.cardId}>
            {cards.find(item => item.id === grade.cardId)?.question}{grade.reviewDate ? ` · Due ${grade.reviewDate}` : ''}
          </li>)}</ul>}
        </Box>}
        <Feedback operation={operation}/>
      </Card>
      {(props.plan || props.materials) && <Card size="2">
        {props.plan && <><Flex align="center" gap="2"><CalendarDays size={15}/><Heading size="3">Study plan</Heading></Flex>{props.plan}</>}
        {props.plan && props.materials && <Separator size="4" my="3"/>}
        {props.materials && <><Heading size="3">Course materials</Heading>{props.materials}</>}
      </Card>}
    </div>
  </section>;
}

export type EvidenceSource = SourceRef & { title: string; file: string; followUp: string; excerpt: string; comparison?: string };
export type Citation = SourceRef & { title: string };
export type ResearchProps = {
  scope: WorkflowScope;
  collection: string;
  claim?: { id: string; revision: string; title: string };
  draft: string;
  sources: readonly EvidenceSource[];
  citations: readonly Citation[];
  selected?: SourceRef;
  operation?: Operation;
  draftOperation?: Operation;
  onSelect: (source: SourceRef) => void;
  onDraft: (text: string) => void;
  onSaveDraft?: (intent: WorkflowScope & { claimId: string; revision: string; draft: string }) => void;
  onLink?: (intent: WorkflowScope & { claimId: string; revision: string; source: SourceRef; idempotencyKey: string }) => void;
  onOpenSource?: (source: SourceRef) => void;
};

function locatorLabel({ locator }: SourceRef) {
  return [locator.page === undefined ? 'Page unknown' : `p. ${locator.page}`, locator.span].filter(Boolean).join(' · ');
}

export function ResearchEvidence(props: ResearchProps) {
  const { scope, claim, selected, sources, citations, operation } = props;
  const passage = selected && sources.find(source => citationKey('', source) === citationKey('', selected));
  const linkKey = passage && claim && citationKey(claim.id, passage);
  const linked = !!claim && citations.some(citation => citationKey(claim.id, citation) === linkKey);
  return <section className={styles.pane} aria-label="Evidence notebook">
    <Flex align="center" gap="2" wrap="wrap"><LibraryBig size={17}/><Heading size="4">Evidence notebook</Heading><Badge color="gray">{props.collection}</Badge></Flex>
    {!claim ? <Text color="gray">Select a claim to open its synthesis and sources.</Text> : <>
      <Card size="2">
        <Flex align="center" gap="2"><NotebookPen size={16}/><Heading size="3">Synthesis draft</Heading></Flex>
        <Heading size="4" my="2">{claim.title}</Heading>
        <TextArea aria-label="Synthesis draft" value={props.draft} rows={2} onChange={event => props.onDraft(event.target.value)}/>
        {props.onSaveDraft && <Button mt="2" variant="soft" disabled={props.draftOperation?.pending}
          onClick={() => props.onSaveDraft?.({ ...scope, claimId: claim.id, revision: claim.revision, draft: props.draft })}>Save draft</Button>}
        <Feedback operation={props.draftOperation}/>
        <Separator size="4" my="3"/>
        <Text size="2">Citations in this draft · {citations.length}</Text>
        <Flex wrap="wrap" gap="2" mt="2">
          {citations.map(citation => <Button key={citationKey(claim.id, citation)} variant="soft" size="2"
            className={styles.rowButton} color={citationStatus(citation, sources) === 'Current' ? 'gray' : 'amber'}
            onClick={() => props.onSelect(citation)}>
            {citation.title} · {locatorLabel(citation)} · {citationStatus(citation, sources)}
          </Button>)}
        </Flex>
      </Card>
      <div className={styles.evidenceGrid}>
        <div>
          <Heading size="3" mb="2">Evidence matrix</Heading>
          {!sources.length ? <Text color="gray">No sources available for this claim.</Text> :
            <table className={styles.matrix}>
              <thead><tr><th scope="col">Source</th><th scope="col">Follow-up</th></tr></thead>
              <tbody>{sources.map(source => <tr key={citationKey('', source)}>
                <td><Button size="2" variant="soft" color="gray" className={styles.rowButton}
                  aria-pressed={source === passage} onClick={() => props.onSelect(source)}>{source.title}</Button></td>
                <td>{source.followUp}{source.comparison && <Text as="div" size="1" color="gray">{source.comparison}</Text>}</td>
              </tr>)}</tbody>
            </table>}
        </div>
        <Card size="2">
          <Flex align="center" gap="2" mb="2"><Quote size={16}/><Heading size="3">Source passage</Heading></Flex>
          {passage ? <Flex direction="column" gap="2">
            <Text color="gray" size="2">{passage.file} · {locatorLabel(passage)}</Text>
            <Text>{passage.excerpt}</Text>
            {props.onOpenSource && <Button variant="soft" color="gray" onClick={() => props.onOpenSource?.(passage)}>Open source</Button>}
            {linked ? <Text size="2" role="status">Passage linked</Text>
              : props.onLink && linkKey && <Button variant="soft" disabled={operation?.pending} onClick={() => props.onLink?.({
                ...scope, claimId: claim.id, revision: claim.revision,
                source: { documentId: passage.documentId, version: passage.version, locator: passage.locator },
                idempotencyKey: linkKey,
              })}>Link passage to draft</Button>}
          </Flex> : <Text role="status" color="gray">{selected ? `${citationStatus(selected, sources)} · Original passage unavailable.` : 'Select a source to inspect its excerpt.'}</Text>}
          <Feedback operation={operation}/>
        </Card>
      </div>
    </>}
  </section>;
}
