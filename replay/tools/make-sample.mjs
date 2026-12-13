import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const start = Date.parse('2026-11-13T09:00:00.000Z');
const main = 'main';
const worker = 'rounding-tests';
const turn = 'turn-checkout-1';
const rows = [];
const at = seconds => start + Math.round(seconds * 1000);
const copy = value => structuredClone(value);
function pushRow(t, k, fields) {
  if (rows.length && t < rows.at(-1).t) throw new Error(`Time moved backwards at ${(t - start) / 1000}s`);
  const record = { k, seq: rows.length + 1, t, ...copy(fields) };
  rows.push(record);
  return record.seq;
}
// Lines due later (an HTTP call's response): written just before the first line at or after their time.
const pending = [];
function flush(t) {
  for (;;) {
    pending.sort((a, b) => a.t - b.t);
    if (!pending.length || pending[0].t > t) return;
    pending.shift().write();
  }
}
function later(seconds, write) { const t = at(seconds); pending.push({ t, write: () => write(t) }); }
function add(seconds, k, fields) {
  const t = at(seconds);
  flush(t);
  return pushRow(t, k, fields);
}
function incoming(seconds, ev, data, agent) {
  return add(seconds, 'in', { ev, ...(agent ? { agent } : {}), data });
}
function outgoing(seconds, of, data, error) {
  const input = rows[of - 1];
  return add(seconds, error ? 'err' : 'out', {
    of, ev: input.ev, dur: at(seconds) - input.t, ...(error ? { error } : { data }),
  });
}
const msg = (seconds, agent, i, role, content) => add(seconds, 'msg', { agent, i, role, content });
let callNo = 0;
const ids = () => { callNo++; return { cid: `5f0c2b9e-7d41-4c3a-9e1b-${String(callNo).padStart(12, '0')}`, id: `req_011CVsample${String(callNo).padStart(8, '0')}` }; };
// One HTTP call: its http.fetch `in` (the body whole), its `out` or `err`, and the short `http` line after it.
function fetchCall(seconds, o) {
  later(seconds, t => {
    const { cid, id } = ids();
    const sent = o.body;
    const logged = o.redact ? o.redact(sent) : sent;
    const headers = { 'content-type': 'application/json', 'x-api-key': '[redacted]', 'x-client-request-id': cid, 'x-stainless-retry-count': String(o.retry ?? 0), ...(o.cls ? { 'x-claude-code-request-class': o.cls } : {}) };
    const inSeq = pushRow(t, 'in', { ev: 'http.fetch', data: { url: o.url, init: { method: o.method, headers, ...(logged !== undefined ? { body: logged } : {}) } } });
    o.calls?.push(inSeq);
    later(seconds + o.after, t2 => {
      if (o.error) pushRow(t2, 'err', { of: inSeq, ev: 'http.fetch', dur: t2 - t, error: o.error });
      else pushRow(t2, 'out', { of: inSeq, ev: 'http.fetch', dur: t2 - t, data: { value: { status: o.status, ok: o.ok, headers: { 'content-type': o.stream ? 'text/event-stream' : 'application/json', 'request-id': id }, isStreaming: Boolean(o.stream) } } });
      if (o.ok && o.onOk) o.onOk(id);
      const digest = sent === undefined ? {} : { chars: sent.length, bytes: Buffer.byteLength(sent, 'utf8'), sha256: createHash('sha256').update(sent, 'utf8').digest('hex') };
      pushRow(t2, 'http', {
        of: inSeq, url: o.url, method: o.method, cid, retry: o.retry ?? 0, ...(o.cls ? { cls: o.cls } : {}), ...(o.model ? { model: o.model } : {}), ...digest, dur: t2 - t,
        ...(logged !== sent ? { redacted: true } : {}),
        ...(o.agent ? { agent: o.agent, turn, step: o.index } : {}),
        ...(o.error ? { error: o.error } : { status: o.status, ok: o.ok, id, stream: Boolean(o.stream) }),
      });
    });
  });
}
const DESCRIBE = { tool: 'Read', description: 'Reads a file from the local filesystem.', input_schema: { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] } };
let describeIn, describeOut;
function describe(seconds) {
  const inSeq = add(seconds, 'in', { ev: 'tool.describe', ...(describeIn === undefined ? { data: DESCRIBE } : { same: describeIn }) });
  describeIn ??= inSeq;
  const outSeq = add(seconds, 'out', { of: inSeq, ev: 'tool.describe', dur: 0, ...(describeOut === undefined ? { data: { name: 'Read', description: DESCRIBE.description } } : { same: describeOut }) });
  describeOut ??= outSeq;
}
const RETRIED = `${main}|3`;
const requests = new Map();
const step = (seconds, agent, index, msgs) => {
  if (agent === main) describe(seconds);
  const model = agent === main ? 'claude-opus-5-5' : 'claude-sonnet-5-5';
  const seq = add(seconds, 'step', { agent, turn, step: index, model, effort: agent === main ? 'high' : 'medium', msgs });
  const key = `${agent}|${index}`, request = { at: at(seconds), calls: [], first: undefined, blocks: 0, req: undefined };
  requests.set(key, request);
  const body = JSON.stringify({ model, max_tokens: 32000, stream: true, messages: Array.from({ length: msgs }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `message ${i + 1}` })) });
  const base = { url: 'https://api.anthropic.com/v1/messages?beta=true', method: 'POST', cls: agent === main ? 'main_loop' : 'subagent', model, agent, index, body, calls: request.calls, stream: true, onOk: id => { request.req = id; } };
  if (key === RETRIED) {
    fetchCall(seconds, { ...base, retry: 0, status: 529, ok: false, stream: false, after: 0.4 });
    fetchCall(seconds + 0.9, { ...base, retry: 1, status: 200, ok: true, after: 0.35 });
  } else fetchCall(seconds, { ...base, retry: 0, status: 200, ok: true, after: 0.3 });
  return seq;
};
const block = (seconds, t0, agent, index, i, kind, value) => {
  const request = requests.get(`${agent}|${index}`);
  if (request) { request.first ??= at(t0) - request.at; request.blocks++; }
  return add(seconds, 'block', { t0: at(t0), agent, turn, step: index, i, kind, ...copy(kind === 'tool' ? { tool: value } : { text: value }) });
};
const stop = (seconds, agent, index, reason, input, output) => {
  const request = requests.get(`${agent}|${index}`);
  flush(at(seconds));
  return add(seconds, 'stop', {
    agent, turn, step: index, reason,
    usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: 800, cache_creation_input_tokens: 0 },
    first: request?.first ?? at(seconds) - (request?.at ?? at(seconds)), chunks: (request?.blocks ?? 0) * 12 + 3,
    ...(request?.calls.length ? { http: request.calls } : {}), ...(request?.req ? { req: request.req } : {}),
  });
};
// Toasts, notices and notifications: an `in` with what was shown, and its `out`.
function shown(seconds, ev, data) { const of = add(seconds, 'in', { ev, data }); add(seconds, 'out', { of, ev, dur: 0 }); return of; }
let statusIn;
function status(seconds, text) {
  const of = add(seconds, 'in', { ev: 'ui.status', ...(statusIn === undefined ? { data: { text } } : { same: statusIn }) });
  statusIn ??= of;
  add(seconds, 'out', { of, ev: 'ui.status', dur: 0 });
}
const tool = (id, name, input) => ({ id, name, input });
// A tool call's input as the recorder logs it: flat, with the tool's name and the call's id.
const callData = (agentId, call) => ({ agentId, tool: call.name, tool_use_id: call.id, ...call.input });
function toolMessages(seconds, agent, i, call, result, isError = false) {
  msg(seconds, agent, i, 'assistant', [{ type: 'tool_use', ...call }]);
  msg(seconds, agent, i + 1, 'user', [{ type: 'tool_result', tool_use_id: call.id, content: result, ...(isError ? { is_error: true } : {}) }]);
}
const tokens = (input, output, cacheR = 800) => ({ in: input, out: output, cacheR, cacheW: 0 });
const plan = (first, second, third) => ({ items: [
  { id: 'inspect', content: 'Inspect checkout rounding and current tests', status: first },
  { id: 'fix', content: 'Round once in cents and add a regression test', status: second },
  { id: 'verify', content: 'Run checkout tests and review the patch', status: third },
] });
const state = {
  turn: { isRunning: false, startedAt: 0, spawned: 0, finished: 0, steps: 0 },
  plan: { items: [] }, tasks: [], usage: { contextPct: 12, rateLimits: [{ kind: 'five_hour', percentUsed: 8 }] },
  agents: { [main]: {
    type: 'main', description: 'Fix checkout total rounding', model: 'claude-opus-5-5',
    status: 'idle', phase: 'idle', phaseAt: start, tokens: tokens(0, 0, 0), toolCalls: 0,
    startedAt: start, lastActivityAt: start,
  } }, ops: [], say: 'Ready · 0s · step 0 · opus · 0 tok',
};
let last;
let keyAt = -Infinity;
function agent(id, seconds, changes) {
  Object.assign(state.agents[id], { lastActivityAt: at(seconds), ...changes });
  if (changes.phase) state.agents[id].phaseAt = at(seconds);
}
function op(id, agentId, name, kind, label, seconds, ended, status = 'ok') {
  const value = { id, agentId, tool: name, kind, label, startedAt: at(seconds), status: ended === undefined ? 'running' : status };
  if (ended !== undefined) value.endedAt = at(ended);
  const index = state.ops.findIndex(item => item.id === id);
  if (index < 0) state.ops.push(value); else state.ops[index] = value;
}
function frame(seconds, update = () => {}) {
  update();
  const now = copy(state);
  const isKey = at(seconds) - keyAt >= 60_000;
  const delta = {};
  if (isKey) {
    keyAt = at(seconds);
    delta.key = true;
    delta.set = Object.fromEntries(['turn', 'plan', 'tasks', 'usage', 'sample'].map(key => [key, now[key]]));
    delta.agents = now.agents;
    delta.ops = now.ops;
    delta.say = now.say;
  } else {
    const changed = (a, b) => JSON.stringify(a) !== JSON.stringify(b);
    const set = Object.fromEntries(['turn', 'plan', 'tasks', 'usage', 'sample'].filter(key => changed(now[key], last[key])).map(key => [key, now[key]]));
    const agents = Object.fromEntries(Object.entries(now.agents).filter(([id, value]) => changed(value, last.agents[id])));
    for (const id of Object.keys(last.agents)) if (!now.agents[id]) agents[id] = null;
    const ops = now.ops.filter(value => changed(value, last.ops.find(item => item.id === value.id)));
    if (Object.keys(set).length) delta.set = set;
    if (Object.keys(agents).length) delta.agents = agents;
    if (ops.length) delta.ops = ops;
    if (now.say !== last.say) delta.say = now.say;
  }
  if (!Object.keys(delta).length) throw new Error(`Empty frame at ${seconds}s`);
  add(seconds, 'frame', delta);
  last = now;
}

add(0, 'head', { v: 3, plugin: 'definitive-monitor', ver: '0.8.0', session: 'sample-checkout-rounding', cwd: 'D:/projects/storefront', title: 'Fix checkout total rounding', engine: '2.1.330', model: 'claude-sonnet-5-5', os: 'windows', options: { self: true, name: 'cmom_[name].log' } });
frame(0);
add(0.2, 'git', { branch: 'main', commit: '4f1c2a9e0b7d', dirty: 0 });
// The person changed the model before the first prompt: the head line has the one the run started with.
shown(0.3, 'classic.PostModelSwitch', { hook_event_name: 'PostModelSwitch', from_model: 'claude-sonnet-5-5', to_model: 'claude-opus-5-5', requested_model: 'claude-opus-5-5', source: 'sdk' });
const prompt = 'Checkout sometimes shows $19.98 instead of $19.99 for three discounted items. Fix the total rounding, add a regression test, and run the checkout tests.';
status(0.5, 'Fixing checkout rounding');
outgoing(0.92, incoming(0.9, 'prompt.submit', { text: prompt, wait: false, origin: { kind: 'composer' } }), {});
const submit = incoming(1, 'classic.UserPromptSubmit', { prompt, session_title: 'Fix checkout total rounding' });
outgoing(1.02, submit, { accepted: true });
outgoing(1.04, incoming(1.03, 'turn.start', { text: prompt, turnId: turn }), {});
msg(1.05, main, 0, 'user', prompt);
step(2, main, 0, 1);
frame(2, () => {
  state.turn = { isRunning: true, startedAt: at(1), spawned: 0, finished: 0, steps: 1 };
  state.plan = plan('in_progress', 'pending', 'pending');
  agent(main, 2, { status: 'running', phase: 'thinking', step: 0 });
  state.say = 'Working · 1s · step 1 · opus · 0 tok';
});
block(5, 2.1, main, 0, 0, 'thinking', 'The symptom suggests rounding each discounted line before summing. I will inspect the calculation and have a worker review the test cases.');
block(7, 5, main, 0, 1, 'text', 'I’ll inspect how checkout totals are rounded, add coverage for the failing case, and run the focused tests.');
const read = tool('call-read-total', 'Read', { file_path: 'D:/projects/storefront/src/checkout/total.ts' });
block(8, 7, main, 0, 2, 'tool', read);
stop(8.2, main, 0, 'tool_use', 1260, 155);
const readEvent = incoming(8.3, 'tool.call', callData(main, read), main);
outgoing(8.8, readEvent, { content: 'export const total = items => items.reduce((sum, item) => sum + Math.floor(item.price * (1 - item.discount) * 100) / 100, 0);' });
frame(9, () => {
  agent(main, 9, { phase: 'thinking', tokens: tokens(1260, 155), toolCalls: 1 });
  op(read.id, main, 'Read', 'read', 'src/checkout/total.ts', 8.3, 8.8);
  state.say = 'Working · 8s · step 1 · opus · 2.2k tok';
});
toolMessages(10, main, 1, read, 'The total floors each discounted line to two decimal places before summing.');
step(11, main, 1, 3);
const spawn = tool('call-test-review', 'Agent', { description: 'Review rounding regression cases', prompt: 'Inspect tests/checkout.test.ts. Recommend regression cases for rounding the final total once in cents. Do not edit files.', model: 'claude-sonnet-5-5', run_in_background: true });
block(24, 11.1, main, 1, 0, 'tool', spawn);
stop(24.1, main, 1, 'tool_use', 1820, 190);
const spawnEvent = incoming(24.2, 'tool.call', callData(main, spawn), main);
outgoing(25, spawnEvent, { agentId: worker, task_id: 'bg-test-review', status: 'running' });
msg(25.1, worker, 0, 'user', spawn.input.prompt);
step(25.2, worker, 0, 1);
frame(26, () => {
  state.turn.spawned = 1;
  state.turn.steps = 2;
  state.agents[worker] = { parentId: main, type: 'general-purpose', description: 'Review rounding regression cases', model: 'claude-sonnet-5-5', status: 'running', phase: 'thinking', phaseAt: at(25.2), step: 0, tokens: tokens(0, 0, 0), toolCalls: 0, startedAt: at(25), lastActivityAt: at(25.2) };
  agent(main, 26, { phase: 'thinking', step: 1, tokens: tokens(3080, 345), toolCalls: 2 });
  op(spawn.id, main, 'Agent', 'agent', 'Review rounding regression cases', 24.2, 25);
  state.say = 'Working · 25s · step 2 · opus · 4.2k tok';
});
// A call that counts the tokens of a prompt: the Messages path, but no reply and no request it belongs to.
fetchCall(28, { url: 'https://api.anthropic.com/v1/messages/count_tokens?beta=true', method: 'POST', model: 'claude-opus-5-5', status: 200, ok: true, after: 0.12, body: JSON.stringify({ model: 'claude-opus-5-5', messages: [{ role: 'user', content: 'message 1' }] }) });
fetchCall(30, { url: 'https://api.anthropic.com/api/oauth/usage', method: 'GET', cls: 'usage', status: 200, ok: true, after: 0.15 });
toolMessages(31, main, 3, spawn, 'Background agent rounding-tests started; task bg-test-review.');
step(32, main, 2, 5);
block(35, 25.3, worker, 0, 0, 'thinking', 'I will check existing discount coverage, then work out a case that distinguishes line rounding from final-total rounding.');
block(36, 32.1, main, 2, 0, 'thinking', 'Keep the sum at full precision and round once at the boundary. Three $9.99 items discounted by 33.3% total $19.98999 before rounding, so the result should be $19.99.');
const workerRead = tool('call-read-tests', 'Read', { file_path: 'D:/projects/storefront/tests/checkout.test.ts' });
block(40, 35.1, worker, 0, 1, 'tool', workerRead);
stop(40.1, worker, 0, 'tool_use', 840, 110);
const workerReadEvent = incoming(41, 'tool.call', callData(worker, workerRead), worker);
outgoing(41.2, workerReadEvent, { content: 'Existing tests cover a single discounted item and integer totals; no fractional-cent aggregate case.' });
frame(42, () => {
  agent(worker, 42, { phase: 'thinking', tokens: tokens(840, 110, 0), toolCalls: 1 });
  agent(main, 42, { step: 2 });
  state.turn.steps = 3;
  op(workerRead.id, worker, 'Read', 'read', 'tests/checkout.test.ts', 41, 41.2);
  state.say = 'Working · 41s · step 3 · opus · 5.1k tok';
});
const edit = tool('call-edit-total', 'Edit', { file_path: 'D:/projects/storefront/src/checkout/total.ts', old_string: 'items.reduce((sum, item) => sum + Math.floor(item.price * (1 - item.discount) * 100) / 100, 0)', new_string: 'Math.round(items.reduce((sum, item) => sum + item.price * (1 - item.discount), 0) * 100) / 100' });
block(48, 36.1, main, 2, 1, 'tool', edit);
const editTest = tool('call-edit-test', 'Edit', { file_path: 'D:/projects/storefront/tests/checkout.test.ts', old_string: "describe('checkout total', () => {", new_string: "describe('checkout total', () => {\n  it('rounds the discounted aggregate once', () => {\n    const items = Array.from({ length: 3 }, () => ({ price: 9.99, discount: 0.333 }));\n    expect(total(items)).toBe(19.99);\n  });" });
block(48.05, 48, main, 2, 2, 'tool', editTest);
stop(48.1, main, 2, 'tool_use', 2490, 256);
const editEvent = incoming(49, 'tool.call', callData(main, edit), main);
outgoing(49.3, editEvent, { success: true, replacements: 1 });
const editTestEvent = incoming(49.4, 'tool.call', callData(main, editTest), main);
outgoing(49.8, editTestEvent, { success: true, replacements: 1 });
add(49.9, 'git', { branch: 'main', commit: '4f1c2a9e0b7d', dirty: 2 });
frame(50, () => {
  state.plan = plan('completed', 'in_progress', 'pending');
  agent(main, 50, { phase: 'thinking', tokens: tokens(5570, 601), toolCalls: 4 });
  op(edit.id, main, 'Edit', 'edit', 'src/checkout/total.ts', 49, 49.3);
  op(editTest.id, main, 'Edit', 'edit', 'tests/checkout.test.ts', 49.4, 49.8);
  state.usage.contextPct = 19;
  state.say = 'Working · 49s · step 3 · opus · 7.9k tok';
});
toolMessages(54, worker, 1, workerRead, 'Existing tests only exercise single-line discount rounding.');
step(55, worker, 1, 3);
msg(59, main, 5, 'assistant', [{ type: 'tool_use', ...edit }, { type: 'tool_use', ...editTest }]);
msg(59, main, 6, 'user', [{ type: 'tool_result', tool_use_id: edit.id, content: 'Updated src/checkout/total.ts.' }, { type: 'tool_result', tool_use_id: editTest.id, content: 'Added the aggregate-rounding regression to tests/checkout.test.ts.' }]);
step(60, main, 3, 7);
frame(60, () => {
  agent(main, 60, { step: 3 });
  agent(worker, 60, { phase: 'writing', step: 1 });
  state.turn.steps = 4;
  state.say = 'Working · 59s · step 4 · opus · 7.9k tok';
});
const badTest = tool('call-pnpm-test', 'Bash', { command: 'pnpm test:checkout', description: 'Run focused checkout regression tests', timeout: 120000 });
block(65, 61.4, main, 3, 0, 'tool', badTest);
stop(65.1, main, 3, 'tool_use', 2850, 93);
const badEvent = incoming(66, 'tool.call', callData(main, badTest), main);
outgoing(67, badEvent, undefined, 'Error: spawn pnpm ENOENT; pnpm is not installed');
shown(67.05, 'ui.notice', { tool_use_id: badTest.id, text: 'pnpm is not installed here; the project uses npm' });
// The engine's own hook events: a tool call that was refused, and (below) notifications.
shown(67.3, 'classic.PermissionDenied', { hook_event_name: 'PermissionDenied', permission_mode: 'auto', tool_name: 'Bash', tool_input: { command: 'npm install -g pnpm', description: 'Install pnpm' }, tool_use_id: 'call-install-pnpm', reason: 'Installing a global package was not asked for' });
frame(68, () => {
  agent(main, 68, { phase: 'thinking', tokens: tokens(8420, 694), toolCalls: 5 });
  op(badTest.id, main, 'Bash', 'bash', 'pnpm test:checkout', 66, 67, 'error');
  state.say = 'Working · 1m 7s · step 4 · opus · 10.8k tok';
});
block(74, 55.1, worker, 1, 0, 'text', 'The missing regression is three $9.99 items discounted by 33.3%: each line is $6.66333, and the final $19.98999 total should round to $19.99. Also retain the existing zero-total and single-item cases. The repository uses npm and package-lock.json.');
stop(74.2, worker, 1, 'end_turn', 1290, 179);
msg(75, worker, 3, 'assistant', 'Add the three-line fractional-cent aggregate case and run npm test -- --run tests/checkout.test.ts.');
const workerDone = incoming(76, 'agent.complete', { agentId: worker, taskId: 'bg-test-review', status: 'completed' }, worker);
outgoing(76.1, workerDone, { acknowledged: true });
frame(77, () => {
  agent(worker, 77, { status: 'idle', phase: 'idle', tokens: tokens(2130, 289) });
  state.turn.finished = 1;
  state.say = 'Working · 1m 16s · step 4 · opus · 13.1k tok';
});
fetchCall(78, { url: 'https://telemetry.example.invalid/v1/events', method: 'POST', status: undefined, ok: undefined, error: 'TypeError: fetch failed', after: 1.2, body: JSON.stringify({ events: [{ name: 'tool_error', tool: 'Bash' }], session_token: 'sample-not-a-secret' }), redact: b => b.replace(/"session_token":"[^"]*"/, '"session_token":"[redacted]"') });
status(83, 'Fixing checkout rounding');
toolMessages(84, main, 7, badTest, 'pnpm is unavailable. The project has package-lock.json; use npm.', true);
msg(84.1, main, 9, 'user', [{ type: 'text', text: 'Background task bg-test-review completed: test final-total rounding across three fractional-cent lines; use npm.' }]);
step(85, main, 4, 10);
const test = tool('call-npm-test', 'Bash', { command: 'npm test -- --run tests/checkout.test.ts', description: 'Run checkout tests in background', run_in_background: true, timeout: 120000 });
block(95, 85.1, main, 4, 0, 'tool', test);
stop(95.1, main, 4, 'tool_use', 3260, 122);
shown(95.5, 'classic.Notification', { hook_event_name: 'Notification', message: 'Claude needs your permission to use Bash', title: 'Claude', notification_type: 'permission_prompt' });
const testEvent = incoming(96, 'tool.call', callData(main, test), main);
outgoing(96.2, testEvent, { task_id: 'bg-checkout-tests', status: 'running', output_file: 'D:/projects/storefront/.tmp/checkout-tests.output' });
frame(97, () => {
  delete state.agents[worker];
  state.turn.steps = 5;
  agent(main, 97, { phase: 'waiting', step: 4, tokens: tokens(11680, 816), toolCalls: 6 });
  state.tasks = [{ id: 'bg-checkout-tests', type: 'shell', status: 'running', description: 'Checkout regression tests', command: test.input.command, startedAt: at(96) }];
  op(test.id, main, 'Bash', 'bash', 'Checkout tests', 96);
  state.ops.find(item => item.id === test.id).bgId = 'bg-checkout-tests';
  state.plan = plan('completed', 'completed', 'in_progress');
  state.usage = { contextPct: 26, rateLimits: [{ kind: 'five_hour', percentUsed: 10 }, { kind: 'seven_day', percentUsed: 18 }] };
  state.sample = { t: at(97), cpuPct: 7.5, memMb: 412, hostPct: 23, tokens: 13300, tools: 6 };
  state.say = 'Working · 1m 36s · step 5 · opus · 13.3k tok';
});
frame(120, () => { state.sample = { t: at(120), cpuPct: 31, memMb: 446, hostPct: 41, tokens: 13300, tools: 6 }; state.say = 'Working · 1m 59s · step 5 · opus · 13.3k tok'; });
toolMessages(123, main, 10, test, 'Task bg-checkout-tests is running in the background.');
step(124, main, 5, 12);
block(129, 124.1, main, 5, 0, 'text', 'The total now rounds at the end. I’m waiting for the checkout regression suite before reviewing the patch.');
const output = tool('call-test-output', 'TaskOutput', { task_id: 'bg-checkout-tests', block: true, timeout: 120000 });
block(130, 129.1, main, 5, 1, 'tool', output);
stop(130.1, main, 5, 'tool_use', 3620, 106);
const outputEvent = incoming(131, 'tool.call', callData(main, output), main);
frame(132, () => {
  agent(main, 132, { phase: 'tool', currentTool: 'TaskOutput', step: 5, tokens: tokens(15300, 922), toolCalls: 7 });
  state.turn.steps = 6;
  op(output.id, main, 'TaskOutput', 'other', 'Wait for checkout tests', 131);
  state.say = 'Working · 2m 11s · step 6 · opus · 17.0k tok';
});
outgoing(147, outputEvent, { task_id: 'bg-checkout-tests', status: 'completed', exit_code: 0, output: '✓ tests/checkout.test.ts (8 tests)\nTest Files  1 passed (1)\nTests       8 passed (8)\nDuration    50.84s' });
frame(148, () => {
  state.tasks[0].status = 'completed';
  state.tasks[0].endedAt = at(147);
  agent(main, 148, { phase: 'thinking', currentTool: '' });
  op(test.id, main, 'Bash', 'bash', 'Checkout tests', 96, 147);
  state.ops.find(item => item.id === test.id).bgId = 'bg-checkout-tests';
  op(output.id, main, 'TaskOutput', 'other', 'Wait for checkout tests', 131, 147);
  state.say = 'Working · 2m 27s · step 6 · opus · 17.0k tok';
});
shown(148.5, 'ui.toast', { text: 'Checkout tests passed (8 of 8)', timeoutMs: 4000 });
toolMessages(150, main, 12, output, 'All 8 checkout tests passed (1 test file); exit code 0.');
step(151, main, 6, 14);
block(155, 151.1, main, 6, 0, 'thinking', 'The focused suite passed. Check the final diff for unrelated edits and confirm the regression is included.');
const diff = tool('call-diff', 'Bash', { command: 'git diff --check && git diff --stat', description: 'Review checkout patch', timeout: 10000 });
block(160, 155.1, main, 6, 1, 'tool', diff);
stop(160.1, main, 6, 'tool_use', 3870, 98);
const diffEvent = incoming(161, 'tool.call', callData(main, diff), main);
outgoing(162, diffEvent, { exit_code: 0, stdout: ' src/checkout/total.ts  | 2 +-\n tests/checkout.test.ts | 9 +++++++++\n 2 files changed, 10 insertions(+), 1 deletion(-)' });
frame(163, () => {
  agent(main, 163, { phase: 'writing', step: 6, tokens: tokens(19170, 1020), toolCalls: 8 });
  op(diff.id, main, 'Bash', 'bash', 'Review checkout patch', 161, 162);
  state.turn.steps = 7;
  state.plan = plan('completed', 'completed', 'completed');
  state.usage.contextPct = 31;
  state.say = 'Working · 2m 42s · step 7 · opus · 21.0k tok';
});
toolMessages(169, main, 14, diff, 'git diff --check passed. Changes are limited to src/checkout/total.ts and tests/checkout.test.ts.');
step(170, main, 7, 16);
const answer = 'Fixed checkout total rounding by rounding the aggregate once, and added a regression for three fractional-cent discounted lines. All 8 checkout tests pass; git diff --check is clean.';
block(177, 170.1, main, 7, 0, 'text', answer);
stop(177.1, main, 7, 'end_turn', 4020, 81);
msg(178, main, 16, 'assistant', answer);
outgoing(178.25, incoming(178.2, 'turn.complete', { answer, durationMs: 177170, reason: 'answer', turnId: turn }), {});
shown(178.4, 'ui.notify', { text: 'Fixed checkout total rounding', title: 'Claude' });
// The same alert as the engine's Notification hook logs it: the viewer shows the two as one marker.
shown(178.45, 'classic.Notification', { hook_event_name: 'Notification', message: 'Fixed checkout total rounding', title: 'Claude', notification_type: 'plugin_notification' });
frame(180, () => {
  state.turn = { ...state.turn, isRunning: false, endedAt: at(178), steps: 8 };
  agent(main, 178, { status: 'idle', phase: 'idle', step: 7, tokens: tokens(23190, 1101) });
  state.say = 'Done · 2m 57s · step 8 · opus · 25.1k tok';
});

flush(Infinity);
// The same session as a log written without the monitor itself: no frames, numbered again from 1.
function withoutMonitor(list) {
  const kept = list.filter(record => record.k !== 'frame');
  const seqOf = new Map(kept.map((record, i) => [record.seq, i + 1]));
  return kept.map(record => {
    const x = copy(record);
    x.seq = seqOf.get(record.seq);
    if (x.of !== undefined) x.of = seqOf.get(x.of);
    if (typeof x.same === 'number') x.same = seqOf.get(x.same);
    if (Array.isArray(x.http)) x.http = x.http.map(q => seqOf.get(q));
    if (x.k === 'head') x.options = { ...x.options, self: false };
    return x;
  });
}
// The same session again as one that runs a plan (plugin 0.9.0): its frames carry the Railmap's plan in
// `set.rail`, a keyframe always, another frame when the plan's status changed. The plan is read at 9 s, the
// executor's status file follows: two groups run side by side, a phase fails and is run again, one is skipped.
const railGraph = {
  plan: 'Checkout total rounding',
  groups: [
    { id: 'A', title: 'Reproduce and pin', model: 'opus', effort: 'high', needs: [], phases: [{ id: '1', title: 'Failing test for half-cent totals' }, { id: '2', title: 'Find where the total is rounded' }] },
    { id: 'B', title: 'Fix rounding', model: 'sonnet', effort: 'medium', needs: ['A'], phases: [{ id: '3', title: 'Round once, in cents, at the end' }] },
    { id: 'C', title: 'Rounding tests', model: 'haiku', effort: 'low', needs: ['A'], phases: [{ id: '4', title: 'Table tests for tax and discounts' }, { id: '5', title: 'Property test: lines add up to the total' }] },
    { id: 'D', title: 'Docs', model: 'haiku', effort: 'low', needs: ['A'], phases: [{ id: '6', title: 'Note the rounding rule in the checkout README' }] },
    { id: 'E', title: 'Ship', model: 'opus', effort: 'medium', needs: ['A', 'B', 'C', 'D'], phases: [{ id: '7', title: 'Full suite and type check' }, { id: '8', title: 'Changelog and version' }] },
  ],
};
// [from this second on, phase id, its row in the status file: state, started and ended in seconds, commit]
const railSteps = [
  [26, '1', { group: 'A', state: 'running', started: 12 }],
  [42, '1', { group: 'A', state: 'done', started: 12, ended: 38, commit: '4c1e9a7' }],
  [42, '2', { group: 'A', state: 'running', started: 38 }],
  [60, '2', { group: 'A', state: 'done', started: 38, ended: 57, commit: 'b82f0d3' }],
  [60, '3', { group: 'B', state: 'running', started: 57 }],
  [60, '4', { group: 'C', state: 'running', started: 57 }],
  [77, '3', { group: 'B', state: 'done', started: 57, ended: 74, commit: '9d3a6e1' }],
  [97, '4', { group: 'C', state: 'done', started: 57, ended: 90, commit: '0f7c2b5' }],
  [97, '5', { group: 'C', state: 'running', started: 90 }],
  [97, '6', { group: 'D', state: 'skipped' }],
  [120, '5', { group: 'C', state: 'failed', started: 90, ended: 116 }],
  [132, '5', { group: 'C', state: 'running', started: 124 }],
  [148, '5', { group: 'C', state: 'done', started: 124, ended: 145, commit: 'e61d4aa' }],
  [148, '7', { group: 'E', state: 'running', started: 145 }],
  [180, '7', { group: 'E', state: 'done', started: 145, ended: 171, commit: '27ab5c9' }],
  [180, '8', { group: 'E', state: 'running', started: 171 }],
];
function railAt(seconds) {
  if (seconds < 9) return undefined;
  const iso = s => new Date(at(s)).toISOString();
  const steps = railSteps.filter(([from]) => from <= seconds);
  const rail = { path: 'D:/projects/storefront/plans/checkout-rounding.md', graph: railGraph };
  if (!steps.length) return rail;
  const phases = {};
  for (const [, id, row] of steps) phases[id] = { ...row, ...(row.started !== undefined ? { started: iso(row.started) } : {}), ...(row.ended !== undefined ? { ended: iso(row.ended) } : {}) };
  return { ...rail, status: { plan: 'checkout-rounding.md', updated: iso(steps.at(-1)[0] - 1), phases } };
}
function withRail(list) {
  let before;
  return list.map(record => {
    if (record.k === 'head') return { ...copy(record), ver: '0.9.0' };
    if (record.k !== 'frame') return record;
    const rail = railAt((record.t - start) / 1000), text = JSON.stringify(rail);
    const x = copy(record);
    if (rail !== undefined && (x.key || text !== before)) x.set = { ...x.set, rail };
    before = text;
    return x;
  });
}
// The journal that goes with a log (one line per finished turn), as the recorder writes it: made here by
// the viewer's own reader of logs, so the two cannot drift apart.
const viewer = vm.createContext({ URL });
vm.runInContext((await readFile(new URL('../../plugin/replay/replay.html', import.meta.url), 'utf8')).match(/<script id="core">([\s\S]*?)<\/script>/)[1], viewer);
function journalOf(name, list) {
  const indexer = viewer.journalIndexer(name);
  for (const record of list) indexer.feed(JSON.stringify(record));
  return indexer.entries.map(({ journal, ...e }) => JSON.stringify({ v: 1, ...e })).join('\n') + '\n';
}
await mkdir(new URL('../samples/', import.meta.url), { recursive: true });
for (const [name, list] of [['session_sample.log', rows], ['session_sample_nomonitor.log', withoutMonitor(rows)], ['session_sample_railmap.log', withRail(rows)]]) {
  const destination = new URL(`../samples/${name}`, import.meta.url);
  await writeFile(destination, list.map(record => JSON.stringify(record)).join('\n') + '\n', 'utf8');
  await writeFile(new URL(`../samples/${name.replace(/\.log$/, '.journal.jsonl')}`, import.meta.url), journalOf(name, list), 'utf8');
  console.log(`Wrote ${list.length} records over ${(list.at(-1).t - start) / 1000}s to ${fileURLToPath(destination)}, and its journal`);
}
