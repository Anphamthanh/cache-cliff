import fs from 'node:fs';
import path from 'node:path';
import * as Sentry from '@sentry/node';
import { ollamaChat } from '../src/ollama.js';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const CORPUS = path.join(ROOT, 'corpus', 'express');
export const MODEL = process.env.MODEL || 'gpt-oss:20b';

export function requireCorpus() {
  if (!fs.existsSync(path.join(CORPUS, 'lib', 'express.js'))) {
    console.error('corpus missing: run `npm run corpus` first');
    process.exit(1);
  }
}

// Load the model before measuring, so the first traced call is not a cold load.
export async function warmUp() {
  const r = await ollamaChat({ model: MODEL, messages: [{ role: 'user', content: 'Reply with ok.' }] });
  return r.loadMs;
}

export async function finish() {
  const sent = await Sentry.flush(15000);
  if (process.env.SENTRY_DSN) console.error(sent ? 'traces flushed to Sentry' : 'WARNING: Sentry flush timed out');
  else console.error('SENTRY_DSN not set: traces were not sent anywhere');
}
