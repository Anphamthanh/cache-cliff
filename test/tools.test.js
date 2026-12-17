import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { makeTools, ToolError, MAX_RANGE_LINES, MAX_GREP_HITS } from '../src/tools.js';

const repo = path.join(import.meta.dirname, 'fixture', 'repo');

test('read_file whole returns every line with numbers', () => {
  const t = makeTools(repo, { readMode: 'whole' });
  const out = t.byName.read_file.run({ path: 'lib/app.js' });
  assert.match(out, /^1: \/\/ fixture file/);
  assert.match(out, /3:   this.set\('answer', 42\);/);
});

test('read_file refuses paths outside the repository', () => {
  const t = makeTools(repo);
  assert.throws(() => t.byName.read_file.run({ path: '../../tools.test.js' }), ToolError);
});

test('ranged read_file needs a range and caps it', () => {
  const t = makeTools(repo, { readMode: 'ranged' });
  assert.throws(() => t.byName.read_file.run({ path: 'lib/long.js' }), /start_line and end_line are required \(file has 200 lines/);
  const out = t.byName.read_file.run({ path: 'lib/long.js', start_line: 1, end_line: 200 });
  const lines = out.split('\n');
  assert.equal(lines.length, MAX_RANGE_LINES + 1);
  assert.match(lines.at(-1), /truncated at 80 lines/);
  assert.deepEqual(t.schema.find((s) => s.function.name === 'read_file').function.parameters.required, ['path', 'start_line', 'end_line']);
});

test('grep caps hits and reports invalid regex as a tool error', () => {
  const t = makeTools(repo);
  const out = t.byName.grep.run({ pattern: 'needle' });
  assert.equal(out.split('\n').length, MAX_GREP_HITS + 1);
  assert.match(out, /75 more matches/);
  assert.throws(() => t.byName.grep.run({ pattern: '(' }), /invalid regex/);
  assert.equal(t.byName.grep.run({ pattern: 'zzz_nope' }), 'no matches');
});
