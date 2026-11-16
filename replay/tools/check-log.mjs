import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';

const kinds = ['head', 'in', 'out', 'err', 'step', 'block', 'stop', 'msg', 'frame', 'compact', 'http', 'git'];
const counts = Object.fromEntries(kinds.map(kind => [kind, 0]));
const file = process.argv[2];
if (!file || process.argv.length !== 3) {
  console.error('Usage: node tools/check-log.mjs <session.log>');
  process.exit(1);
}

let lineNumber = 0;
let previousTime = -Infinity;
let needsKeyframe = true;
let runs = 0;
let backwards = 0;
let beforeHead = 0;
let beforeHeadTotal = 0;
let sawHead = false;
let inputs = new Map();
let previousInputs = new Map();
let interleaved = 0;
const writers = [];

function assert(condition, message) {
  if (!condition) throw new Error(`line ${lineNumber}: ${message}`);
}

try {
  const stream = createReadStream(file, { encoding: 'utf8' });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  // readline does not forward all input stream errors to its async iterator.
  let streamError;
  stream.on('error', error => { streamError = error; lines.close(); });

  for await (const source of lines) {
    lineNumber++;
    let record;
    try {
      record = JSON.parse(lineNumber === 1 ? source.replace(/^\uFEFF/, '') : source);
    } catch {
      throw new Error(`line ${lineNumber}: invalid JSON`);
    }
    assert(record !== null && typeof record === 'object' && !Array.isArray(record), 'expected an object');
    assert(Object.hasOwn(counts, record.k), `unknown kind ${JSON.stringify(record.k)}`);
    assert(Number.isSafeInteger(record.seq) && record.seq > 0, 'seq must be a positive safe integer');
    assert(Number.isSafeInteger(record.t) && record.t >= 0, 't must be epoch milliseconds');
    // Recorder 0.5.0 could write a line with a time read before an await: counted, not fatal.
    if (record.t < previousTime) backwards++;

    // A recorder reload restarts its module-local seq at 1. The first lines of a run may come
    // before its head (the session.start `in`), so a restart is a drop to a low seq, on any kind.
    // Each writer (plugin instance) numbers its lines from 1. A reload, or a second host process,
    // starts a new writer that may write alongside the old one: a line continues the writer whose
    // last seq is the highest below its own.
    let writer = -1;
    writers.forEach((last, i) => { if (last < record.seq && (writer < 0 || last >= writers[writer])) writer = i; });
    if (writer < 0 || (record.seq === 1 && writers.length > 0)) {
      assert(writers.length === 0 || record.seq === 1, 'seq must increase within a writer (a new writer starts at 1)');
      if (writers.length > 0) {
        previousInputs = inputs;
        inputs = new Map();
        beforeHead = 0;
        sawHead = false;
      }
      writers.push(record.seq);
    } else {
      if (writer !== writers.length - 1) interleaved++;
      writers[writer] = record.seq;
    }
    if (record.k === 'head') {
      needsKeyframe = true;
      sawHead = true;
      runs++;
    } else if (!sawHead) {
      beforeHeadTotal++;
      assert(++beforeHead <= 5, 'no head record in the first lines of a run');
    }

    if (record.k === 'in') inputs.set(record.seq, { ev: record.ev, t: record.t });
    // An err with no `of` is the recorder's own (ev recorder.*), not an engine event's result.
    if (record.k === 'err' && record.of === undefined) {
      assert(typeof record.ev === 'string' && record.ev.startsWith('recorder.'), 'err without of must be a recorder.* line');
    } else if (record.k === 'out' || record.k === 'err') {
      const input = inputs.get(record.of) ?? previousInputs.get(record.of);
      assert(Number.isSafeInteger(record.of) && record.of < record.seq && input,
        'of must reference an earlier in record');
      assert(record.ev === input.ev, 'response ev differs from its in record');
      assert(Number.isFinite(record.dur) && record.dur >= 0, 'response dur must be nonnegative');
      inputs.delete(record.of);
      previousInputs.delete(record.of);
    }
    if (record.k === 'frame' && needsKeyframe) {
      assert(record.key === true, 'the first frame of a run must be a keyframe');
      needsKeyframe = false;
    }

    counts[record.k]++;

    previousTime = Math.max(previousTime, record.t);
  }
  if (streamError) throw streamError;
  assert(lineNumber > 0, 'file is empty');
  // A log written with "include Claude-Monitor" off has no frames: the monitor's own state is not in it.
  if (counts.frame === 0) console.log('note: no frames (the log was written without Claude-Monitor itself)');
  console.log(`Valid log: ${lineNumber} records, ${runs} run${runs === 1 ? '' : 's'}.`);
  if (backwards) console.log(`warning: time steps back ${backwards} time${backwards === 1 ? '' : 's'} (older recorder)`);
  if (writers.length > 1) console.log(`note: ${writers.length} writers (plugin instances) in this file; ${interleaved} line${interleaved === 1 ? '' : 's'} from an earlier writer after a later one started`);
  if (beforeHeadTotal) console.log(`note: ${beforeHeadTotal} line${beforeHeadTotal === 1 ? '' : 's'} before a run's head`);
  for (const kind of kinds) console.log(`${kind}: ${counts[kind]}`);
} catch (error) {
  console.error(`Invalid log: ${error.message}`);
  process.exitCode = 1;
}
