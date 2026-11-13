import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const start = Date.parse('2026-11-13T09:00:00.000Z');
const main = 'main';
const worker = 'rounding-tests';
const turn = 'turn-checkout-1';
const rows = [];
const at = seconds => start + Math.round(seconds * 1000);
const copy = value => structuredClone(value);
function add(seconds, k, fields) {
  const t = at(seconds);
  if (rows.length && t < rows.at(-1).t) throw new Error(`Time moved backwards at ${seconds}s`);
  const record = { k, seq: rows.length + 1, t, ...copy(fields) };
  rows.push(record);
  return record.seq;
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
const step = (seconds, agent, index, msgs) => add(seconds, 'step', {
  agent, turn, step: index, model: agent === main ? 'claude-opus-5-5' : 'claude-sonnet-5-5',
  effort: agent === main ? 'high' : 'medium', msgs,
});
const block = (seconds, t0, agent, index, i, kind, value) => add(seconds, 'block', {
  t0: at(t0), agent, turn, step: index, i, kind, ...copy(kind === 'tool' ? { tool: value } : { text: value }),
});
const stop = (seconds, agent, index, reason, input, output) => add(seconds, 'stop', {
  agent, turn, step: index, reason,
  usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: 800, cache_creation_input_tokens: 0 },
});
const tool = (id, name, input) => ({ id, name, input });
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
    delta.set = Object.fromEntries(['turn', 'plan', 'tasks', 'usage'].map(key => [key, now[key]]));
    delta.agents = now.agents;
    delta.ops = now.ops;
    delta.say = now.say;
  } else {
    const changed = (a, b) => JSON.stringify(a) !== JSON.stringify(b);
    const set = Object.fromEntries(['turn', 'plan', 'tasks', 'usage'].filter(key => changed(now[key], last[key])).map(key => [key, now[key]]));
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

add(0, 'head', { v: 2, session: 'sample-checkout-rounding', title: 'Fix checkout total rounding', cwd: 'D:/projects/storefront', plugin: 'claude-monitor' });
frame(0);
const prompt = 'Checkout sometimes shows $19.98 instead of $19.99 for three discounted items. Fix the total rounding, add a regression test, and run the checkout tests.';
const submit = incoming(1, 'classic.UserPromptSubmit', { prompt, session_title: 'Fix checkout total rounding' });
outgoing(1.02, submit, { accepted: true });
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
const readEvent = incoming(8.3, 'tool.call', { agentId: main, ...read }, main);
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
const spawnEvent = incoming(24.2, 'tool.call', { agentId: main, ...spawn }, main);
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
toolMessages(31, main, 3, spawn, 'Background agent rounding-tests started; task bg-test-review.');
step(32, main, 2, 5);
block(35, 25.3, worker, 0, 0, 'thinking', 'I will check existing discount coverage, then work out a case that distinguishes line rounding from final-total rounding.');
block(36, 32.1, main, 2, 0, 'thinking', 'Keep the sum at full precision and round once at the boundary. Three $9.99 items discounted by 33.3% total $19.98999 before rounding, so the result should be $19.99.');
const workerRead = tool('call-read-tests', 'Read', { file_path: 'D:/projects/storefront/tests/checkout.test.ts' });
block(40, 35.1, worker, 0, 1, 'tool', workerRead);
stop(40.1, worker, 0, 'tool_use', 840, 110);
const workerReadEvent = incoming(41, 'tool.call', { agentId: worker, ...workerRead }, worker);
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
const editEvent = incoming(49, 'tool.call', { agentId: main, ...edit }, main);
outgoing(49.3, editEvent, { success: true, replacements: 1 });
const editTestEvent = incoming(49.4, 'tool.call', { agentId: main, ...editTest }, main);
outgoing(49.8, editTestEvent, { success: true, replacements: 1 });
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
block(65, 60.1, main, 3, 0, 'tool', badTest);
stop(65.1, main, 3, 'tool_use', 2850, 93);
const badEvent = incoming(66, 'tool.call', { agentId: main, ...badTest }, main);
outgoing(67, badEvent, undefined, 'Error: spawn pnpm ENOENT; pnpm is not installed');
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
toolMessages(84, main, 7, badTest, 'pnpm is unavailable. The project has package-lock.json; use npm.', true);
msg(84.1, main, 9, 'user', [{ type: 'text', text: 'Background task bg-test-review completed: test final-total rounding across three fractional-cent lines; use npm.' }]);
step(85, main, 4, 10);
const test = tool('call-npm-test', 'Bash', { command: 'npm test -- --run tests/checkout.test.ts', description: 'Run checkout tests in background', run_in_background: true, timeout: 120000 });
block(95, 85.1, main, 4, 0, 'tool', test);
stop(95.1, main, 4, 'tool_use', 3260, 122);
const testEvent = incoming(96, 'tool.call', { agentId: main, ...test }, main);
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
  state.say = 'Working · 1m 36s · step 5 · opus · 13.3k tok';
});
frame(120, () => { state.say = 'Working · 1m 59s · step 5 · opus · 13.3k tok'; });
toolMessages(123, main, 10, test, 'Task bg-checkout-tests is running in the background.');
step(124, main, 5, 12);
block(129, 124.1, main, 5, 0, 'text', 'The total now rounds at the end. I’m waiting for the checkout regression suite before reviewing the patch.');
const output = tool('call-test-output', 'TaskOutput', { task_id: 'bg-checkout-tests', block: true, timeout: 120000 });
block(130, 129.1, main, 5, 1, 'tool', output);
stop(130.1, main, 5, 'tool_use', 3620, 106);
const outputEvent = incoming(131, 'tool.call', { agentId: main, ...output }, main);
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
toolMessages(150, main, 12, output, 'All 8 checkout tests passed (1 test file); exit code 0.');
step(151, main, 6, 14);
block(155, 151.1, main, 6, 0, 'thinking', 'The focused suite passed. Check the final diff for unrelated edits and confirm the regression is included.');
const diff = tool('call-diff', 'Bash', { command: 'git diff --check && git diff --stat', description: 'Review checkout patch', timeout: 10000 });
block(160, 155.1, main, 6, 1, 'tool', diff);
stop(160.1, main, 6, 'tool_use', 3870, 98);
const diffEvent = incoming(161, 'tool.call', { agentId: main, ...diff }, main);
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
frame(180, () => {
  state.turn = { ...state.turn, isRunning: false, endedAt: at(178), steps: 8 };
  agent(main, 178, { status: 'idle', phase: 'idle', step: 7, tokens: tokens(23190, 1101) });
  state.say = 'Done · 2m 57s · step 8 · opus · 25.1k tok';
});

const destination = new URL('../samples/session_sample.log', import.meta.url);
await mkdir(new URL('../samples/', import.meta.url), { recursive: true });
await writeFile(destination, rows.map(record => JSON.stringify(record)).join('\n') + '\n', 'utf8');
console.log(`Wrote ${rows.length} records over ${(rows.at(-1).t - start) / 1000}s to ${fileURLToPath(destination)}`);
