// Usage: npm run ask <variant> "<question>"   (variant: naive | diet | fixed)
import { runAgent } from '../src/agent.js';
import { CORPUS, MODEL, requireCorpus, warmUp, finish } from './common.js';

const [variant = 'fixed', ...rest] = process.argv.slice(2);
const question = rest.join(' ') || "Where is the 'trust proxy' setting compiled into a function?";
requireCorpus();
await warmUp();
const r = await runAgent({ question, variant, corpusDir: CORPUS, model: MODEL });
console.log(JSON.stringify({ ...r, calls: undefined }, null, 2));
console.table(r.calls);
await finish();
