// The team channel (prototype.html: the .chan strip under the board; drawChan and chanSend). Letters are the engine's
// team.channel; a message is a `message` command. Replies come from the manager and lanes through the engine, never
// from this component.
import { useEffect, useRef, useState } from 'react';
import type { Team } from '../../lib/teams-api';
import { Icon } from './team-icons';
import { letterAuthor, letterTarget, parseMention, type Dispatch } from './team-model';

/** HH:MM of an ISO time in the team's configured time zone; invariant digits. */
export function teamClock(iso: string, timeZone: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(d);
  } catch {
    return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
  }
}

export interface TeamChannelProps {
  team: Team;
  dispatch: Dispatch;
  /** Set by a lane's "Message" action: puts the text in the field and focuses it. Change the nonce to repeat. */
  prefill?: { text: string; nonce: number } | null;
}

export function TeamChannel({ team, dispatch, prefill }: TeamChannelProps) {
  const [min, setMin] = useState(false);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLOListElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    if (!prefill) return;
    setMin(false);
    setDraft(prefill.text);
    setError(null);
  }, [prefill?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (prefill && !min) input.current?.focus(); }, [prefill?.nonce, min]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep the newest letter in view unless the reader scrolled up (prototype drawChan).
  useEffect(() => {
    const b = box.current;
    if (b && stick.current) b.scrollTop = b.scrollHeight;
  }, [team.channel.length]);

  const send = () => {
    if (!draft.trim()) return;
    const parsed = parseMention(team, draft);
    if ('error' in parsed) { setError(parsed.error); return; }
    if (!parsed.text) { setError('Write a message after the name.'); return; }
    // The draft stays until the engine took the message; a rejection keeps it and says why (audit #9).
    setError(null);
    void Promise.resolve(dispatch({ kind: 'message', to: parsed.to, text: parsed.text }))
      .then(() => setDraft(''), (err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  };

  return (
    <section className="c-chan" data-min={min} aria-label="Team channel">
      <div className="c-chan-h">
        Team channel <em>the manager, every lane, and you</em>
        <button type="button" className="c-ib" onClick={() => setMin(!min)} aria-label={min ? 'Show the channel' : 'Hide the channel'}>
          <Icon name={min ? 'send' : 'down'} />
        </button>
      </div>
      {!min && (
        <>
          <ol className="c-msgs" ref={box} style={{ listStyle: 'none', margin: 0 }}
            onScroll={(e) => { const b = e.currentTarget; stick.current = b.scrollHeight - b.scrollTop - b.clientHeight < 8; }}>
            {team.channel.map((m) => {
              const who = letterAuthor(team, m.from);
              const to = letterTarget(team, m.to);
              return (
                <li key={m.id} className="c-msg">
                  <time dateTime={m.at}>{teamClock(m.at, team.limits.timezone)}</time>
                  <span className="c-msg-w" data-who={m.from === 'human' ? 'you' : undefined}>
                    {who}{to && <> <small>→ {to}</small></>}
                  </span>
                  <span>{m.text}</span>
                </li>
              );
            })}
            {!team.channel.length && <li className="c-lnote">No messages yet.</li>}
          </ol>
          <div>
            <div className="c-chan-c">
              <input ref={input} className="c-field" aria-label="Message the team" autoComplete="off" value={draft}
                placeholder={team.lanes[0] ? `Message the manager, or start with @${team.lanes[0].name} to message a lane directly` : 'Message the manager'}
                onChange={(e) => { setDraft(e.target.value); setError(null); }}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } }} />
              <button type="button" className="c-btn c-btn-primary" onClick={send}><Icon name="send" /> Send</button>
            </div>
            {error && <div className="c-chan-err" role="alert">{error}</div>}
          </div>
        </>
      )}
    </section>
  );
}
