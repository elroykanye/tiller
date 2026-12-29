import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { clearSubmittedDraft, useSetupDraft } from './setup-draft';

it('keeps current drafts when a previous page finishes an asynchronous save', () => {
  const first = renderHook(() => useSetupDraft('async-save-test'));
  act(() => first.result.current[1]({ name: 'submitted', url: 'old url' }));
  const submitted = first.result.current[0];
  const finishOldSave = first.result.current[1];
  first.unmount();

  const reopened = renderHook(() => useSetupDraft('async-save-test'));
  act(() => reopened.result.current[1]((current) => ({ ...current, name: 'new draft' })));
  act(() => finishOldSave((current) => clearSubmittedDraft(current, submitted, ['name', 'url'])));
  expect(reopened.result.current[0]).toEqual({ name: 'new draft', url: 'old url' });

  const currentSubmission = reopened.result.current[0];
  reopened.unmount();
  act(() => finishOldSave((current) => clearSubmittedDraft(current, currentSubmission, ['name', 'url'])));
  const again = renderHook(() => useSetupDraft('async-save-test'));
  expect(again.result.current[0]).toEqual({});
});

it('shares updates between open instances and retains an intentionally empty field', () => {
  const one = renderHook(() => useSetupDraft('shared-draft-test'));
  const two = renderHook(() => useSetupDraft('shared-draft-test'));
  act(() => one.result.current[1]({ minutes: '' }));
  expect(two.result.current[0]).toEqual({ minutes: '' });
  act(() => two.result.current[1]((current) => ({ ...current, reason: 'later' })));
  expect(one.result.current[0]).toEqual({ minutes: '', reason: 'later' });
});
