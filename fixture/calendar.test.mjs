import test from 'node:test';
import assert from 'node:assert/strict';
import { overlaps } from './calendar.mjs';

test('adjacent bookings may share a boundary', () => {
  assert.equal(overlaps({start: 9, end: 10}, {start: 10, end: 11}), false);
});
test('bookings with intersecting times overlap', () => {
  assert.equal(overlaps({start: 9, end: 11}, {start: 10, end: 12}), true);
});
