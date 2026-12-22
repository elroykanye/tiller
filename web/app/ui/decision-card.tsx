'use client';
// A decision for you (TILLER-SPEC-0.1.0 section 4): the agent asking, what it proposes and tried, and 2 to 4 choices
// with the recommended one marked. The same card pops up when the question arrives and stays in Needs you.
import { useState } from 'react';
import { Button } from '@mantine/core';
import type { InboxItem } from '../../lib/teams-api';

/** The choice the asker recommends: the one its recommendation names, else none (never a guess from the order). */
export function recommendedChoice(item: Pick<InboxItem, 'choices' | 'recommendation'>): string | null {
  const said = item.recommendation.trim().toLowerCase();
  if (!said) return null;
  const exact = item.choices.find((c) => c.label.trim().toLowerCase() === said);
  if (exact) return exact.id;
  // The longest label the recommendation starts with or mentions, so "Allow once, then ask" picks "Allow once" over "Allow".
  const named = [...item.choices].sort((a, b) => b.label.length - a.label.length)
    .find((c) => c.label.trim() && (said.startsWith(c.label.trim().toLowerCase()) || said.includes(c.label.trim().toLowerCase())));
  return named?.id ?? null;
}

export type DecisionCardProps = {
  /** A team's question, or a PA recommendation or tool approval shaped the same way (attention.ts). */
  item: Pick<InboxItem, 'id' | 'title' | 'proposed' | 'tried' | 'recommendation' | 'choices'>;
  /** Who asks: the manager, a lane by name, or PA. */
  who: string;
  /** The team the question comes from. */
  team: string;
  onAnswer: (choiceId: string) => void | Promise<unknown>;
  /** Shown in the popup only: keeps the question in Needs you and closes the card. */
  onLater?: () => void;
  /** Goes to where the question came from: its task, or the team's board. */
  onOpen?: () => void;
  /** "1 of 3" in the popup when more are waiting. */
  position?: string;
  headingLevel?: 2 | 3;
  pending?: boolean;
};

export function DecisionCard({ item, who, team, onAnswer, onLater, onOpen, position, headingLevel = 3, pending = false }: DecisionCardProps) {
  const [sending, setSending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const recommended = recommendedChoice(item);
  const H = headingLevel === 2 ? 'h2' : 'h3';
  const answer = (id: string) => {
    setSending(id); setError(null);
    void Promise.resolve(onAnswer(id)).then(() => setSending(null), (err: unknown) => { setSending(null); setError(err instanceof Error ? err.message : String(err)); });
  };
  return (
    <article className="c-decision" aria-label={item.title}>
      <div className="c-decision-who"><b>{who}</b> asks · {team}{position && <span className="c-meta"> · {position}</span>}</div>
      <H className="c-decision-title">{item.title}</H>
      {item.proposed && <p>{item.proposed}</p>}
      {item.tried && <p className="c-meta">Tried: {item.tried}</p>}
      {item.recommendation && <p className="c-decision-rec">Recommends: {item.recommendation}</p>}
      <div className="c-decision-acts">
        {item.choices.map((c) => (
          <span key={c.id} className="c-decision-choice">
            <Button type="button" variant={c.id === recommended ? 'filled' : 'default'} disabled={sending !== null || pending}
              aria-describedby={c.id === recommended ? `rec-${item.id}` : undefined} onClick={() => answer(c.id)}>
              {sending === c.id ? 'Sending…' : c.label}
            </Button>
            {c.id === recommended && <span id={`rec-${item.id}`} className="c-decision-tag">Recommended</span>}
          </span>
        ))}
        {onLater && <Button type="button" variant="subtle" onClick={onLater}>Later</Button>}
        {onOpen && <Button type="button" variant="subtle" aria-label={`Open ${item.title}`} onClick={onOpen}>Open</Button>}
      </div>
      {pending && sending === null && <p className="c-meta" role="status">Sending decision…</p>}
      {error && <p className="c-meta" role="alert">{error}</p>}
    </article>
  );
}
