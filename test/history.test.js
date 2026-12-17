import test from 'node:test';
import assert from 'node:assert/strict';
import { buildContext, serialize, prefixReuse } from '../src/history.js';

const convo = (turns) => {
  const m = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'q' }];
  for (let i = 1; i <= turns; i++) {
    m.push({ role: 'assistant', content: '', tool_calls: [{ function: { name: 'grep', arguments: { pattern: String(i) } } }] });
    m.push({ role: 'tool', tool_name: 'grep', content: `result ${i} `.repeat(50) });
  }
  return m;
};

test('full history is sent unchanged', () => {
  const m = convo(5);
  assert.equal(buildContext(m, { kind: 'full' }), m);
});

test('window keeps system + question + last messages, never starting on a tool result', () => {
  const ctx = buildContext(convo(5), { kind: 'window', keep: 3 });
  assert.deepEqual(ctx.slice(0, 2).map((x) => x.role), ['system', 'user']);
  assert.equal(ctx[2].role, 'assistant');
  assert.equal(ctx.length, 4);
});

test('append-only reuses the whole previous prompt; a sliding window does not', () => {
  const a = convo(4), b = convo(5);
  const full = prefixReuse(serialize(buildContext(a, { kind: 'full' })), serialize(buildContext(b, { kind: 'full' })));
  assert.equal(full.prevReused, 1);
  const win = prefixReuse(serialize(buildContext(a, { kind: 'window', keep: 4 })), serialize(buildContext(b, { kind: 'window', keep: 4 })));
  assert.ok(win.prevReused < 0.1, `window reuse was ${win.prevReused}`);
  assert.ok(win.newChars > full.newChars, 'window must re-send more unseen text than append-only');
});
