// Usage: npm run bench [variants=naive,diet,fixed] [repeats=1] [out=results/runs.jsonl]
// Runs every question with every variant (interleaved, so each variant sees the same machine state)
// and appends one JSON line per run.
import fs from 'node:fs';
import path from 'node:path';
import { runAgent } from '../src/agent.js';
import { QUESTIONS, grade } from '../src/questions.js';
import { CORPUS, MODEL, ROOT, requireCorpus, warmUp, finish } from './common.js';

const [variantsArg = 'naive,diet,fixed', repeatsArg = '1', outArg = 'results/runs.jsonl'] = process.argv.slice(2);
const variants = variantsArg.split(',');
const out = path.resolve(ROOT, outArg);
const only = process.env.ONLY ? new Set(process.env.ONLY.split(',')) : null;
requireCorpus();
fs.mkdirSync(path.dirname(out), { recursive: true });
console.error(`model load before run: ${await warmUp()} ms`);

for (let rep = 1; rep <= Number(repeatsArg); rep++) {
  for (const q of QUESTIONS) {
    if (only && !only.has(q.id)) continue;
    for (const variant of variants) {
      const cacheSalt = `${Date.now().toString(36)}-${rep}`;
      const r = await runAgent({ question: q.question, questionId: q.id, variant, corpusDir: CORPUS, model: MODEL, cacheSalt });
      const row = { ts: new Date().toISOString(), model: MODEL, rep, cacheSalt, ...r, correct: grade(q, r.answer) };
      fs.appendFileSync(out, JSON.stringify(row) + '\n');
      console.error(`${q.id.padEnd(17)} ${variant.padEnd(6)} ${row.correct ? 'PASS' : 'FAIL'} steps=${r.steps} in=${r.inputTokens} wall=${r.wallMs}ms prefill=${r.promptEvalMs}ms (${r.stopReason})`);
    }
  }
}
await finish();
