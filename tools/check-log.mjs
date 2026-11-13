import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';

const kinds = ['head', 'in', 'out', 'err', 'step', 'block', 'stop', 'msg', 'frame', 'compact'];
const counts = Object.fromEntries(kinds.map(kind => [kind, 0]));
const file = process.argv[2];
if (!file || process.argv.length !== 3) {
  console.error('Usage: node tools/check-log.mjs <session.log>');
  process.exit(1);
}

let lineNumber = 0;
let previousSeq = 0;
let previousTime = -Infinity;
let needsKeyframe = true;
let runs = 0;
const inputs = new Map();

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
    assert(record.t >= previousTime, 't decreased');
    assert(lineNumber !== 1 || record.k === 'head', 'the first record must be head');

    if (record.k === 'head') {
      // A recorder reload appends a new head and may restart its module-local seq.
      inputs.clear();
      needsKeyframe = true;
      runs++;
    } else {
      assert(record.seq > previousSeq, 'seq must increase within a run (only head may reset it)');
    }

    if (record.k === 'in') inputs.set(record.seq, { ev: record.ev, t: record.t });
    if (record.k === 'out' || record.k === 'err') {
      const input = inputs.get(record.of);
      assert(Number.isSafeInteger(record.of) && record.of < record.seq && input,
        'of must reference an earlier in record in this run');
      assert(record.ev === input.ev, 'response ev differs from its in record');
      assert(Number.isFinite(record.dur) && record.dur >= 0, 'response dur must be nonnegative');
      inputs.delete(record.of);
    }
    if (record.k === 'frame' && needsKeyframe) {
      assert(record.key === true, 'the first frame of a run must be a keyframe');
      needsKeyframe = false;
    }

    counts[record.k]++;
    previousSeq = record.seq;
    previousTime = record.t;
  }
  if (streamError) throw streamError;
  assert(lineNumber > 0, 'file is empty');
  assert(counts.frame > 0, 'no frames found');
  console.log(`Valid log: ${lineNumber} records, ${runs} run${runs === 1 ? '' : 's'}.`);
  for (const kind of kinds) console.log(`${kind}: ${counts[kind]}`);
} catch (error) {
  console.error(`Invalid log: ${error.message}`);
  process.exitCode = 1;
}
