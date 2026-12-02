// The answers a person can click when the AI ends with a question: the choices of
// its ask_user tool, or else, when the answer ends with "?", the items of the list
// just before that question (e.g. "1. **Cartoon** - the classic ribbon"). The
// person can always write their own answer instead.
const ITEM = /^\s*(?:[-*+]|\d{1,2}[.)])\s+(?:\[[ xX]\]\s+)?(.+)$/;
const plain = t => t.replace(/[*_`]+/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim();

function labelOf(item) {
  const bold = /^\*\*(.+?)\*\*/.exec(item) || /^__(.+?)__/.exec(item);
  let label = bold ? bold[1] : item.split(/\s+[-–—]\s+|:\s+/)[0];
  label = plain(label).replace(/[:.]$/, '');
  return label.length >= 1 && label.length <= 80 ? label : null;
}

export function asksQuestion(message) {
  if (!message || message.role === 'user' || message.status === 'stopped' || message.status === 'error') return false;
  return Boolean(message.ask) || /\?\s*(\*\*|_|\))?\s*$/.test((message.content || '').trim());
}

export default function choicesOf(message) {
  if (!asksQuestion(message)) return [];
  if (message.ask && Array.isArray(message.ask.choices) && message.ask.choices.length) {
    return message.ask.choices.filter(c => typeof c === 'string' && c.trim()).slice(0, 8);
  }
  const lines = (message.content || '').trim().split('\n');
  // From the end: at most two lines of text (the question) after the list.
  let k = lines.length - 1;
  let text = 0;
  while (k >= 0 && !ITEM.test(lines[k])) {
    if (lines[k].trim()) text += 1;
    if (text > 2) return [];
    k -= 1;
  }
  const items = [];
  while (k >= 0 && (ITEM.test(lines[k]) || /^\s{2,}\S/.test(lines[k]) || !lines[k].trim())) {
    const m = ITEM.exec(lines[k]);
    if (m && !/^\s{2,}/.test(lines[k])) items.unshift(m[1]);
    k -= 1;
  }
  const labels = [...new Set(items.map(labelOf).filter(Boolean))];
  return labels.length >= 2 && labels.length <= 8 ? labels : [];
}
