// Read-only tools over a local repository. Two flavours of read_file:
//   whole:  returns the entire file (what most first-draft agents do)
//   ranged: requires a line range and caps it, so one call cannot flood the context
import fs from 'node:fs';
import path from 'node:path';

export const MAX_RANGE_LINES = 80;
export const MAX_GREP_HITS = 25;

export class ToolError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ToolError';
  }
}

function resolveInside(root, rel) {
  if (typeof rel !== 'string' || rel.length === 0) throw new ToolError('path is required');
  const abs = path.resolve(root, rel);
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new ToolError(`path escapes the repository: ${rel}`);
  if (!fs.existsSync(abs)) throw new ToolError(`no such file: ${rel}`);
  return abs;
}

function walk(root, dir, out) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === '.git' || ent.name === 'node_modules') continue;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(root, abs, out);
    else out.push(path.relative(root, abs));
  }
  return out;
}

export function makeTools(rootDir, { readMode = 'whole' } = {}) {
  const root = path.resolve(rootDir);

  const listFiles = ({ dir = '.' } = {}) => {
    const abs = resolveInside(root, dir);
    if (!fs.statSync(abs).isDirectory()) throw new ToolError(`not a directory: ${dir}`);
    return walk(root, abs, []).sort().join('\n');
  };

  const grep = ({ pattern, dir = '.' } = {}) => {
    if (!pattern) throw new ToolError('pattern is required');
    let re;
    try {
      re = new RegExp(pattern, 'i');
    } catch (e) {
      throw new ToolError(`invalid regex: ${e.message}`);
    }
    const abs = resolveInside(root, dir);
    const files = fs.statSync(abs).isDirectory() ? walk(root, abs, []) : [path.relative(root, abs)];
    const hits = [];
    for (const rel of files.sort()) {
      if (!/\.(js|md|json)$/.test(rel)) continue;
      const lines = fs.readFileSync(path.join(root, rel), 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (re.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim().slice(0, 160)}`);
      });
    }
    if (hits.length === 0) return 'no matches';
    const shown = hits.slice(0, MAX_GREP_HITS);
    const more = hits.length - shown.length;
    return shown.join('\n') + (more > 0 ? `\n... ${more} more matches; narrow the pattern or dir` : '');
  };

  const readFile = ({ path: rel, start_line, end_line } = {}) => {
    const abs = resolveInside(root, rel);
    if (fs.statSync(abs).isDirectory()) throw new ToolError(`is a directory: ${rel}`);
    const lines = fs.readFileSync(abs, 'utf8').split('\n');
    if (readMode === 'whole') return lines.map((l, i) => `${i + 1}: ${l}`).join('\n');
    const start = Number(start_line);
    const end = Number(end_line);
    if (!Number.isInteger(start) || !Number.isInteger(end)) {
      throw new ToolError(`start_line and end_line are required (file has ${lines.length} lines; use grep to find the lines you need)`);
    }
    if (start < 1 || end < start) throw new ToolError(`bad range ${start}-${end}`);
    const stop = Math.min(end, start + MAX_RANGE_LINES - 1, lines.length);
    const body = lines.slice(start - 1, stop).map((l, i) => `${start + i}: ${l}`).join('\n');
    return stop < end ? `${body}\n... truncated at ${MAX_RANGE_LINES} lines; request the next range if needed` : body;
  };

  const readDesc =
    readMode === 'whole'
      ? 'Read a file from the repository. Returns the whole file with line numbers.'
      : `Read lines start_line..end_line of a file (max ${MAX_RANGE_LINES} lines per call). Use grep first to find line numbers.`;
  const readParams =
    readMode === 'whole'
      ? { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] }
      : {
          type: 'object',
          properties: { path: { type: 'string' }, start_line: { type: 'integer' }, end_line: { type: 'integer' } },
          required: ['path', 'start_line', 'end_line'],
        };

  const defs = [
    {
      name: 'list_files',
      description: 'List files under a directory of the repository (default: repository root).',
      parameters: { type: 'object', properties: { dir: { type: 'string' } } },
      run: listFiles,
    },
    {
      name: 'grep',
      description: `Case-insensitive regex search over .js/.md/.json files. Returns path:line: text (max ${MAX_GREP_HITS} hits).`,
      parameters: { type: 'object', properties: { pattern: { type: 'string' }, dir: { type: 'string' } }, required: ['pattern'] },
      run: grep,
    },
    { name: 'read_file', description: readDesc, parameters: readParams, run: readFile },
  ];

  return {
    defs,
    // Shape Ollama expects in the `tools` field.
    schema: defs.map((d) => ({ type: 'function', function: { name: d.name, description: d.description, parameters: d.parameters } })),
    byName: Object.fromEntries(defs.map((d) => [d.name, d])),
  };
}
