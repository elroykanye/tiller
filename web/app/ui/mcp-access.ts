export type ToolCatalog = { defaults?: Record<string, string[]>; projects?: Record<string, Record<string, string[]>> };
export type ToolExpectation = { current: string[] | null; default: string[] | null };
export type ToolDraft = { selected: string[]; baseline: ToolExpectation };

export const toolDraftKey = (server: string, project?: string) => JSON.stringify([server, project ?? null]);
export function readToolDraft(raw: string | undefined): ToolDraft | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as ToolDraft;
    if (!Array.isArray(value.selected) || !value.selected.every((tool) => typeof tool === 'string') || !value.baseline || !('current' in value.baseline) || !('default' in value.baseline)) return null;
    return value;
  } catch { return null; }
}

export function toolExpectation(catalog: ToolCatalog, server: string, project?: string): ToolExpectation {
  return {
    current: (project ? catalog.projects?.[project]?.[server] : catalog.defaults?.[server]) ?? null,
    default: project ? catalog.defaults?.[server] ?? null : null,
  };
}

export function sameToolExpectation(a: ToolExpectation, b: ToolExpectation): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function describeToolExpectation(value: ToolExpectation, project: boolean): string {
  const list = (tools: string[] | null) => tools === null ? 'all tools' : tools.length ? tools.join(', ') : 'no tools';
  if (!project) return `General default: ${list(value.current)}.`;
  return value.current === null ? `Project uses the general default: ${list(value.default)}.` : `Project override: ${list(value.current)}. General default: ${list(value.default)}.`;
}
