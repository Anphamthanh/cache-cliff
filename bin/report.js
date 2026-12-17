// Usage: npm run report [-- results/runs.jsonl]
// Summarizes bench runs per variant, and per model call by whether the prompt prefix survived.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './common.js';
import { QUESTIONS, grade } from '../src/questions.js';

const file = path.resolve(ROOT, process.argv[2] || 'results/runs.jsonl');
const byId = Object.fromEntries(QUESTIONS.map((q) => [q.id, q]));
// Re-grade from the stored answers so grader fixes apply to old runs too.
const runs = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).map((r) => ({ ...r, correct: grade(byId[r.questionId], r.answer) }));
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN;
};
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const fmt = (n, d = 0) => (Number.isFinite(n) ? n.toFixed(d) : 'n/a');

const variants = [...new Set(runs.map((r) => r.variant))];
console.log(`# ${runs.length} runs from ${path.relative(ROOT, file)} (model ${runs[0].model})\n`);
console.log('| variant | runs | correct | median wall s | mean wall s | mean input tokens / run | mean prefill s / run | prefill ms per 1k input tokens | tool errors | step-limit stops |');
console.log('|---|---|---|---|---|---|---|---|---|---|');
for (const v of variants) {
  const rs = runs.filter((r) => r.variant === v);
  const inTok = sum(rs.map((r) => r.inputTokens));
  const pre = sum(rs.map((r) => r.promptEvalMs));
  console.log(`| ${v} | ${rs.length} | ${rs.filter((r) => r.correct).length}/${rs.length} | ${fmt(median(rs.map((r) => r.wallMs)) / 1000, 1)} | ${fmt(sum(rs.map((r) => r.wallMs)) / rs.length / 1000, 1)} | ${fmt(inTok / rs.length)} | ${fmt(pre / rs.length / 1000, 1)} | ${fmt((pre / inTok) * 1000)} | ${sum(rs.map((r) => r.toolErrors))} | ${rs.filter((r) => r.stopReason === 'step_limit').length} |`);
}

// Per model call: does the time spent reading the prompt follow total tokens, or only the part that changed?
const calls = runs.flatMap((r) => r.calls.filter((c) => c.step > 1).map((c) => ({ ...c, variant: r.variant })));
const buckets = [
  ['prefix kept (append-only, reuse = 1.0)', (c) => c.prevReused >= 0.999],
  ['prefix broken (reuse < 0.5)', (c) => c.prevReused < 0.5],
];
console.log('\n| model calls (step 2+) | calls | median input tokens | median est. new tokens | median prefill ms | median prefill ms per 1k input tokens |');
console.log('|---|---|---|---|---|---|');
for (const [label, pred] of buckets) {
  const cs = calls.filter(pred);
  console.log(`| ${label} | ${cs.length} | ${fmt(median(cs.map((c) => c.inputTokens)))} | ${fmt(median(cs.map((c) => c.newTokensEst)))} | ${fmt(median(cs.map((c) => c.promptEvalMs)))} | ${fmt(median(cs.map((c) => (c.promptEvalMs / c.inputTokens) * 1000)))} |`);
}

console.log('\n| question | ' + variants.map((v) => `${v} wall s (in tok)`).join(' | ') + ' |');
console.log('|---|' + variants.map(() => '---').join('|') + '|');
for (const q of [...new Set(runs.map((r) => r.questionId))]) {
  const cells = variants.map((v) => {
    const rs = runs.filter((r) => r.questionId === q && r.variant === v);
    return `${fmt(median(rs.map((r) => r.wallMs)) / 1000, 1)} (${fmt(median(rs.map((r) => r.inputTokens)))})${rs.every((r) => r.correct) ? '' : ' ✗' + rs.filter((r) => !r.correct).length}`;
  });
  console.log(`| ${q} | ${cells.join(' | ')} |`);
}

// Controlled replay (bin/probe.js): same transcript, only the history policy differs.
const probeFile = path.resolve(ROOT, 'results/probe.jsonl');
if (fs.existsSync(probeFile)) {
  const rows = fs.readFileSync(probeFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const passes = [];
  for (const r of rows) {
    if (r.step === 1) passes.push({ policy: r.policy, rows: [] });
    passes.at(-1).rows.push(r);
  }
  console.log('\n## Controlled replay: same 6 file reads, full history vs sliding window\n');
  console.log('| pass | policy | input tokens (sum of 6 calls) | prefill s (sum) | step 6 input tokens | step 6 prefill s |');
  console.log('|---|---|---|---|---|---|');
  passes.forEach((p, i) => {
    const last = p.rows.at(-1);
    console.log(`| ${i + 1} | ${p.policy} | ${sum(p.rows.map((r) => r.inputTokens))} | ${fmt(sum(p.rows.map((r) => r.promptEvalMs)) / 1000, 1)} | ${last.inputTokens} | ${fmt(last.promptEvalMs / 1000, 1)} |`);
  });
}
