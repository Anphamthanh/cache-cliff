// Runs the agent against a scripted fake model and a fake Sentry ingest server, then checks the
// envelopes the real @sentry/node SDK sent: invoke_agent, chat and execute_tool spans with token usage.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import * as Sentry from '@sentry/node';

const bodies = [];
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    let buf = Buffer.concat(chunks);
    if (req.headers['content-encoding'] === 'gzip') buf = zlib.gunzipSync(buf);
    bodies.push(buf.toString('utf8'));
    res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
Sentry.init({ dsn: `http://testkey@127.0.0.1:${server.address().port}/1`, tracesSampleRate: 1.0 });
const { runAgent } = await import('../src/agent.js');

const repo = path.join(import.meta.dirname, 'fixture', 'repo');

function scriptedChat(script) {
  let i = 0;
  return async ({ messages }) => {
    const message = script[i++](messages);
    return { message, model: 'fake-model', doneReason: 'stop', inputTokens: 100 * i, outputTokens: 10, promptEvalMs: 5, evalMs: 5, loadMs: 1, wallMs: 12 };
  };
}

test('agent answers, records tool errors, and emits Agent Tracing spans', async () => {
  const chat = scriptedChat([
    () => ({ role: 'assistant', content: '', tool_calls: [{ function: { name: 'read_file', arguments: { path: 'lib/missing.js' } } }] }),
    (msgs) => {
      assert.match(msgs.at(-1).content, /^ERROR: no such file/);
      return { role: 'assistant', content: '', tool_calls: [{ function: { name: 'grep', arguments: { pattern: 'answer' } } }] };
    },
    (msgs) => {
      assert.match(msgs.at(-1).content, /lib\/app.js:3/);
      return { role: 'assistant', content: "It is set in lib/app.js: this.set('answer', 42)." };
    },
  ]);
  const r = await runAgent({ question: 'Where is answer set?', questionId: 't1', variant: 'naive', corpusDir: repo, model: 'fake-model', chat });
  assert.equal(r.stopReason, 'answered');
  assert.equal(r.steps, 3);
  assert.equal(r.toolCalls, 2);
  assert.equal(r.toolErrors, 1);
  assert.equal(r.inputTokens, 600);
  assert.deepEqual(r.errors.map((e) => e.message), ['no such file: lib/missing.js']);

  await Sentry.flush(5000);
  const all = bodies.join('\n');
  for (const op of ['gen_ai.invoke_agent', 'gen_ai.chat', 'gen_ai.execute_tool']) assert.ok(all.includes(`"${op}"`), `missing span op ${op}`);
  for (const attr of ['gen_ai.usage.input_tokens', 'gen_ai.usage.output_tokens', 'gen_ai.tool.call.arguments', 'gen_ai.input.messages', 'cache_cliff.prompt_eval_ms', 'cache_cliff.prev_prompt_reused']) {
    assert.ok(all.includes(attr), `missing attribute ${attr}`);
  }
  assert.ok(all.includes('no such file: lib/missing.js'), 'tool error result should be on the span');
  assert.ok(all.includes('internal_error'), 'failed tool span should carry error status');
});

test('step limit stops a looping agent and marks the run', async () => {
  const loop = () => ({ role: 'assistant', content: '', tool_calls: [{ function: { name: 'list_files', arguments: {} } }] });
  const r = await runAgent({ question: 'loop', variant: 'fixed', corpusDir: repo, model: 'fake-model', maxSteps: 3, chat: scriptedChat([loop, loop, loop]) });
  assert.equal(r.stopReason, 'step_limit');
  assert.equal(r.answer, null);
});

test('an empty turn gets one nudge, a second empty turn is a failure', async () => {
  const empty = () => ({ role: 'assistant', content: '', thinking: 'hmm' });
  const r = await runAgent({ question: 'q', variant: 'fixed', corpusDir: repo, model: 'fake-model', chat: scriptedChat([empty, (msgs) => {
    assert.match(msgs.at(-1).content, /You returned no answer/);
    return { role: 'assistant', content: 'lib/app.js' };
  }]) });
  assert.equal(r.stopReason, 'answered');
  assert.equal(r.nudges, 1);
  const r2 = await runAgent({ question: 'q', variant: 'fixed', corpusDir: repo, model: 'fake-model', chat: scriptedChat([empty, empty]) });
  assert.equal(r2.stopReason, 'empty_answer');
});

test.after(() => server.close());
