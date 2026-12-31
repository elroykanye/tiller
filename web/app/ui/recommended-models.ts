import type { Model } from '../../lib/teams-api';

export type RecommendedModels = { build: Model; review: Model; fallback: boolean };

/** Select only models Pi says are available on Go. Never substitute another provider silently. */
export function recommendedModels(models: Model[], names: Record<string, string> = {}): RecommendedModels | null {
  const normalized = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
  const go = models.filter((model) => normalized(model.provider) === 'opencodego' && !!model.id);
  const find = (suffix: string) => go.find((model) => [model.id, names[`${model.provider}/${model.id}`] ?? '']
    .some((value) => normalized(value).endsWith(suffix)));
  const build = find('deepseekv41flash');
  const review = find('glm53');
  const first = build ?? review ?? go[0];
  if (!first) return null;
  return {build: build ?? first, review: review ?? first, fallback: !build || !review};
}
