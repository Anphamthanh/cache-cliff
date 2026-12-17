// What the agent sends as context on each turn.
//   full:   append-only. Every earlier message is sent again, byte for byte.
//   window: the "token diet". Keep the system prompt, the question, and only the last `keep` messages.
//           Fewer tokens per call, but once the window is full the prompt changes right after the
//           question on every turn, so a server-side prefix (KV) cache can reuse almost nothing.

export function buildContext(messages, policy = { kind: 'full' }) {
  if (policy.kind === 'full') return messages;
  if (policy.kind !== 'window') throw new Error(`unknown history policy: ${policy.kind}`);
  const keep = policy.keep ?? 4;
  const head = messages.slice(0, 2); // system + user question
  const rest = messages.slice(2);
  if (rest.length <= keep) return messages;
  let tail = rest.slice(rest.length - keep);
  // Never start the window with tool results whose assistant tool call was dropped.
  while (tail.length && tail[0].role === 'tool') tail = tail.slice(1);
  return [...head, ...tail];
}

// Serialize the way the prompt is laid out, so we can compare what the model server saw last time.
export function serialize(messages) {
  return messages
    .map((m) => `<${m.role}${m.tool_name ? ':' + m.tool_name : ''}>${m.content ?? ''}${m.tool_calls ? JSON.stringify(m.tool_calls) : ''}`)
    .join('\n');
}

// How much of the previous request this request repeats from the first byte. A local server can only
// reuse its KV cache for that leading run, so everything after it has to be processed again.
//   prevReused: share of the previous prompt that survives as a prefix (1.0 = append-only)
//   newChars:   characters after the shared prefix, i.e. what the server must prefill this turn
export function prefixReuse(prev, next) {
  if (!prev || !next) return { sharedChars: 0, prevReused: 0, newChars: next ? next.length : 0 };
  const n = Math.min(prev.length, next.length);
  let i = 0;
  while (i < n && prev.charCodeAt(i) === next.charCodeAt(i)) i++;
  return { sharedChars: i, prevReused: i / prev.length, newChars: next.length - i };
}
