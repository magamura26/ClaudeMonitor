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
let maxBeforeHead = 0;
let sawHead = false;
let interleaved = 0;
const writers = [];
// Per writer (seq restarts per writer): its in lines not yet answered, its in and out lines by seq
// (for `same` and an http line's `of`), and the events whose out had data (for the older `same: true`).
const writerOpen = [];
const writerLines = [];
const writerOut = [];
const writerFirst = [];
let repeated = 0;
let otherWriter = 0;
let stopHttpMissing = 0;
let cutAt = 0;
let cutRefs = 0;

function assert(condition, message) {
  if (!condition) throw new Error(`line ${lineNumber}: ${message}`);
}

// Two writers can start seconds apart, so a line may be filed under the wrong one: look in its own
// writer first, then in the others, newest first.
function findIn(list, writer, test) {
  if (test(list[writer])) return writer;
  for (let i = list.length - 1; i >= 0; i--) if (i !== writer && test(list[i])) return i;
  return -1;
}

try {
  const stream = createReadStream(file, { encoding: 'utf8' });
  const input = createInterface({ input: stream, crlfDelay: Infinity });
  // readline does not forward all input stream errors to its async iterator.
  let streamError;
  stream.on('error', error => { streamError = error; input.close(); });

  for await (const source of input) {
    lineNumber++;
    let record;
    try {
      record = JSON.parse(lineNumber === 1 ? source.replace(/^﻿/, '') : source);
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
        beforeHead = 0;
        sawHead = false;
      }
      writers.push(record.seq);
      writerOpen.push(new Map());
      writerLines.push(new Map());
      writerOut.push(new Set());
      writerFirst.push(record.seq);
      writer = writers.length - 1;
      // A file whose first line is not seq 1 was cut (deleted or emptied while its writer ran): its run's
      // head and keyframe, and the lines its first references point at, are not in the file.
      if (record.seq > 1) { cutAt = record.seq; sawHead = true; needsKeyframe = false; }
    } else {
      if (writer !== writers.length - 1) interleaved++;
      writers[writer] = record.seq;
    }
    const beforeCut = seq => Number.isSafeInteger(seq) && seq < writerFirst[writer];

    if ((record.k === 'in' || record.k === 'out') && record.same !== undefined) {
      if (record.same === true) {
        assert(record.k === 'out', 'same: true is only for an out line (older logs)');
        const owner = findIn(writerOut, writer, seen => seen.has(record.ev));
        if (owner < 0 && writerFirst[writer] > 1) cutRefs++;
        else assert(owner >= 0, `same: true needs an earlier ${record.ev} out with data`);
      } else if (beforeCut(record.same)) cutRefs++;
      else {
        assert(Number.isSafeInteger(record.same) && record.same > 0 && record.same < record.seq, 'same must be the seq of an earlier line');
        const owner = findIn(writerLines, writer, lines => {
          const line = lines.get(record.same);
          return line !== undefined && line.k === record.k && line.ev === record.ev && line.data;
        });
        assert(owner >= 0, `same ${record.same} must point at an earlier ${record.k} ${record.ev} line that has the data`);
        if (owner !== writer) otherWriter++;
      }
      repeated++;
    }
    if (record.k === 'in' || record.k === 'out') {
      writerLines[writer].set(record.seq, { k: record.k, ev: record.ev, data: record.data !== undefined });
      if (record.k === 'out' && record.data !== undefined) writerOut[writer].add(record.ev);
    }
    if (record.k === 'http') {
      assert(Number.isSafeInteger(record.of) && record.of < record.seq, 'http of must be the seq of an earlier line');
      if (beforeCut(record.of)) cutRefs++;
      else {
        const owner = findIn(writerLines, writer, lines => {
          const line = lines.get(record.of);
          return line !== undefined && line.k === 'in' && line.ev === 'http.fetch';
        });
        assert(owner >= 0, `http of ${record.of} must point at an earlier http.fetch in line`);
        if (owner !== writer) otherWriter++;
      }
    }
    if (record.k === 'stop' && record.http !== undefined) {
      assert(Array.isArray(record.http) && record.http.every(Number.isSafeInteger), 'stop http must be a list of seqs');
      for (const of of record.http) {
        const owner = findIn(writerLines, writer, lines => {
          const line = lines.get(of);
          return line !== undefined && line.k === 'in' && line.ev === 'http.fetch';
        });
        if (owner < 0) stopHttpMissing++;
      }
    }
    if (record.k === 'head') {
      needsKeyframe = true;
      sawHead = true;
      runs++;
    } else if (!sawHead) {
      // 0.7.x could write a few events and a frame before its head (classic.SessionStart comes first): counted.
      beforeHeadTotal++;
      maxBeforeHead = Math.max(maxBeforeHead, ++beforeHead);
    }

    if (record.k === 'in') writerOpen[writer].set(record.seq, record.ev);
    // An err with no `of` is the recorder's own (ev recorder.*), not an engine event's result.
    if (record.k === 'err' && record.of === undefined) {
      assert(typeof record.ev === 'string' && record.ev.startsWith('recorder.'), 'err without of must be a recorder.* line');
    } else if ((record.k === 'out' || record.k === 'err') && beforeCut(record.of)) {
      cutRefs++;
    } else if (record.k === 'out' || record.k === 'err') {
      assert(Number.isSafeInteger(record.of) && record.of < record.seq, 'of must reference an earlier in record');
      const owner = findIn(writerOpen, writer, open => open.get(record.of) === record.ev);
      if (owner < 0) {
        assert(writerOpen.some(open => open.has(record.of)), 'of must reference an earlier in record');
        assert(false, 'response ev differs from its in record');
      }
      assert(Number.isFinite(record.dur) && record.dur >= 0, 'response dur must be nonnegative');
      writerOpen[owner].delete(record.of);
      if (owner !== writer) otherWriter++;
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
  if (backwards) console.log(`warning: time steps back ${backwards} time${backwards === 1 ? '' : 's'} (older recorder, or writers interleaved)`);
  if (writers.length > 1) console.log(`note: ${writers.length} writers (plugin instances) in this file; ${interleaved} line${interleaved === 1 ? '' : 's'} from an earlier writer after a later one started`);
  if (otherWriter) console.log(`note: ${otherWriter} reference${otherWriter === 1 ? '' : 's'} found in another writer than the one the line was filed under (writers started close together)`);
  if (repeated) console.log(`note: ${repeated} line${repeated === 1 ? '' : 's'} repeat the data of an earlier line (same); each points at a line that has it`);
  if (stopHttpMissing) console.log(`warning: ${stopHttpMissing} stop http entr${stopHttpMissing === 1 ? 'y does' : 'ies do'} not point at an http.fetch in line`);
  if (beforeHeadTotal) console.log(`note: ${beforeHeadTotal} line${beforeHeadTotal === 1 ? '' : 's'} before a run's head (at most ${maxBeforeHead} in one run)`);
  if (cutAt) console.log(`note: the file starts in the middle of a run (seq ${cutAt}): it was cut while its writer ran; ${cutRefs} reference${cutRefs === 1 ? '' : 's'} to lines before the cut`);
  for (const kind of kinds) console.log(`${kind}: ${counts[kind]}`);
} catch (error) {
  console.error(`Invalid log: ${error.message}`);
  process.exitCode = 1;
}
