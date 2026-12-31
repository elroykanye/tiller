'use client';
// The chats home (TILLER-SPEC-0.1.0 row 1): Tiller opens here. Typing starts a chat with your defaults; Enter sends.
// Each chat has a permission mode and can work in the open folder or without one.
import { forwardRef, useMemo, type KeyboardEvent } from 'react';
import { Button, Title } from '@mantine/core';
import { Segmented, StateSymbol } from './frame-parts';
import type { CalmTask } from './sample';
import type { Model } from '../../lib/teams-api';
import { ModelPicker, modelProblemForPick, type RunPick } from './run-model';
import { MESSAGE_LIMIT_NOTICE, messageExceedsLimit } from '../../lib/message-size';

export type ChatMode = 'allow_all' | 'allow_edits' | 'ask_edits' | 'plan_first';
export const CHAT_MODES: { value: ChatMode; label: string }[] = [
  { value: 'allow_all', label: 'Full auto' },
  { value: 'allow_edits', label: 'Edit auto' },
  { value: 'ask_edits', label: 'Ask before edits' },
  { value: 'plan_first', label: 'Plan' },
];

export type ChatsHomeProps = {
  /** The open folder's name, or '' when there is none. */
  folder: string;
  /** Where the chat works: in the open folder, or in no folder. Offered only when the engine can start a folderless chat. */
  where?: 'folder' | 'none';
  onWhere?: (where: 'folder' | 'none') => void;
  text: string;
  onText: (text: string) => void;
  /** Pi's models (get_available_models) and why the list is empty, if it is; the pick in force and its setter. */
  models: Model[];
  modelsProblem?: string | null;
  /** Pi's display name per "provider/id". */
  modelNames?: Record<string, string>;
  pick: RunPick | null;
  onPick: (pick: RunPick) => void;
  mode: ChatMode;
  onMode: (mode: ChatMode) => void;
  /** The engine takes a chat's mode; until it does the picker is shown disabled with the reason. */
  modeAvailable?: boolean;
  busy: boolean;
  error: string | null;
  onStart: () => void;
  /** Chats outside any team, newest first as the engine lists them. */
  chats: CalmTask[];
  onOpen: (id: string) => void;
  onAddProject?: () => void;
  /** Opens the folder's files in Code; absent when no folder is open. */
  onOpenFiles?: () => void;
  /** Starts the prompt once per subscription; absent without the route. */
  onStartTwo?: () => void;
  /** The providers Pi lists that a chat can start on; two are needed to run on two models. */
  twoProviders?: string[];
  /** Sample data: no start route, so nothing is sent and no model is needed. */
  sample?: boolean;
};

export const ChatsHome = forwardRef<HTMLTextAreaElement, ChatsHomeProps>(function ChatsHome(
  { folder, where = 'folder', onWhere, text, onText, models, modelNames, modelsProblem, pick, onPick, mode, onMode, modeAvailable = false, busy, error, onStart, chats, onOpen, onAddProject, onOpenFiles, onStartTwo, twoProviders = [], sample = false }, composer,
) {
  const oversized = useMemo(() => messageExceedsLimit(text), [text]);
  const canChat = folder !== '' || !!onWhere;
  const canStart = canChat && text.trim() !== '' && !busy && !oversized && (pick !== null || sample);
  const keys = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (canStart) onStart(); }
  };
  return (
    <div className="c-home">
      <Title order={1} className="c-home-title">What do you want to do?</Title>
      <div className="c-cbox c-home-box">
        <textarea id="c-home-text" ref={composer} aria-label="Start a chat" value={text} rows={3} placeholder={canChat ? 'Ask, plan or build. Enter sends.' : 'Add a folder first.'}
          disabled={!canChat || busy} aria-describedby={!folder ? 'c-home-folder-why' : oversized ? 'c-home-size-why' : undefined} onChange={(e) => onText(e.target.value)} onKeyDown={keys} />
        <div className="c-crow">
          {onWhere && folder
            ? <Segmented label="Folder" value={where} onChange={onWhere} options={[{ value: 'folder', label: folder }, { value: 'none', label: 'No folder' }]} />
            : <span className="c-chip" aria-label={folder ? `Folder ${folder}` : 'No folder'}>{folder || 'No folder'}</span>}
          <ModelPicker chip models={models} names={modelNames} problem={modelsProblem} pick={pick} onPick={onPick} />
          <Segmented label="Mode" value={mode} onChange={onMode} options={CHAT_MODES} disabled={!modeAvailable}
            describedBy={modeAvailable ? undefined : 'c-home-mode-why'} />
          <span className="c-crow-fill" />
          <Button variant="filled" type="button" disabled={!canStart} onClick={onStart}>{busy ? 'Starting…' : 'Start chat'}</Button>
        </div>
      </div>
      {pick && modelsProblem && <p className="c-meta c-home-note" role="note">{modelProblemForPick(modelsProblem, pick)}</p>}
      <RunOptions folder={folder} where={where} canStart={canStart} onStartTwo={onStartTwo} providers={twoProviders} />
      {!modeAvailable && <p id="c-home-mode-why" className="c-meta c-home-note">The engine does not take a chat&apos;s mode yet, so chats run as your project is set up.</p>}
      {!folder && <p id="c-home-folder-why" className="c-meta c-home-note">{canChat ? 'No project yet. Start a chat here, or add a folder to work with files.' : 'Add a project folder to start a chat.'}
        {onAddProject && <> <Button variant="default" size="compact-sm" type="button" onClick={onAddProject}>Add project</Button></>}</p>}
      {oversized ? <p id="c-home-size-why" className="c-meta c-home-note" role="alert">{MESSAGE_LIMIT_NOTICE}</p>
        : error && <p className="c-meta c-home-note" role="alert">{error}</p>}
      {onOpenFiles && <p className="c-home-note"><button type="button" className="c-home-link" onClick={onOpenFiles}>Open project files</button></p>}
      <section className="c-home-recent" aria-labelledby="c-home-recent-h">
        <h2 id="c-home-recent-h" className="c-home-h">Recent chats</h2>
        {chats.length === 0 ? <p className="c-meta">No chats yet. Type above to start one.</p> : (
          <ul className="c-home-list">
            {chats.map((t) => (
              <li key={t.id}>
                {/* Drawn as the sidebar draws a task, the state under the title (sweep H2). */}
                <button type="button" className="c-row2" aria-label={t.title} aria-describedby={t.note ? `c-home-chat-${t.id}` : undefined} onClick={() => onOpen(t.id)}>
                  <span className="c-row2-title"><StateSymbol state={t.state} />{t.title}</span>
                  {t.note && <span id={`c-home-chat-${t.id}`} className="c-meta c-row2-meta">{t.note}</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
});

/** Plan 3.10, solo part (Manager decision, 7 Dec): the prototype New task sheet's run choices, on the home where spec [1]
 *  and [22] start a solo chat, as one collapsed row. It never blocks Enter or adds a step: closed, it is one line. Only
 *  routes the engine has are live; the rest say why. No branch name is shown: the engine names none before a start. */
function RunOptions({ folder, where, canStart, onStartTwo, providers }: { folder: string; where: 'folder' | 'none'; canStart: boolean; onStartTwo?: () => void; providers: string[] }) {
  const inFolder = folder !== '' && where === 'folder';
  const two = providers.length >= 2;
  return (
    <details className="c-home-run" aria-label="Run options">
      <summary className="c-meta">Run options</summary>
      <div className="c-home-run-body">
        <div className="c-fld" role="group" aria-label="Where it runs">
          <small>Where it runs</small>
          <div className="c-opts">
            <button type="button" className="c-opt" disabled aria-pressed={inFolder} aria-describedby="c-run-folder-why">This folder<em>shares your files</em></button>
            <button type="button" className="c-opt" disabled aria-describedby="c-run-worktree-why">Git worktree<em>own folder</em></button>
            <button type="button" className="c-opt" disabled aria-describedby="c-run-docker-why">Docker<em>sealed</em></button>
          </div>
          <p id="c-run-folder-why" className="c-meta">{inFolder ? 'This chat uses the selected project folder. Edits follow the permission mode you choose.' : 'A chat with no folder is not tied to a project.'}</p>
          <p id="c-run-worktree-why" className="c-meta" hidden>Separate Git worktrees are not available for these chats yet.</p>
          <p id="c-run-docker-why" className="c-meta" hidden>The engine cannot run a chat in Docker yet.</p>
        </div>
        <div className="c-fld" role="group" aria-label="When it finishes">
          <small>When it finishes</small>
          <div className="c-opts">
            {['Review with agent', 'Run tests', 'Notify me'].map((a) => (
              <button key={a} type="button" className="c-opt" disabled aria-describedby="c-run-after-why">{a}</button>
            ))}
          </div>
          <p id="c-run-after-why" className="c-meta">The engine does not act when a chat finishes yet, so nothing is run after it.</p>
        </div>
        <div className="c-fld">
          <Button variant="default" size="compact-sm" type="button" disabled={!onStartTwo || !inFolder || !two || !canStart}
            aria-describedby="c-run-two-why" onClick={onStartTwo}>Run on two models</Button>
          <p id="c-run-two-why" className="c-meta">{!onStartTwo ? 'Sample data: nothing can be started.'
            : !inFolder ? 'Two models need a project folder.'
            : !two ? (providers.length ? `Pi lists only ${providers[0]}; a second provider must be signed in to run on two models.` : 'Pi lists no models to run on.')
            : `Starts the prompt on ${providers[0]} and ${providers[1]} in the same folder. Their edits can overlap.`}</p>
        </div>
      </div>
    </details>
  );
}
