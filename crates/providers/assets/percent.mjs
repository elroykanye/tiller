// Finds text that is written with %XX escapes, once or several times over.

// The text with its ASCII escapes decoded once, and where each character began. Other escapes only get upper-case digits.
function unescape(text) {
  let plain = ''; const at = [];
  for (let i = 0; i < text.length;) {
    const code = text[i] === '%' && /^[0-9a-f]{2}$/i.test(text.slice(i + 1, i + 3)) ? parseInt(text.slice(i + 1, i + 3), 16) : -1;
    const step = code >= 0 && code < 128 ? 3 : 1;
    const taken = step === 3 ? String.fromCharCode(code) : code >= 0 ? text.slice(i, i + 3).toUpperCase() : text[i];
    for (let k = 0; k < taken.length; k++) at.push(i + (step === 1 ? k : 0));
    plain += taken; i += step === 3 ? 3 : taken.length;
  }
  at.push(text.length);
  return {plain, at};
}

// The text as written, then decoded once, twice and three times, as far as that changes it.
export function readings(text) {
  const found = [{plain:text, at:null}];
  while (found.length < 4 && /%[0-9a-f]{2}/i.test(found.at(-1).plain)) {
    const last = found.at(-1), next = unescape(last.plain);
    if (next.plain === last.plain) break;
    found.push({plain:next.plain, at:last.at ? next.at.map(i => last.at[i]) : next.at});
  }
  return found;
}

// Replaces what the pattern finds in any reading. Text that two readings find is replaced once.
export function hide(text, pattern, mark) {
  const spans = readings(text).flatMap(({plain, at}) => [...plain.matchAll(pattern)].map(match => {
    const start = match.index, end = start + match[0].length;
    return {start:at ? at[start] : start, end:at ? at[end] : end, mark:mark(match[0])};
  })).sort((a, b) => a.start - b.start || b.end - a.end);
  let shown = '', done = 0;
  for (const {start, end, mark} of spans) {
    if (end <= done) continue;
    if (start >= done) shown += text.slice(done, start) + mark;
    done = end;
  }
  return shown + text.slice(done);
}
