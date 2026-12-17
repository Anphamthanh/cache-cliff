// Fetch the corpus the agent answers questions about: expressjs/express pinned at v5.1.0.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve(import.meta.dirname, '..', 'corpus', 'express');
if (fs.existsSync(path.join(dir, 'lib', 'express.js'))) {
  console.log(`corpus already present: ${dir}`);
} else {
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  execFileSync('git', ['clone', '--depth', '1', '--branch', 'v5.1.0', 'https://github.com/expressjs/express.git', dir], { stdio: 'inherit' });
}
