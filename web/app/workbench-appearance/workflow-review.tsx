'use client';

import { useState } from 'react';
import { Badge, Button, Flex, Heading, Text, TextArea } from '@radix-ui/themes';
import { Files, GitBranch, MessageSquare, Settings } from 'lucide-react';
import { DeveloperVerification, ResearchEvidence, StudentPractice } from './role-workflows';
import type { EvidenceSource, OwnedTask, PracticeProps } from './role-workflows';
import { citationKey } from './workflow-state';
import type { GradeReceipt, SourceRef } from './workflow-state';
import type { WorkspaceKind } from './types';
import { workspaceDefinitions } from './workspace-definitions';
import styles from './workflow-review.module.css';

const scope = { projectId: 'fixture-project', sessionId: 'fixture-chat' };
const patch = { id: 'patch-1', revision: 'fixture-01', files: [{ id: 'restore', path: 'src/sessions/restore.ts' }] };
const task: OwnedTask = { id: 'test-1', ownerChatId: scope.sessionId, cwd: '/sample/tiller', command: 'node --test sessions.test.mjs', phase: 'running', elapsedMs: 0 };
const deck: NonNullable<PracticeProps['deck']> = {
  id: 'bio-recall', revision: 'week-4',
  cards: [
    { id: 'atp', question: 'What drives ATP synthase?', prompt: 'Explain the role of the inner mitochondrial membrane.',
      hint: 'Think about the movement of protons.', explanation: 'Protons flow down their electrochemical gradient through ATP synthase.',
      source: { documentId: 'lecture-4', version: '1', locator: { page: 12 } } },
    { id: 'oxygen', question: 'Where is oxygen used?', prompt: 'Name its role in the electron transport chain.',
      hint: 'Think about what happens to the electrons at the end.', explanation: 'Oxygen is the final electron acceptor.',
      source: { documentId: 'lecture-4', version: '1', locator: { page: 14 } } },
  ],
};
const originalSources: EvidenceSource[] = [
  { documentId: 'methods', version: '1', locator: { page: 18 }, title: 'Delayed assessment', file: 'Methods reader.pdf',
    followUp: '7 days', excerpt: 'Participants returned seven days after the learning session for the recall assessment.' },
  { documentId: 'trial', version: '1', locator: { page: 7 }, title: 'Immediate assessment', file: 'Trial notes.pdf',
    followUp: 'Same day', excerpt: 'The researchers tested recall before the end of the learning session.', comparison: 'Different follow-up period' },
];
const claim = { id: 'claim-1', revision: 'draft-1', title: 'When does retrieval practice help?' };
const titles:Record<string,string> = { developer: 'Verify patch', student: 'Practice recall', researcher: 'Compare source evidence' };

export function WorkspaceWorkflowReview({ initialRole = 'developer' }: { initialRole?: WorkspaceKind } = {}) {
  const [role, setRole] = useState<WorkspaceKind>(initialRole);
  const [chat, setChat] = useState(false);
  const [composer, setComposer] = useState('');
  const [file, setFile] = useState<string>();
  const [tasks, setTasks] = useState<OwnedTask[]>([]);
  const [taskId, setTaskId] = useState<string>();
  const [practice, setPractice] = useState<PracticeProps['drafts']>({});
  const [grades, setGrades] = useState<GradeReceipt[]>([]);
  const [gradeError, setGradeError] = useState('');
  const [failGrade, setFailGrade] = useState(false);
  const [sources, setSources] = useState(originalSources);
  const [selected, setSelected] = useState<SourceRef | undefined>(originalSources[0]);
  const [citations, setCitations] = useState<(SourceRef & { title: string })[]>([]);
  const [draft, setDraft] = useState('The two experiments measured recall at different intervals. Compare their methods before interpreting the outcomes.');
  const [sourceNote, setSourceNote] = useState('');
  const activeTask = tasks.some(row => row.phase === 'running');

  function completeTask(exitCode: number, output: string) {
    setTasks(rows => rows.map(row => row.id === task.id && row.phase === 'running'
      ? { ...row, phase: 'finished', exitCode, output, elapsedMs: 2000 }
      : row));
  }

  return <section className={styles.shell} aria-label="Tiller workflow fixture">
    <header className={styles.toolbar}>
      <Flex align="center" gap="2"><GitBranch size={16}/><strong>Tiller</strong><Badge color="gray">Synthetic fixture</Badge></Flex>
      <label>Workspace <select value={role} onChange={event => setRole(event.target.value as WorkspaceKind)}>
        {Object.values(workspaceDefinitions).map(definition => <option key={definition.kind} value={definition.kind}>{definition.label}</option>)}
      </select></label>
    </header>
    <div className={styles.shellBody}>
      <nav className={styles.rail} aria-label="Workbench activity">
        <MessageSquare size={20} aria-hidden="true"/><Files size={20} aria-hidden="true"/><Settings size={20} aria-hidden="true"/>
      </nav>
      <aside className={styles.sidebar}>
        <Heading size="3">{workspaceDefinitions[role].destinations[0]}</Heading>
        <Text size="2" color="gray">Shared conversation</Text>
        <Button size="2" color="gray" variant="soft" onClick={() => setChat(true)}>Open session</Button>
      </aside>
      <main className={styles.workspace}>
        <nav className={styles.tabs} aria-label="Open views">
          <Button size="2" color={chat ? 'gray' : undefined} variant="soft" aria-pressed={!chat} onClick={() => setChat(false)}>{titles[role]}</Button>
          <Button size="2" color={chat ? undefined : 'gray'} variant="soft" aria-pressed={chat} onClick={() => setChat(true)}>Conversation</Button>
        </nav>
        <div className={styles.content}>
          {chat && <Flex p="3" direction="column" gap="2"><Heading size="4">Shared conversation</Heading>
            <Text>Agent · I traced the change back to the originating session.</Text></Flex>}
          {!chat && role === 'developer' && <DeveloperVerification scope={scope} patch={patch} fileId={file}
            tasks={tasks} taskId={taskId} onSelectFile={setFile} onSelectTask={setTaskId}
            diff={file && <pre aria-label="Patch diff">+ restoreSelectedSession(projectId);</pre>}
            onVerify={activeTask ? undefined : () => { setTasks([task]); setTaskId(task.id); }}
            onStopTask={intent => setTasks(rows => rows.map(row => row.id === intent.taskId ? { ...row, phase: 'stopped' } : row))}
            onOpenChat={() => setChat(true)}/>}
          {!chat && role === 'student' && <StudentPractice scope={scope} course="Biology · Week 4"
            deck={deck} attemptId="fixture-attempt" drafts={practice} grades={grades} operation={{ error: gradeError }}
            plan={<p>Today · Recall practice</p>} materials={<p>Lecture 4 · Energy transfer</p>}
            onDraft={(id, value) => setPractice(old => ({ ...old, [id]: value }))}
            onGrade={intent => {
              if (failGrade) { setGradeError('Fixture save failed. Your answer is still here.'); setFailGrade(false); return; }
              setGradeError('');
              setGrades(old => [...old.filter(grade => grade.cardId !== intent.cardId), {
                attemptId: intent.attemptId, cardId: intent.cardId, assessment: intent.assessment,
              }]);
            }}/>}
          {!chat && role === 'researcher' && <ResearchEvidence scope={scope} collection="Learning & memory"
            claim={claim} draft={draft} sources={sources} citations={citations} selected={selected}
            onDraft={setDraft} onSelect={setSelected} onOpenSource={source => setSourceNote(`Fixture file preview · ${source.documentId}, page ${source.locator.page ?? 'unknown'}`)}
            onLink={intent => setCitations(old => {
              const source = sources.find(row => citationKey(intent.claimId, row) === intent.idempotencyKey);
              if (!source || old.some(row => citationKey(intent.claimId, row) === intent.idempotencyKey)) return old;
              return [...old, { ...intent.source, title: source.title }];
            })}/>}
          {sourceNote && role === 'researcher' && <Text role="status" as="div" mx="3">{sourceNote}</Text>}
        </div>
        <Flex p="3" direction="column" gap="2">
          <TextArea aria-label="Shared conversation draft" placeholder={role === 'student' ? 'Ask your tutor about this lesson…' : role === 'researcher' ? 'Ask about this claim or its sources…' : 'Ask a question or describe a task…'}
            value={composer} onChange={event => setComposer(event.target.value)}/>
        </Flex>
      </main>
    </div>
    <footer className={styles.status}>Local fixture · {activeTask ? '1 active task' : '0 active tasks'}</footer>
    <details className={styles.controls}>
      <summary>Fixture controls</summary>
      <Flex gap="2" wrap="wrap" mt="2">
        <Button size="2" onClick={() => completeTask(0, '1 test passed')}>Finish test successfully</Button>
        <Button size="2" onClick={() => completeTask(1, 'Assertion failed')}>Finish test with failure</Button>
        <Button size="2" onClick={() => completeTask(0, '')}>Finish test silently</Button>
        <Button size="2" onClick={() => setFailGrade(true)}>Fail next grade</Button>
        <Button size="2" onClick={() => setSources(rows => rows.map(row => row.documentId === 'methods' ? { ...row, version: '2' } : row))}>Replace first source version</Button>
        <Button size="2" onClick={() => setSources(rows => rows.filter(row => row.documentId !== 'trial'))}>Remove second source</Button>
      </Flex>
    </details>
  </section>;
}
