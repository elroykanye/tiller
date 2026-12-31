'use client';
// The model a chat or task starts on, from Pi's get_available_models (the engine's /api/settings/pi/models), never from a
// fixed list. The choice is grouped by Pi's provider names, each with "Pi default (<provider>)" first (the closed
// select shows only the option, so it names the provider), then each model under Pi's own name for it, or its id where
// Pi gives none (no model id for the default: the engine uses
// the model Pi is set to for that provider, so Enter keeps your defaults). Only the two subscriptions have that default:
// every other provider offers its exact models. The engine's start routes take a provider and Pi's model id; the two
// subscriptions go by family ("GPT", "Claude"), every other provider by Pi's own id (crates/server/src/lib.rs runs_on).
import type { Model } from '../../lib/teams-api';
import type { ChatMode } from './chats-home';
import { ChoiceMenu } from './choice-menu';
import type { PiModels, TeamsClient } from './teams-client';

const FAMILY: Record<string, string> = { 'openai-codex': 'GPT', 'claude-code-cli': 'Claude' };
/** Sent on window when a provider key changed, so model choices that are already open read Pi's list again. */
export const MODELS_CHANGED = 'tiller:models-changed';

/** Sent on window to open Settings where other models are added. */
export const ADD_MODELS = 'tiller:add-models';
/** The model family people know a provider for, where the provider's own name does not say it (Elroy, 16 Dec: GLM is
 *  listed as Z.AI). The well-known providers, in the order they are offered. */
const FAMOUS: Record<string, string> = { deepseek: '', zai: 'GLM', moonshotai: 'Kimi', google: 'Gemini', xai: 'Grok', openrouter: '' };
export const WELL_KNOWN = Object.keys(FAMOUS);
export const familiarName = (id: string, name: string) => FAMOUS[id] ? `${FAMOUS[id]} (${name})` : name;

/** Every model Pi can run now: the two subscriptions' first, then each other provider's, in Pi's order. */
export function modelsOf(catalog: PiModels): Model[] {
  return [...catalog.gpt.map((id) => ({ provider: 'openai-codex', id })), ...catalog.claude.map((id) => ({ provider: 'claude-code-cli', id })),
    ...(catalog.available ?? []).filter((m) => !FAMILY[m.provider]).map(({ provider, id }) => ({ provider, id }))];
}

/** Pi's display names: a model's under "provider/id", a provider's under "provider/". */
export async function namesOf(catalog: PiModels, client: TeamsClient): Promise<Record<string, string>> {
  const rows = catalog.available ?? [];
  const names = Object.fromEntries(rows.filter((r) => typeof r.name === 'string' && r.name.trim()).map((r) => [`${r.provider}/${r.id}`, r.name!]));
  // The providers' names are asked for only when one is needed; without them a provider shows as its id.
  if (!client.providers || rows.every((r) => FAMILY[r.provider])) return names;
  const providers = await client.providers().then((r) => r.providers, () => []);
  return { ...names, ...Object.fromEntries(providers.map((p) => [`${p.id}/`, p.name])) };
}

/** Why there is nothing to choose, when Pi gives no reason of its own. */
export const modelsProblemOf = (catalog: PiModels): string | null =>
  catalog.claude_problem ?? (modelsOf(catalog).length ? null : 'Pi lists no models. Sign in to a provider or add a key in Settings, Models.');

/** What the composer says with nothing to choose. Every finished read gives a reason (modelsProblemOf), so no reason means
 *  Pi's list has not arrived yet: a start said "No models" for seconds while both keys were saved (walk, 16 Dec). */
export const noModelsText = (problem?: string | null) => problem ? `No models: ${problem}` : 'Loading models…';

/** Keep a subscription warning clear when the selected model belongs to a different provider. */
export function modelProblemForPick(problem: string, pick: RunPick): string {
  if (problem.startsWith('Claude Code is unavailable.') && pick.provider !== 'claude-code-cli' && pick.provider !== 'openai-codex')
    return 'Claude Code is unavailable. Your selected provider does not require Claude Code.';
  return problem;
}

/** The Pi provider behind a chat's model as the engine reports it: a family, or the provider's own id. */
export function providerOfFamily(family: string): string | null {
  return Object.keys(FAMILY).find((p) => FAMILY[p] === family) ?? (family || null);
}

/** A choice: a provider Pi lists and one of its model ids, or null for Pi's default on that provider. */
export type RunPick = { provider: string; id: string | null };

export function providersOf(models: Model[]): string[] {
  return [...new Set(models.map((m) => m.provider))];
}
/** The signed-in subscriptions, which run on Pi's default without a model being chosen. */
export const subscriptionsOf = (models: Model[]): string[] => providersOf(models).filter((p) => FAMILY[p]);

/** The pick in force: the one chosen if Pi still lists it, else Pi's default on the first subscription, else the first
 *  model of the first other provider. */
export function pickIn(models: Model[], chosen: RunPick | null): RunPick | null {
  const providers = providersOf(models);
  if (chosen && providers.includes(chosen.provider) && (chosen.id === null ? FAMILY[chosen.provider] : models.some((m) => m.provider === chosen.provider && m.id === chosen.id))) return chosen;
  const [subscription] = subscriptionsOf(models);
  return subscription ? { provider: subscription, id: null } : models[0] ? { ...models[0] } : null;
}

/** The start route's arguments after the title: the provider, then the mode when the engine takes one, then Pi's model id. */
export function startArgs(pick: RunPick, mode?: ChatMode): [string, ChatMode?, string?] {
  const family = FAMILY[pick.provider] ?? pick.provider;
  if (pick.id !== null) return [family, mode, pick.id];
  return mode !== undefined ? [family, mode] : [family];
}

/** The name a person knows each provider by (the Accounts page's names), never the provider's wire id. */
export const PROVIDER_NAME: Record<string, string> = { 'openai-codex': 'ChatGPT', 'claude-code-cli': 'Claude' };
export const providerName = (provider: string, names?: Record<string, string>) => PROVIDER_NAME[provider] ?? familiarName(provider, names?.[`${provider}/`] ?? provider);

/** The model choice, or the empty state with Pi's reason when Pi lists nothing the engine can start. A themed menu (sweep
 *  M1, P3): a native select drew its list in GTK's white and blue, and its chip cut "Pi default (claude-code-…" short. The
 *  closed chip names the provider and the model; its hint holds the whole name when the chip is cut. */
export function ModelPicker({ models, names, problem, pick, onPick, disabled, chip, unlisted }: {
  models: Model[]; /** Pi's display names (namesOf); an id with none shows as itself. */ names?: Record<string, string>; problem?: string | null; pick: RunPick | null; onPick: (p: RunPick) => void; disabled?: boolean;
  /** Drawn as the chats' model chip (a composer row), which shrinks to its row and cuts a long name short. */ chip?: boolean;
  /** An open chat's own model that Pi does not list now: shown as it is, marked, never swapped for another. */ unlisted?: boolean;
}) {
  const providers = providersOf(models);
  const label = (p: string, id: string | null) => id === null ? 'Pi default' : names?.[`${p}/${id}`] ?? id;
  // An open chat keeps naming its own model when Pi lists none, never the old run's (Reviewer, 18 Dec).
  if (!providers.length && pick && unlisted) {
    const reason = noModelsText(problem);
    const name = `${label(pick.provider, pick.id)} · not available now`;
    return <span className="c-chip c-model-chip" role="note" aria-label={name} aria-describedby="c-model-chip-why" data-tip={reason}>
      {name}<span id="c-model-chip-why" className="c-sr">{reason}</span></span>;
  }
  if (!providers.length || !pick) {
    return <span className="c-meta c-model-empty" role="note">{noModelsText(problem)}</span>;
  }
  const groups = providers.map((p) => ({ label: providerName(p, names), options: [
    ...(FAMILY[p] ? [{ value: `${p}/`, label: 'Pi default' }] : []),
    ...models.filter((m) => m.provider === p).map((m) => ({ value: `${p}/${m.id}`, label: label(p, m.id) })),
  ] }));
  return (
    <ChoiceMenu label="Model" value={`${pick.provider}/${pick.id ?? ''}`} groups={groups} disabled={disabled}
      find="Find a model" shown={`${providerName(pick.provider, names)} · ${label(pick.provider, pick.id)}${unlisted ? ' · not available now' : ''}`} brief={chip && (pick.id !== null || unlisted) ? `${label(pick.provider, pick.id)}${unlisted ? ' · not available now' : ''}` : undefined} chip={chip} more={{ label: 'Add other models…', onClick: () => window.dispatchEvent(new Event(ADD_MODELS)) }} className={chip ? 'c-chip c-model-chip' : 'c-model-pick'}
      onChange={(value) => { const [provider, ...id] = value.split('/'); onPick({ provider, id: id.join('/') || null }); }} />
  );
}
