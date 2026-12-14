// The Board header in a real browser, for scripts/check-board-layout: jsdom has no layout, so a label that runs past
// the pane's edge can only be measured here. Renders the whole app frame (CalmFrame) with the sample workspace and
// the test team, opens the Board as a person does, and exposes the measurements on window.__boardHeader.
import '@mantine/core/styles.css';
import '../app/ui/look.css';
import '../app/ui/look-team.css';
import { createRoot } from 'react-dom/client';
import { CalmFrame } from '../app/ui/frame';
import { sampleWorkspace } from '../app/ui/sample';
import { mockSnapshot } from '../app/ui/teams-mock';
import { TillerProvider } from '../app/ui/tiller-provider';

// ?chan=<px> starts with that channel height saved, as a person who dragged the channel up has (preview 14 Dec).
const savedChan = new URLSearchParams(location.search).get('chan');
if (savedChan) localStorage.setItem('tiller.channelHeight', savedChan); else localStorage.removeItem('tiller.channelHeight');
const snapshot = structuredClone(mockSnapshot);
// The live 900 px frame of 10 Dec: 1.7M of 2M used, so the label is as long as it gets with a cap.
// The same frame's team: a haiku manager, two lanes (Build and Review) and nothing waiting on the person, so no ask
// opens over the header.
const live = snapshot.teams[0];
live.budget = { ...live.budget, used: 1_700_000, limit: 2_000_000 };
live.managerModel = { ...live.managerModel, id: 'haiku' };
live.lanes = live.lanes.slice(0, 2).map((l, i) => ({ ...l, name: i ? 'Review' : 'Build' }));
live.inbox = [];
// The live Manager letter that ended in a tool call written as text (team store, 10 Dec 13:04:54Z).
// Enough earlier letters that the channel scrolls, so a resize can lose the newest one (10 Dec at 900 px).
const earlier = Array.from({ length: 10 }, (_, i) => ({ id: `earlier-${i}`, from: 'manager', to: 'team', at: '2026-12-10T13:0' + i + ':00+01:00',
  taskId: null, entryId: null, text: `Check ${i + 1}: Build is on its task and Review is waiting for the handover; nothing needs you yet.` }));
live.channel = [...live.channel, ...earlier, { id: 'live-invoke', from: 'manager', to: 'team', at: '2026-12-10T14:04:54+01:00', taskId: null, entryId: null,
  text: 'The Review lane reports PASS, but its task still shows `running` in the last status I read. I\'ll check the current state before reporting.\n\n\n<invoke_tool name="team_status">\n</invoke>' }];
snapshot.pendingEdits = [];
const team = { teams: snapshot.teams, templates: snapshot.templates, models: [] };

createRoot(document.getElementById('root')!).render(
  <TillerProvider>
    <CalmFrame workspace={sampleWorkspace} team={team} />
  </TillerProvider>,
);

const openBoard = () => (document.querySelector('[aria-label="Board: manager and lanes"]') as HTMLElement | null)?.click();
(window as unknown as { __openBoard: () => void }).__openBoard = openBoard;

(window as unknown as { __boardHeader: () => unknown }).__boardHeader = () => {
  const label = document.querySelector('.c-team-bud em') as HTMLElement | null;
  const head = document.querySelector('.c-main-head') as HTMLElement | null;
  if (!label || !head) return null;
  const l = label.getBoundingClientRect();
  const h = head.getBoundingClientRect();
  const contentRight = h.right - parseFloat(getComputedStyle(head).paddingRight);
  // What a person sees at the label's last letter: the label itself, or whatever covers or clips it there.
  const atEnd = document.elementFromPoint(Math.min(l.right - 2, innerWidth - 1), l.top + l.height / 2);
  return {
    window: innerWidth,
    text: label.textContent,
    labelRight: Math.round(l.right),
    chipRight: Math.round(label.closest('.c-chip')!.getBoundingClientRect().right),
    headContentRight: Math.round(contentRight),
    labelVisibleAtEnd: atEnd === label || label.contains(atEnd),
    labelClipped: label.scrollWidth > label.clientWidth + 1,
    fontsReady: document.fonts.status,
    widths: Object.fromEntries(['.c-team-row', '.c-team-info', '.c-chips', '.c-team-btns'].map((sel) => {
      const el = document.querySelector(sel);
      return [sel, el ? Math.round(el.getBoundingClientRect().width) : null];
    })),
    channelGap: (() => { const c = document.querySelector('.c-msgs') as HTMLElement | null;
      return c ? Math.round(c.scrollHeight - c.scrollTop - c.clientHeight) : null; })(),
    lanesHeight: (() => { const c = document.querySelector('.c-lanes') as HTMLElement | null; return c ? Math.round(c.getBoundingClientRect().height) : null; })(),
    channelHeight: (() => { const c = document.querySelector('.c-chan') as HTMLElement | null; return c ? Math.round(c.getBoundingClientRect().height) : null; })(),
    channelScrolls: (() => { const c = document.querySelector('.c-msgs') as HTMLElement | null; return c ? c.scrollHeight > c.clientHeight : null; })(),
    chipWidths: [...document.querySelectorAll('.c-chips > .c-chip')].map((el) => Math.round(el.getBoundingClientRect().width)),
  };
};
