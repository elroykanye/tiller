// One vocabulary for one thing (Manager, frame 112; TILLER-SPEC-0.1.0 section 2: "Every chat has a mode ... full auto,
// edit auto or plan. That includes lanes."): a lane's permission and a chat's mode carry the same names everywhere.
import { describe, expect, it } from 'vitest';
import { CHAT_MODES } from './chats-home';
import { PERMISSION_MODES } from './conversation';
import { MODES } from './team-model';

describe('mode names', () => {
  it('a lane uses the chat names Full auto, Edit auto and Plan, in the board, the lane panel and the status bar', () => {
    for (const { value, label } of CHAT_MODES) {
      expect(PERMISSION_MODES.find((m) => m.value === value)?.label).toBe(label);
      expect(MODES.find((m) => m.id === value)?.label).toBe(label);
    }
  });
});
