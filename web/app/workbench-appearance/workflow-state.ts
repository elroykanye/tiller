export type TaskReceipt = {
  phase: 'running' | 'finished' | 'stopped' | 'unknown';
  exitCode?: number;
  signal?: number;
  output?: string;
};

export function taskOutcome(task: TaskReceipt) {
  if (task.phase === 'running') return 'Running';
  if (task.phase === 'stopped') return 'Stopped';
  if (task.phase === 'unknown') return 'Status unavailable';
  if (task.signal !== undefined) return `Failed · signal ${task.signal}`;
  if (task.exitCode === undefined) return 'Awaiting exit receipt';
  if (task.exitCode !== 0) return `Failed · exit ${task.exitCode}`;
  if (task.output === '') return 'Passed · no output';
  return task.output === undefined ? 'Passed · output unavailable' : 'Passed · exit 0';
}

export type Assessment = 'got-it' | 'review';
export type GradeReceipt = {
  attemptId: string;
  cardId: string;
  assessment: Assessment;
  reviewDate?: string;
};

export function savedGrades<T extends Pick<GradeReceipt, 'attemptId' | 'cardId'>>(grades: readonly T[], attemptId: string) {
  return Array.from(new Map(grades.filter(grade => grade.attemptId === attemptId).map(grade => [grade.cardId, grade])).values());
}

export function nextPracticeCard<T extends { id: string }>(
  cards: readonly T[], grades: readonly Pick<GradeReceipt, 'attemptId' | 'cardId'>[], attemptId: string,
) {
  const completed = new Set(savedGrades(grades, attemptId).map(grade => grade.cardId));
  return cards.find(card => !completed.has(card.id));
}

export type SourceRef = {
  documentId: string;
  version: string;
  locator: { page?: number; span?: string };
};

export function citationKey(claimId: string, source: SourceRef) {
  return JSON.stringify([claimId, source.documentId, source.version, source.locator.page ?? null, source.locator.span ?? null]);
}

export function citationStatus(citation: SourceRef, sources: readonly SourceRef[]) {
  if (sources.some(source => citationKey('', source) === citationKey('', citation))) return 'Current';
  return sources.some(source => source.documentId === citation.documentId) ? 'Source changed' : 'Source missing';
}
