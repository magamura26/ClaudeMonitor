import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const html = await readFile(new URL('../replay.html', import.meta.url), 'utf8');
const script = html.match(/<script id="core">([\s\S]*?)<\/script>/)?.[1];
assert.ok(script, 'DOM-free core script exists');
const context = vm.createContext({});
vm.runInContext(script, context);
const { parseLine, buildIndex, stateAt } = context;
const plain = value => JSON.parse(JSON.stringify(value));

assert.equal(parseLine(''), null);
assert.equal(parseLine('{bad'), null);
assert.equal(parseLine('null'), null);
assert.equal(parseLine('{"k":"wat","seq":1,"t":1}'), null);
assert.equal(parseLine('{"k":"frame","seq":1,"t":1,"agents":[]}'), null);
assert.equal(parseLine('{"k":"frame","seq":1,"t":1,"set":{"plan":null}}'), null);
assert.equal(parseLine('{"k":"head","seq":1,"t":1e100,"v":2}'),null);
assert.equal(parseLine('{"k":"in","seq":1,"t":1,"ev":{"toString":null}}'),null);
assert.equal(parseLine('{"k":"frame","seq":1,"t":1,"agents":{"main":{"model":{"toString":null}}}}'),null);
for (const fields of [{agents:{main:{spans:{}}}},{agents:{main:{spans:[null]}}},{set:{tasks:[null]}},{set:{plan:{items:[null]}}},{set:{usage:{rateLimits:[null]}}}]) {
  assert.equal(parseLine(JSON.stringify({k:'frame',seq:1,t:1,...fields})),null,'malformed nested frame is skipped');
}
assert.equal(parseLine('\uFEFF{"k":"head","seq":1,"t":1,"v":2}').v, 2);

const records = [
  {k:'head', seq:1, t:100, v:2},
  {k:'frame', seq:2, t:100, key:true, set:{turn:{isRunning:true,startedAt:100},plan:{items:[{content:'a',status:'pending'}]},tasks:[],usage:{rateLimits:[]}}, agents:{main:{status:'running',model:'opus',tokens:{in:1}}},ops:[{id:'a',status:'running',label:'first'}],say:'Thinking'},
  {k:'in',seq:3,t:110,ev:'tool.call',agent:'worker',data:{}},
  {k:'out',seq:4,t:120,of:3,ev:'tool.call',data:{agentId:'returned-child'}},
  {k:'frame', seq:5, t:120, set:{plan:{items:[{content:'b',status:'completed'}]}},agents:{worker:{status:'running'}},ops:[{id:'a',status:'ok',label:'done'},{id:'b',status:'running'}]},
  {k:'frame', seq:6, t:130,agents:{worker:null},say:''},
  {k:'frame', seq:7, t:140,key:true,set:{turn:{isRunning:false,startedAt:140},plan:{items:[]},tasks:[],usage:{rateLimits:[]}},agents:{main:{status:'idle'}},ops:[],say:'Idle'},
  {k:'head',seq:1,t:150,v:2},
  {k:'out',seq:2,t:151,of:3,ev:'tool.call'},
  {k:'in',seq:3,t:152,ev:'tool.call',data:{agentId:'new-worker'}},
  {k:'err',seq:4,t:153,of:3,ev:'tool.call',error:'failure'}
];
const index = buildIndex(records);
assert.equal(stateAt(index,99).ops.length,0);
assert.equal(stateAt(index,100).say,'Thinking');
assert.equal(stateAt(index,120).ops.length,2);
assert.equal(stateAt(index,120).ops[0].label,'done');
assert.equal(stateAt(index,120).plan.items[0].content,'b');
assert.ok(stateAt(index,120).agents.worker);
assert.equal(stateAt(index,130).agents.worker,undefined);
assert.equal(stateAt(index,130).say,'');
assert.equal(stateAt(index,140).ops.length,0, 'keyframe replaces old operations');
assert.equal(stateAt(index,140).agents.main.model,undefined,'agent entries replace, not deep merge');
assert.equal(index.events[1].agent,'worker','response inherits input agent');
assert.equal(index.events[2].agent,'main','response links cannot leak across reloads');
assert.equal(index.events[4].agent,'new-worker');
const turns=buildIndex([
  {k:'step',seq:1,t:1,agent:'main',turn:'first'},
  {k:'stop',seq:2,t:2,agent:'main',turn:'first'},
  {k:'msg',seq:3,t:3,agent:'main',role:'assistant',content:'Done'},
  {k:'msg',seq:4,t:10,agent:'main',role:'user',content:'Next task'},
  {k:'step',seq:5,t:10,agent:'main',turn:'second'}
]);
assert.equal(turns.conversation[2].turn,'first','final reply stays in its completed turn');
assert.equal(turns.conversation[3].turn,'second','new prompt precedes the next step');
const reloaded=buildIndex([{k:'head',seq:1,t:1},{k:'msg',seq:2,t:2,agent:'main',role:'assistant'}, {k:'head',seq:1,t:3},{k:'step',seq:2,t:3,agent:'main',turn:'new-run'}]);
assert.equal(reloaded.conversation[0].turn,undefined,'turn grouping cannot leak across recorder reloads');
const arbitrary=buildIndex([{k:'in',seq:1,t:1,ev:'tool.call',data:{agentId:{toString:null}}}]);
assert.equal(arbitrary.events[0].agent,'main','untyped event data is not interpreted as an agent id');
const changed = stateAt(index,120);
changed.agents.main.tokens.in=99;
changed.ops[0].status='changed';
assert.equal(stateAt(index,100).agents.main.tokens.in,1,'seek results cannot mutate recordings');
assert.equal(stateAt(index,120).ops[0].status,'ok');
assert.equal(stateAt(buildIndex([]),0).ops.length,0);
const hostile = parseLine('{"k":"frame","seq":1,"t":1,"key":true,"agents":{"__proto__":{"polluted":true}},"ops":[]}');
const safe = stateAt(buildIndex([hostile]),1);
assert.equal({}.polluted,undefined);
assert.equal(Object.getPrototypeOf(safe.agents),null);

// A second plugin instance writing the same file must not take over the monitor with its keyframe.
const twoWriters=buildIndex([
  {k:'head',seq:1,t:1000,v:2},
  {k:'frame',seq:2,t:1000,key:true,set:{turn:{isRunning:true,startedAt:1000},plan:{items:[]},tasks:[],usage:{rateLimits:[]}},agents:{main:{status:'running'}},ops:[],say:'main'},
  ...Array.from({length:10},(_,i)=>({k:'frame',seq:3+i,t:2000+i*1000,say:`main ${i}`})),
  {k:'in',seq:1,t:5500,ev:'session.start'},
  {k:'head',seq:2,t:5500,v:2},
  {k:'frame',seq:3,t:5600,key:true,set:{turn:{isRunning:false,startedAt:0},plan:{items:[]},tasks:[],usage:{rateLimits:[]}},agents:{},ops:[],say:'other'},
]);
assert.equal(twoWriters.writers.length,2);
assert.equal(stateAt(twoWriters,5700).say,'main 3','busier writer keeps the monitor');
assert.ok(stateAt(twoWriters,5700).agents.main,'second writer keyframe does not reset agents');
assert.equal(stateAt(twoWriters,11000).say,'main 9');
assert.equal(stateAt(buildIndex([{k:'head',seq:1,t:1,v:2},{k:'frame',seq:2,t:1,key:true,say:'only'}]),5).say,'only');
// A reload: the old run stops at seq 3, the new run counts past it; its lines stay with the new writer.
const reload=buildIndex([
  {k:'head',seq:1,t:1000,v:2},{k:'frame',seq:2,t:1000,key:true,agents:{old:{status:'idle'}},say:'old'},{k:'frame',seq:3,t:2000,say:'old 2'},
  {k:'head',seq:1,t:3000,v:2},{k:'frame',seq:2,t:3000,key:true,agents:{fresh:{status:'running'}},say:'new'},
  {k:'frame',seq:3,t:4000,say:'new 3'},{k:'frame',seq:4,t:5000,say:'new 4'},{k:'frame',seq:5,t:6000,say:'new 5'}
]);
assert.equal(reload.writers.length,2);
assert.equal(reload.writers[1].frames.length,4,'frames past the old run seq stay with the new writer');
assert.ok(stateAt(reload,6000).agents.fresh && !stateAt(reload,6000).agents.old,'state after the reload is the new run only');

const path = process.argv[2] || new URL('../samples/session_sample.log',import.meta.url);
const raw = (await readFile(path,'utf8')).split(/\r?\n/).filter(Boolean).map(JSON.parse);
const sample = buildIndex(raw);
// Independent sequential fold from the beginning; no use of the core's frame helpers or key index.
function reference(t) {
  let state={turn:{isRunning:false,startedAt:0,spawned:0,finished:0},plan:{items:[]},tasks:[],usage:{rateLimits:[]},agents:{},ops:[],say:''};
  for(const r of raw) {
    if(r.t>t || r.k!=='frame') continue;
    if(r.key) state={turn:{isRunning:false,startedAt:0,spawned:0,finished:0},plan:{items:[]},tasks:[],usage:{rateLimits:[]},agents:{},ops:[],say:''};
    Object.assign(state,plain(r.set||{}));
    for(const [id,a] of Object.entries(r.agents||{})) {if(a===null) delete state.agents[id]; else state.agents[id]=plain(a);}
    for(const op of r.ops||[]) {const at=state.ops.findIndex(o=>o.id===op.id); if(at<0) state.ops.push(plain(op)); else state.ops[at]=plain(op);}
    if(Object.hasOwn(r,'say')) state.say=r.say;
  }
  return state;
}
for(const t of [sample.start-1,...raw.filter(r=>r.k==='frame').flatMap(r=>[r.t-1,r.t,r.t+1]),sample.end+1]) {
  assert.deepEqual(plain(stateAt(sample,t)),reference(t),`sample state at ${t}`);
}
assert.ok(raw.some(r=>r.k==='frame' && Object.values(r.agents||{}).includes(null)),'sample removes an agent');
assert.ok(raw.filter(r=>r.k==='frame'&&r.key).length>=2,'sample has multiple keyframes');
console.log(`Core checks passed: parsing, response attribution, reloads, isolated seeks, keyframe resets, and ${sample.frames.length} sample frame boundaries.`);
