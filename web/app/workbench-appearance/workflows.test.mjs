import { test } from 'node:test';
import assert from 'node:assert/strict';
import { citationKey, citationStatus, taskOutcome, nextPracticeCard, savedGrades } from './workflow-state.ts';

test('task outcome requires an exit receipt and distinguishes silent runs, missing output and failures', () => {
  assert.equal(taskOutcome({ phase: 'finished', output: '' }), 'Awaiting exit receipt');
  assert.equal(taskOutcome({ phase: 'finished', exitCode: 0, output: '' }), 'Passed · no output');
  assert.equal(taskOutcome({ phase: 'finished', exitCode: 0 }), 'Passed · output unavailable');
  assert.equal(taskOutcome({ phase: 'finished', exitCode: 1, output: '' }), 'Failed · exit 1');
  assert.equal(taskOutcome({ phase: 'stopped', exitCode: 0 }), 'Stopped');
});

test('practice advances after acknowledged grades for this attempt only', () => {
  const cards = [{ id: 'a' }, { id: 'b' }];
  const grades = [
    { attemptId: 'other', cardId: 'a', assessment: 'got-it' },
    { attemptId: 'mine', cardId: 'a', assessment: 'review' },
  ];
  assert.equal(nextPracticeCard(cards, [], 'mine')?.id, 'a');
  assert.equal(nextPracticeCard(cards, grades, 'mine')?.id, 'b');
  assert.deepEqual(savedGrades(grades, 'mine'), grades.slice(1));
  assert.equal(nextPracticeCard(cards, [...grades, { attemptId: 'mine', cardId: 'b' }], 'mine'), undefined);
});

test('citation identity is stable across retries and detects replacement and removal', () => {
  const source = { documentId: 'doc', version: 'v1', locator: { page: 18 } };
  const key = citationKey('claim', source);
  assert.equal(key, citationKey('claim', { ...source, locator: { page: 18 } }));
  assert.notEqual(key, citationKey('claim', { ...source, locator: { page: 19 } }));
  assert.notEqual(key, citationKey('claim', { ...source, locator: { page: 18, span: 'paragraph-2' } }));
  assert.equal(citationStatus(source, [source]), 'Current');
  assert.equal(citationStatus(source, [{ ...source, version: 'v2' }]), 'Source changed');
  assert.equal(citationStatus(source, []), 'Source missing');
});
