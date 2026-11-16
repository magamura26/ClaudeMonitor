// Search what you did: every turn of every recorded session, by words in the prompt, the answer,
// the files changed, the commands run or the session's title.
//
//   node tools/find.mjs <words...> [--dir <log folder>] [--since 7d|2026-11-01] [--limit 20] [--json]
//   node tools/find.mjs --index [--dir <log folder>]     build journals for logs that have none
//
// Claude-Monitor 0.8.0 and later write <log name>.journal.jsonl beside each log: one short line per
// finished turn. This script reads those; --index makes them for older logs by reading the log once.
// All words must match (any case). A phrase in quotes is one word.
import { createReadStream, createWriteStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const flag = name => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const value = args[i + 1];
  args.splice(i, 2);
  return value;
};
const has = name => {
  const i = args.indexOf(name);
  if (i >= 0) args.splice(i, 1);
  return i >= 0;
};

const dir = flag('--dir') ?? join(homedir(), '.claude', 'claude-monitor');
const limit = Number(flag('--limit') ?? 20);
const sinceArg = flag('--since');
const asJson = has('--json');
const doIndex = has('--index');
const redo = has('--reindex');
const words = args.map(w => w.toLowerCase());

if (!existsSync(dir)) {
  console.error(`No log folder at ${dir}. Pass --dir <folder>.`);
  process.exit(1);
}

function since(text) {
  if (text === undefined) return 0;
  const rel = /^(\d+)([dhm])$/.exec(text);
  if (rel) return Date.now() - Number(rel[1]) * { d: 86_400_000, h: 3_600_000, m: 60_000 }[rel[2]];
  const t = Date.parse(text);
  if (Number.isNaN(t)) {
    console.error(`--since: "${text}" is neither 7d / 12h / 30m nor a date.`);
    process.exit(1);
  }
  return t;
}

const cut = (text, max) => (text.length <= max ? text : `${text.slice(0, max)}…`);
// The person's own words: the reminders the app wraps around a prompt stay in the log.
const plain = text => text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim() || text.trim();
const journalOf = log => `${log.replace(/\.log$/i, '')}.journal.jsonl`;

// One journal line per finished main turn of a log, the way the recorder writes them as it runs.
async function indexLog(log) {
  const out = [];
  let session, title, entry, lastPrompt = '', n = 0, lineNo = 0;
  const lines = createInterface({ input: createReadStream(log, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const source of lines) {
    lineNo++;
    // Lines can be megabytes (a request body): only the ones the journal needs are parsed.
    const start = source.slice(0, 200);
    if (!/"k":"(head|stop)"|"ev":"(prompt\.submit|turn\.start|turn\.complete|tool\.call|classic\.UserPromptSubmit)"/.test(start)) continue;
    let r;
    try {
      r = JSON.parse(source);
    } catch {
      continue;
    }
    const d = r.data !== null && typeof r.data === 'object' ? r.data : {};
    if (r.k === 'head') {
      session = r.session ?? session;
      title = r.title ?? title;
    } else if (r.k === 'stop') {
      const u = r.usage;
      if (entry && u) {
        entry.tokens += (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
        if (r.agent === 'main') entry.model = u.model ?? entry.model;
      }
    } else if (r.k !== 'in') {
      continue;
    } else if (r.ev === 'classic.UserPromptSubmit') {
      if (typeof d.session_title === 'string' && d.session_title.trim()) title = d.session_title.trim();
    } else if (r.ev === 'prompt.submit') {
      if (typeof d.text === 'string') lastPrompt = d.text;
    } else if (r.ev === 'turn.start' && r.agent === undefined) {
      entry = { t0: r.t, seq0: r.seq, line: lineNo, prompt: typeof d.text === 'string' && d.text ? d.text : lastPrompt, files: [], reads: 0, cmds: [], agents: [], tools: {}, errors: 0, tokens: 0 };
    } else if (r.ev === 'tool.call' && entry) {
      const tool = String(d.tool);
      entry.tools[tool] = (entry.tools[tool] ?? 0) + 1;
      const file = d.file_path ?? d.notebook_path;
      if (tool === 'Read') entry.reads++;
      else if (typeof file === 'string' && ['Edit', 'Write', 'NotebookEdit'].includes(tool)) {
        const p = file.replace(/\\/g, '/');
        if (!entry.files.includes(p) && entry.files.length < 100) entry.files.push(p);
      } else if (typeof d.command === 'string' && entry.cmds.length < 100) entry.cmds.push(cut(d.command, 300));
      else if (tool === 'Agent' && typeof d.description === 'string' && entry.agents.length < 100) entry.agents.push(cut(d.description, 300));
    } else if (r.ev === 'turn.complete' && r.agent === undefined && entry) {
      out.push({
        v: 1, session, title, n: ++n, t0: entry.t0, t1: r.t, ms: typeof d.durationMs === 'number' ? d.durationMs : r.t - entry.t0, turn: d.turnId, reason: d.reason,
        prompt: cut(plain(entry.prompt), 4000), answer: typeof d.answer === 'string' ? cut(d.answer, 1200) : '',
        files: entry.files, reads: entry.reads, cmds: entry.cmds, agents: entry.agents, tools: entry.tools, errors: entry.errors, tokens: entry.tokens, model: entry.model,
        log: log.replace(/^.*[\\/]/, ''), seq0: entry.seq0, seq1: r.seq, line: entry.line,
      });
      entry = undefined;
    }
  }
  return out;
}

if (doIndex || redo) {
  const logs = readdirSync(dir).filter(f => /\.log$/i.test(f)).map(f => join(dir, f));
  let made = 0;
  for (const log of logs) {
    const journal = journalOf(log);
    if (existsSync(journal) && !redo) continue;
    const mb = (statSync(log).size / 1_048_576).toFixed(0);
    process.stderr.write(`indexing ${log.replace(/^.*[\\/]/, '')} (${mb} MB)… `);
    const entries = await indexLog(log);
    await new Promise((resolve, reject) => {
      const w = createWriteStream(journal, { encoding: 'utf8' });
      w.on('error', reject);
      w.end(entries.map(e => JSON.stringify(e)).join('\n') + (entries.length ? '\n' : ''), resolve);
    });
    process.stderr.write(`${entries.length} turns\n`);
    made++;
  }
  console.error(made === 0 ? 'Every log already has a journal.' : `Wrote ${made} journal${made === 1 ? '' : 's'} in ${dir}.`);
  if (words.length === 0) process.exit(0);
}

if (words.length === 0) {
  console.error('Usage: node tools/find.mjs <words...> [--dir <log folder>] [--since 7d] [--limit 20] [--json]\n       node tools/find.mjs --index [--dir <log folder>]');
  process.exit(1);
}

const from = since(sinceArg);
const hits = [];
let journals = 0;
for (const f of readdirSync(dir).filter(f => /\.journal\.jsonl$/i.test(f))) {
  journals++;
  for (const source of readFileSync(join(dir, f), 'utf8').split('\n')) {
    if (!source.trim()) continue;
    let e;
    try {
      e = JSON.parse(source);
    } catch {
      continue;
    }
    if ((e.t1 ?? e.t0 ?? 0) < from) continue;
    const fields = { title: e.title ?? '', prompt: e.prompt ?? '', answer: e.answer ?? '', files: (e.files ?? []).join('\n'), cmds: (e.cmds ?? []).join('\n'), agents: (e.agents ?? []).join('\n') };
    const hay = Object.values(fields).join('\n').toLowerCase();
    if (!words.every(w => hay.includes(w))) continue;
    // Where each word was found, with a little of what surrounds it.
    const where = [];
    for (const [name, text] of Object.entries(fields)) {
      if (name === 'prompt' || name === 'title') continue;
      const low = text.toLowerCase();
      const at = words.map(w => low.indexOf(w)).filter(i => i >= 0).sort((a, b) => a - b)[0];
      if (at === undefined) continue;
      const a = Math.max(0, at - 40);
      where.push(`${name}: ${a > 0 ? '…' : ''}${text.slice(a, at + 110).replace(/\s+/g, ' ')}${at + 110 < text.length ? '…' : ''}`);
    }
    hits.push({ ...e, journal: f, where });
  }
}

hits.sort((a, b) => (b.t0 ?? 0) - (a.t0 ?? 0));
const shown = hits.slice(0, limit);
if (asJson) {
  console.log(JSON.stringify(shown, null, 2));
} else if (journals === 0) {
  console.log(`No journals in ${dir}. Run: node tools/find.mjs --index --dir "${dir}"`);
} else if (hits.length === 0) {
  console.log(`Nothing matches ${words.map(w => `"${w}"`).join(' + ')} in ${journals} session${journals === 1 ? '' : 's'}.`);
} else {
  const two = n => String(n).padStart(2, '0');
  const when = t => {
    const d = new Date(t);
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
  };
  const dur = ms => (ms >= 60_000 ? `${Math.floor(ms / 60_000)}m${two(Math.round((ms % 60_000) / 1000))}s` : `${Math.round(ms / 1000)}s`);
  for (const e of shown) {
    console.log(`${when(e.t0)}  ${e.title ?? e.session ?? ''}  · turn ${e.n} · ${dur(e.ms ?? 0)} · ${e.tokens ?? 0} tok${e.errors ? ` · ${e.errors} failed` : ''}`);
    console.log(`  asked:   ${cut(String(e.prompt ?? '').replace(/\s+/g, ' '), 200)}`);
    for (const w of e.where) console.log(`  ${w}`);
    if ((e.files ?? []).length > 0) console.log(`  changed: ${e.files.length} file${e.files.length === 1 ? '' : 's'}: ${cut(e.files.map(p => p.replace(/^.*\//, '')).join(', '), 160)}`);
    console.log(`  log:     ${join(dir, e.log ?? e.journal.replace(/\.journal\.jsonl$/, '.log'))}  seq ${e.seq0}–${e.seq1}${e.line ? `  line ${e.line}` : ''}`);
    console.log('');
  }
  console.log(`${hits.length} turn${hits.length === 1 ? '' : 's'} match in ${journals} session${journals === 1 ? '' : 's'}${hits.length > shown.length ? `; showing the newest ${shown.length} (--limit)` : ''}.`);
}
