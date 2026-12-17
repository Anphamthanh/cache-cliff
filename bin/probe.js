// Controlled version of the bench: the SAME scripted transcript (real express files read one by one)
// sent turn by turn with the full history and with the sliding window. Only the history policy
// differs, so any time difference is the prefix cache, not the model choosing another path.
// Usage: npm run probe [-- results/probe.jsonl]
import fs from 'node:fs';
import path from 'node:path';
import * as Sentry from '@sentry/node';
import { ollamaChat } from '../src/ollama.js';
import { makeTools } from '../src/tools.js';
import { buildContext, serialize, prefixReuse } from '../src/history.js';
import { SYSTEM_PROMPT } from '../src/agent.js';
import { CORPUS, MODEL, ROOT, requireCorpus, warmUp, finish } from './common.js';

requireCorpus();
const out = path.resolve(ROOT, process.argv[2] || 'results/probe.jsonl');
const tools = makeTools(CORPUS, { readMode: 'whole' });
const FILES = ['lib/express.js', 'lib/utils.js', 'lib/view.js', 'lib/request.js', 'lib/application.js', 'lib/response.js'];
const transcript = [];
FILES.forEach((f, i) => {
  transcript.push({ role: 'assistant', content: '', tool_calls: [{ id: `call_${i}`, function: { name: 'read_file', arguments: { path: f } } }] });
  transcript.push({ role: 'tool', tool_name: 'read_file', tool_call_id: `call_${i}`, content: tools.byName.read_file.run({ path: f }) });
});
const question = 'Summarize, in one sentence, what the last file you read is responsible for.';

await warmUp();
for (const policy of [{ kind: 'full' }, { kind: 'window', keep: 4 }, { kind: 'full' }, { kind: 'window', keep: 4 }]) {
  const label = policy.kind;
  await Sentry.startNewTrace(() =>
    Sentry.startSpan({ op: 'gen_ai.invoke_agent', name: `invoke_agent probe-${label}`, attributes: { 'gen_ai.operation.name': 'invoke_agent', 'gen_ai.agent.name': `probe-${label}`, 'cache_cliff.variant': `probe-${label}` } }, async () => {
      let prev = null;
      // a different system line per pass, so a pass never reuses the previous pass's cache
      const messages = [{ role: 'system', content: `${SYSTEM_PROMPT} (probe ${Date.now()})` }, { role: 'user', content: question }];
      for (let step = 0; step < FILES.length; step++) {
        messages.push(transcript[2 * step], transcript[2 * step + 1]);
        const ctx = buildContext(messages, policy);
        const ser = serialize(ctx);
        const reuse = prefixReuse(prev, ser);
        prev = ser;
        const r = await Sentry.startSpan({ op: 'gen_ai.chat', name: `chat ${MODEL}`, attributes: { 'gen_ai.operation.name': 'chat', 'gen_ai.provider.name': 'ollama', 'gen_ai.request.model': MODEL, 'gen_ai.agent.name': `probe-${label}`, 'cache_cliff.variant': `probe-${label}`, 'cache_cliff.step': step + 1, 'cache_cliff.prev_prompt_reused': Number(reuse.prevReused.toFixed(3)) } }, async (span) => {
          const res = await ollamaChat({ model: MODEL, messages: ctx, maxTokens: 1 });
          span.setAttributes({ 'gen_ai.response.model': res.model, 'gen_ai.usage.input_tokens': res.inputTokens, 'gen_ai.usage.output_tokens': res.outputTokens, 'cache_cliff.prompt_eval_ms': res.promptEvalMs });
          return res;
        });
        const row = { ts: new Date().toISOString(), policy: label, step: step + 1, file: FILES[step], inputTokens: r.inputTokens, promptEvalMs: r.promptEvalMs, wallMs: r.wallMs, prevReused: Number(reuse.prevReused.toFixed(3)) };
        fs.appendFileSync(out, JSON.stringify(row) + '\n');
        console.error(`${label.padEnd(6)} step ${row.step} ${row.file.padEnd(18)} in=${row.inputTokens} prefill=${row.promptEvalMs}ms reused=${row.prevReused}`);
      }
    }),
  );
}
await finish();
