'use client';
// The model a chat or task starts on, from Pi's get_available_models (the engine's /api/settings/pi/models), never from a
// fixed list. The choice is grouped by Pi's provider names, each with "Pi default (<provider>)" first (the closed
// select shows only the option, so it names the provider), then each model under Pi's own name for it, or its id where
// Pi gives none (no model id for the default: the engine uses
// the model Pi is set to for that provider, so Enter keeps your defaults). The engine's start routes take the family and
// Pi's model id; the family is the engine's wire value for the two providers it can start (crates/server/src/lib.rs:224,
// teams.rs:573-574), not a label shown to anyone.
import type { Model } from '../../lib/teams-api';
import type { ChatMode } from './chats-home';
import { ChoiceMenu } from './choice-menu';

export type Family = 'GPT' | 'Claude';
const FAMILY: Record<string, Family> = { 'openai-codex': 'GPT', 'claude-code-cli': 'Claude' };

/** The Pi provider behind an engine family, as the engine reports a chat's model. */
export function providerOfFamily(family: string): string | null {
  return Object.keys(FAMILY).find((p) => FAMILY[p] === family) ?? null;
}

/** A choice: a provider Pi lists and one of its model ids, or null for Pi's default on that provider. */
export type RunPick = { provider: string; id: string | null };

/** The providers Pi lists that the engine can start, in Pi's order. */
export function providersOf(models: Model[]): string[] {
  return [...new Set(models.map((m) => m.provider))].filter((p) => FAMILY[p]);
}

/** The pick in force: the one chosen if Pi still lists it, else Pi's default on the first provider Pi lists. */
export function pickIn(models: Model[], chosen: RunPick | null): RunPick | null {
  const providers = providersOf(models);
  if (chosen && providers.includes(chosen.provider) && (chosen.id === null || models.some((m) => m.provider === chosen.provider && m.id === chosen.id))) return chosen;
  return providers.length ? { provider: providers[0], id: null } : null;
}

/** The start route's arguments after the title: family, then the mode when the engine takes one, then Pi's model id. */
export function startArgs(pick: RunPick, mode?: ChatMode): [Family, ChatMode?, string?] {
  const family = FAMILY[pick.provider];
  if (pick.id !== null) return [family, mode, pick.id];
  return mode !== undefined ? [family, mode] : [family];
}

/** The name a person knows each provider by (the Accounts page's names), never the provider's wire id. */
export const PROVIDER_NAME: Record<string, string> = { 'openai-codex': 'ChatGPT', 'claude-code-cli': 'Claude' };
export const providerName = (provider: string) => PROVIDER_NAME[provider] ?? provider;

/** The model choice, or the empty state with Pi's reason when Pi lists nothing the engine can start. A themed menu (sweep
 *  M1, P3): a native select drew its list in GTK's white and blue, and its chip cut "Pi default (claude-code-…" short. The
 *  closed chip names the provider and the model; its hint holds the whole name when the chip is cut. */
export function ModelPicker({ models, names, problem, pick, onPick, disabled, chip }: {
  models: Model[]; /** Pi's display name per "provider/id"; an id with none shows as itself. */ names?: Record<string, string>; problem?: string | null; pick: RunPick | null; onPick: (p: RunPick) => void; disabled?: boolean;
  /** Drawn as the chats' model chip (a composer row), which shrinks to its row and cuts a long name short. */ chip?: boolean;
}) {
  const providers = providersOf(models);
  if (!providers.length || !pick) {
    return <span className="c-meta c-model-empty" role="note">No models: {problem || 'Pi lists none. Sign in to a provider in Settings.'}</span>;
  }
  const label = (p: string, id: string | null) => id === null ? 'Pi default' : names?.[`${p}/${id}`] ?? id;
  const groups = providers.map((p) => ({ label: providerName(p), options: [
    { value: `${p}/`, label: 'Pi default' },
    ...models.filter((m) => m.provider === p).map((m) => ({ value: `${p}/${m.id}`, label: label(p, m.id) })),
  ] }));
  return (
    <ChoiceMenu label="Model" value={`${pick.provider}/${pick.id ?? ''}`} groups={groups} disabled={disabled}
      shown={`${providerName(pick.provider)} · ${label(pick.provider, pick.id)}`} chip={chip} className={chip ? 'c-chip c-model-chip' : 'c-model-pick'}
      onChange={(value) => { const [provider, ...id] = value.split('/'); onPick({ provider, id: id.join('/') || null }); }} />
  );
}
