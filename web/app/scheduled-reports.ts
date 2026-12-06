import type {Message} from './workspace';

// Only fold identical, consecutive prompt/reply pairs from the same schedule.
// Keep the original message indices so links, saved replies and search still work.
export function repeatedReports(messages: Message[]) {
  const reports = new Map<number, number>();
  let start = -1;
  let previous = '';
  for (let i = 0; i < messages.length; i++) {
    const prompt = messages[i], reply = messages[i + 1];
    if (!prompt.request_id?.startsWith('schedule:') || !reply ||
        !['GPT','Claude'].includes(reply.speaker) || [prompt,reply].some(m =>
          m.run_id || m.related_chat || m.exchange || m.task_offer || m.references?.length || m.saved)) {
      start = -1;
      continue;
    }
    const signature = JSON.stringify([prompt.request_id.split(':')[1], prompt.text, reply.speaker, reply.text]);
    if (start !== -1 && previous === signature) {
      reports.set(start, (reports.get(start) || 1) + 1);
      reports.set(i, 0);
      reports.set(i + 1, 0);
    } else {
      start = i;
      previous = signature;
    }
    i++;
  }
  return reports;
}
