'use client';

import {
  AlertTriangle, ArrowRight, BookOpen, Bot, CalendarDays, Check, ChevronRight, CircleStop,
  Clock3, Code2, Command, FileQuestion, FlaskConical, GitPullRequest, GraduationCap,
  Inbox, LibraryBig, MessageSquareText, MoonStar, PanelRightOpen, Play, Search,
  ShieldCheck, Sparkles, TerminalSquare, Timer, Users, Zap,
} from 'lucide-react';
import { Badge, Button, Code, Flex, Text } from '@radix-ui/themes';
import { Group, Panel, Separator } from 'react-resizable-panels';
import type { ReactNode } from 'react';
import { fixtureConversationId, fixtureDecisions, fixtureSessions } from './fixtures';
import { workspaceDefinitions } from './workspace-definitions';
import type { AppearanceCallbacks, DecisionSummary, SessionState, WorkbenchSlots, WorkspaceKind } from './types';
import styles from './workbench-appearance.module.css';

const stateLabels: Record<SessionState, string> = {
  working: 'Working', blocked: 'Blocked', waiting: 'Waiting for you', idle: 'Idle', failed: 'Failed',
};

function IconButton({ label, children, onClick }: { label: string; children: ReactNode; onClick?: () => void }) {
  return <button className={styles.iconButton} type="button" aria-label={label} title={label} onClick={onClick}>{children}</button>;
}

function Timestamp({ relative, absolute }: { relative: string; absolute: string }) {
  return <time className={styles.timestamp} dateTime={fixtureConversationId} title={absolute}>{relative}</time>;
}

function FixtureFlag() {
  return <div className={styles.fixtureFlag}><FlaskConical size={14}/> Synthetic review fixture · no production data</div>;
}

export function WorkspaceSwitcher({ active, callbacks }: { active: WorkspaceKind; callbacks?: AppearanceCallbacks }) {
  return <div className={styles.switcher} aria-label="Workspace layout">
    {(Object.keys(workspaceDefinitions) as WorkspaceKind[]).map(kind => <button key={kind} type="button"
      aria-pressed={active === kind} onClick={() => callbacks?.onWorkspaceChange?.({ workspace: kind, conversationId: fixtureConversationId })}>
      {workspaceDefinitions[kind].label}
    </button>)}
  </div>;
}

export function WorkbenchFrame({ workspace, slots, callbacks }: {
  workspace: WorkspaceKind; slots: WorkbenchSlots; callbacks?: AppearanceCallbacks;
}) {
  return <section className={`${styles.frame} ${styles[workspace]}`} aria-label={`${workspaceDefinitions[workspace].label} workbench`}>
    <header className={styles.frameTopbar}>
      <strong>Tiller</strong><WorkspaceSwitcher active={workspace} callbacks={callbacks}/>
      <Button size="1" variant="soft" color="gray" onClick={callbacks?.onOpenCommandPalette}><Command size={14}/> Commands <kbd>Ctrl K</kbd></Button>
    </header>
    <div className={styles.frameBody}>
      <nav className={styles.activityRail} aria-label="Workbench destinations">
        <IconButton label="Inbox"><Inbox size={18}/></IconButton>
        <IconButton label="Conversations"><MessageSquareText size={18}/></IconButton>
        <IconButton label="Search"><Search size={18}/></IconButton>
        <span className={styles.railSpacer}/><IconButton label="Appearance"><MoonStar size={18}/></IconButton>
      </nav>
      <Group orientation="horizontal" className={styles.panelGroup} onLayoutChanged={(layout, meta) => {
        if (!meta.isUserInteraction) return;
        callbacks?.onLayoutChange?.(workspace, Object.fromEntries(Object.entries(layout)));
      }}>
        <Panel id="navigation" minSize="180px" defaultSize="240px"><aside className={styles.slotPane}>{slots.projectNavigation}{slots.sessionNavigation}</aside></Panel>
        <Separator className={styles.resizeHandle} aria-label="Resize navigation"/>
        <Panel id="primary" minSize="320px"><main className={styles.primaryPane}>{slots.tabs}{slots.primary}</main></Panel>
        {slots.inspector && <><Separator className={styles.resizeHandle} aria-label="Resize inspector"/><Panel id="inspector" minSize="250px" defaultSize="340px"><aside className={styles.slotPane}>{slots.inspector}</aside></Panel></>}
      </Group>
    </div>
    {slots.terminal && <div className={styles.terminalSlot}>{slots.terminal}</div>}
    <footer className={styles.statusBar}>{slots.status ?? 'Ready'}</footer>
  </section>;
}

function Stat({ label, value, tone = 'neutral' }: { label: string; value: string; tone?: 'neutral' | 'warning' | 'danger' | 'good' }) {
  return <div className={`${styles.stat} ${styles[tone]}`}><span>{label}</span><strong>{value}</strong></div>;
}

function SessionRow({ session, callbacks }: { session: typeof fixtureSessions[number]; callbacks?: AppearanceCallbacks }) {
  return <article className={styles.sessionRow}>
    <div className={styles.sessionIdentity}>
      <span className={`${styles.stateDot} ${styles[session.state]}`} aria-hidden="true"/>
      <div><strong>{session.name}</strong><p>{session.task}</p></div>
    </div>
    <div className={styles.sessionMeta}>
      <span className={`${styles.stateChip} ${styles[session.state]}`}>{stateLabels[session.state]}</span>
      <span>{session.model} · {session.mode}</span><span>{session.contextPercent}% context</span>
      <Code size="1" title={session.cwd}>{session.cwd}</Code><span>{session.permission}</span>
      <Timestamp relative={session.lastActivity} absolute={session.lastActivityAbsolute}/>
    </div>
    <div className={styles.rowActions}>
      <IconButton label={`Message ${session.name}`} onClick={() => callbacks?.onMessageSession?.(session.id)}><MessageSquareText size={15}/></IconButton>
      <IconButton label={`Stop ${session.name}`} onClick={() => callbacks?.onStopSession?.(session.id)}><CircleStop size={15}/></IconButton>
      <Button size="1" variant="soft" onClick={() => callbacks?.onOpenSession?.(session.id)}>Open <ChevronRight size={13}/></Button>
    </div>
  </article>;
}

export function CommandCenter({ callbacks }: { callbacks?: AppearanceCallbacks }) {
  return <section className={styles.commandCenter} aria-labelledby="command-center-title">
    <FixtureFlag/>
    <div className={styles.sectionHeading}><div><span className={styles.eyebrow}>Developer workspace</span><h1 id="command-center-title">Command center</h1><p>Active work, blockers, human decisions, and the next automated event.</p></div>
      <Button color="red" variant="soft" onClick={callbacks?.onStopAll}><CircleStop size={15}/> Stop all…</Button></div>
    <div className={styles.statusStrip}>
      <Stat label="Workspace" value="Not frozen" tone="good"/><Stat label="Decisions waiting" value="2" tone="warning"/>
      <Stat label="CI queue" value="4 running · 2 queued"/><Stat label="Next schedule" value="10:45 · Review sync"/>
    </div>
    <div className={styles.laneHeader}><h2>Sessions and lanes</h2><span>3 visible · updated live</span></div>
    <div className={styles.sessionList}>{fixtureSessions.map(session => <SessionRow key={session.id} session={session} callbacks={callbacks}/>)}</div>
  </section>;
}

function DecisionCard({ decision, callbacks }: { decision: DecisionSummary; callbacks?: AppearanceCallbacks }) {
  return <article className={styles.decisionCard}>
    <div className={styles.decisionMeta}><span className={styles.pendingLabel}><AlertTriangle size={13}/> Needs your decision</span>
      <Timestamp relative={decision.requestedAt} absolute={decision.requestedAtAbsolute}/></div>
    <h2>{decision.title}</h2><p>{decision.context}</p>
    <button type="button" className={styles.sourceLink} onClick={() => callbacks?.onOpenDecisionSource?.(decision.sessionId)}>
      <Bot size={14}/>{decision.sessionName}<ArrowRight size={13}/>
    </button>
    <div className={styles.options}>{decision.options.map(option => <div className={styles.option} key={option.id}>
      <div className={styles.optionTitle}><strong>{option.label}</strong>{option.id === decision.recommendedOptionId && <span><Sparkles size={12}/> Recommended</span>}</div>
      <p>{option.description}</p><div className={styles.preview}><span>Outcome preview</span>{option.preview}</div>
      <Button size="2" variant={option.id === decision.recommendedOptionId ? 'solid' : 'soft'} onClick={() => callbacks?.onAnswerDecision?.(decision.id, option.id)}>Choose {option.label}</Button>
    </div>)}</div>
    <Button size="1" variant="ghost" color="gray" onClick={() => callbacks?.onAnswerDecision?.(decision.id, 'other')}>Give another answer</Button>
  </article>;
}

export function DecisionsQueue({ callbacks }: { callbacks?: AppearanceCallbacks }) {
  return <section className={styles.decisions} aria-labelledby="decisions-title"><FixtureFlag/>
    <div className={styles.sectionHeading}><div><span className={styles.eyebrow}>Across all workspaces</span><h1 id="decisions-title">Decisions</h1><p>Self-contained choices remain linked to their source session and evidence.</p></div><Badge color="amber">2 pending</Badge></div>
    <nav className={styles.queueTabs} aria-label="Decision state"><button aria-current="page">Pending <b>2</b></button><button>Answered</button><button>Stale</button></nav>
    <div className={styles.decisionList}>{fixtureDecisions.map(decision => <DecisionCard key={decision.id} decision={decision} callbacks={callbacks}/>)}</div>
  </section>;
}

export function DeveloperHome({ callbacks }: { callbacks?: AppearanceCallbacks }) {
  return <section className={`${styles.workspaceHome} ${styles.developer}`}><CommandCenter callbacks={callbacks}/>
    <aside className={styles.devSide}><h2>Delivery lane</h2><div className={styles.pipeline}><span><Check/>Ticket accepted</span><span><Check/>Patch ready</span><span className={styles.activeStep}><Timer/>CI 4 / 6</span><span><GitPullRequest/>Verdict held</span></div>
      <div className={styles.console}><div><TerminalSquare size={14}/> run console</div><code>$ npm run check<br/><em>TypeScript passed in 2.1s</em><br/>$ cargo test -p tiller-desktop<br/><b>waiting for packaging matrix…</b></code></div></aside>
  </section>;
}

export function StudentHome() {
  return <section className={`${styles.workspaceHome} ${styles.student}`}><FixtureFlag/><header className={styles.studentHero}><div><span>Thursday, 3 December</span><h1>Good morning. Let’s make today manageable.</h1><p>One focused review, one practice set, then you’re caught up.</p></div><div className={styles.streak}><strong>6</strong><span>day rhythm</span></div></header>
    <div className={styles.askBox}><GraduationCap size={24}/><div><strong>What are you working through?</strong><span>Ask a question or choose notes to learn from.</span></div><button>Ask your tutor <ArrowRight size={15}/></button></div>
    <div className={styles.studyGrid}><article className={styles.todayCard}><span className={styles.cardLabel}>Up next · 25 min</span><h2>Cost behaviour and contribution margin</h2><p>Review 18 due cards, then try the mixed-cost practice problem.</p><div className={styles.progress}><i style={{width:'64%'}}/><span>64%</span></div><button><Play size={15}/> Continue review</button></article>
      <article className={styles.courseList}><h2>Your courses</h2><div><BookOpen/><span><strong>Management Accounting</strong><small>18 cards due · exam in 12 days</small></span><ChevronRight/></div><div><Code2/><span><strong>Business Analytics</strong><small>Quiz draft ready from Week 7 notes</small></span><ChevronRight/></div></article></div>
    <div className={styles.studentFooter}><CalendarDays/> Review reminders: 18:30 today and 09:00 Saturday <button>Open study plan</button></div>
  </section>;
}

export function ResearcherHome() {
  return <section className={`${styles.workspaceHome} ${styles.researcher}`}><FixtureFlag/><header className={styles.researchHeader}><div><span className={styles.eyebrow}>Research workspace</span><h1>Projects</h1><p>Questions, sources, claims, and drafts — with the evidence trail intact.</p></div><button><LibraryBig size={15}/> New research project</button></header>
    <div className={styles.researchGrid}><article className={styles.projectCanvas}><div className={styles.projectKicker}>Active project · updated 18 min ago</div><h2>How do durable agent runtimes recover without duplicating work?</h2><p>Compare event-log, mailbox, and checkpoint strategies in local-first orchestration systems.</p><div className={styles.researchCounts}><span><strong>14</strong> sources</span><span><strong>27</strong> notes</span><span><strong>11</strong> claims</span><span><strong>3</strong> contested</span></div>
      <h3>Evidence thread</h3><div className={styles.claim}><ShieldCheck/><div><strong>Occurrence IDs prevent duplicate scheduled execution after restart.</strong><span>Supported by 3 sources · pages 18, 44, 112</span></div><Badge color="green">Supported</Badge></div>
      <div className={styles.claim}><FileQuestion/><div><strong>Mailbox delivery at idle boundaries reduces interruption cost.</strong><span>2 preprints · replication data unavailable</span></div><Badge color="amber">Unverified</Badge></div>
    </article><aside className={styles.sources}><div><h2>Source shelf</h2><button>View all</button></div><label><Search size={14}/><input aria-label="Search sources" placeholder="Search titles, authors, tags"/></label>
      {['Durable Execution Systems · 2025','Local-first Software · 2019','Event Sourcing at Scale · 2024'].map((source,index)=><div className={styles.source} key={source}><span>{index+1}</span><p><strong>{source}</strong><small>{index===1?'12 highlights · 4 notes':'PDF · methods extracted'}</small></p></div>)}
      <button className={styles.importAction}>Import sources <ArrowRight size={14}/></button></aside></div>
  </section>;
}

export function AppearanceReviewBoard({ callbacks }: { callbacks?: AppearanceCallbacks }) {
  return <div className={styles.reviewBoard}>
    <header className={styles.reviewHeader}><div><span className={styles.eyebrow}>Appearance checkpoint</span><h1>Three workspaces, one shared conversation</h1><p>Static presentation mocks. Every value below is synthetic and deliberately disconnected from production.</p></div><Badge color="bronze"><FlaskConical size={13}/> Review fixture</Badge></header>
    <div className={styles.homeComparison}><DeveloperHome callbacks={callbacks}/><StudentHome/><ResearcherHome/></div>
    <div className={styles.reviewSurface}><CommandCenter callbacks={callbacks}/></div>
    <div className={styles.reviewSurface}><DecisionsQueue callbacks={callbacks}/></div>
  </div>;
}

