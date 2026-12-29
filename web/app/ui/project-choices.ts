export type ProjectChoice = { id: string; name?: string; root?: string | null };

/** Use the folder to distinguish projects with the same name, then the ID if needed. */
export function projectChoices(projects: ProjectChoice[]) {
  const counts = new Map<string, number>();
  for (const project of projects) {
    const name = project.name || project.id;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const labels = projects.map((project) => {
    const name = project.name || project.id;
    return { value: project.id, label: counts.get(name)! > 1 ? `${name} · ${project.root || project.id}` : name };
  });
  const labelCounts = new Map<string, number>();
  labels.forEach(({ label }) => labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1));
  return labels.map((item) => labelCounts.get(item.label)! > 1 ? { ...item, label: `${item.label} · ${item.value}` } : item);
}
