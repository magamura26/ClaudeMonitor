import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const html = await readFile(new URL('../../plugin/replay/replay.html', import.meta.url), 'utf8');
const script = html.match(/<script id="core">([\s\S]*?)<\/script>/)?.[1];
assert.ok(script, 'DOM-free core script exists');
const context = vm.createContext({ URL });
vm.runInContext(script, context);
const { parseLine, buildIndex, stateAt, buildGraph } = context;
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
// Timeline: a lane per agent, tool calls paired with their results, phases from the model stream.
const tl = sample.timeline;
assert.equal(tl.lanes[0].id,'main','main lane first');
assert.equal(tl.lanes.length,new Set(raw.filter(r=>r.k==='in'&&r.ev==='tool.call').map(r=>r.agent??r.data?.agentId??'main')).size,'one lane per agent with tool calls');
const calls = raw.filter(r=>r.k==='in'&&r.ev==='tool.call').length;
assert.equal(tl.lanes.reduce((n,l)=>n+l.tools.length,0),calls,'every tool call is a bar');
for (const l of tl.lanes) for (const b of l.tools) { assert.ok(b.t1>=b.t0); assert.ok(b.kind && b.label); }
const failed = raw.filter(r=>r.k==='err'&&raw.find(i=>i.k==='in'&&i.seq===r.of)?.ev==='tool.call').length;
assert.equal(tl.lanes.flatMap(l=>l.tools).filter(b=>b.status==='error').length,failed,'failed calls are marked');
assert.ok(tl.lanes.every(l=>l.phases.length>0),'phases from the model stream when frames carry no spans');
assert.equal(tl.turns.length,new Set(raw.filter(r=>r.k==='step'&&r.agent==='main').map(r=>r.turn)).size);
const spans = buildIndex([
  {k:'head',seq:1,t:0,v:2},
  {k:'frame',seq:2,t:10,key:true,agents:{main:{status:'running',model:'claude-opus-5-5',spans:[{phase:'thinking',t0:5,t1:8},{phase:'tool',t0:8}]}},ops:[{id:'u1',agentId:'main',tool:'Read',kind:'read',label:'a.ts',startedAt:8,status:'running'}]},
  {k:'in',seq:3,t:8,ev:'tool.call',data:{tool:'Read',tool_use_id:'u1',file_path:'/x/a.ts'}},
  {k:'out',seq:4,t:12,of:3,ev:'tool.call',dur:4,data:{isError:true}},
  {k:'frame',seq:5,t:13,agents:{main:{status:'idle',model:'claude-opus-5-5',spans:[{phase:'tool',t0:8,t1:12},{phase:'writing',t0:12,t1:13}]}}}
]).timeline;
assert.deepEqual(plain(spans.lanes[0].phases.map(p=>[p.phase,p.t0,p.t1])),[['thinking',5,8],['tool',8,12],['writing',12,13]],'spans collected across frames, open ones closed later');
assert.deepEqual(plain([spans.lanes[0].tools[0].kind,spans.lanes[0].tools[0].label,spans.lanes[0].tools[0].status,spans.lanes[0].tools[0].t1]),['read','a.ts','error',12]);
// Graph: agents, the files, programs and services they used, and who started whom.
const graph = sample.graph;
assert.deepEqual(plain(graph.agents.map(a=>[a.id,a.parentId??null,a.depth])),[['main',null,0],['rounding-tests','main',1]]);
assert.equal(graph.spawns.length,1);
const total = graph.resources.get('file:d:/projects/storefront/src/checkout/total.ts');
assert.ok(total,'file keyed by its full path, case-folded on Windows');
assert.deepEqual(plain([total.label,total.group,total.reads.length,total.edits.length]),['total.ts','src/checkout',1,1],'path relative to the session folder');
assert.ok(graph.resources.get('shell:git') && graph.resources.get('shell:pnpm'),'shell calls grouped by program');
assert.equal(graph.groups.findIndex(g=>!g.isFiles),graph.groups.filter(g=>g.isFiles).length,'file folders come before the other groups');
const callsWithResource = sample.timeline.lanes.flatMap(l=>l.tools).filter(b=>b.res).length;
assert.equal(graph.edges.reduce((n,e)=>n+e.calls.length,0),callsWithResource,'every call with a resource is on one edge');
assert.equal(graph.edges.find(e=>e.key===total.key&&e.agent==='main').kind,'edit','an edge that edited is an edit edge');
const shell = (cmd) => buildIndex([{k:'in',seq:1,t:1,ev:'tool.call',data:{tool:'Bash',command:cmd}}]).graph.resources.keys().next().value;
assert.equal(shell('cd /x && FOO=1 npm test'),'shell:npm');
assert.equal(shell(String.raw`"C:\Program Files\nodejs\node.exe" a.js`),'shell:node');
assert.equal(shell('D="c:/tmp/x"; python run.py'),'shell:python','a segment that only sets a variable is skipped');
const many = buildIndex(Array.from({length:6},(_,i)=>({k:'in',seq:i+1,t:i+1,ev:'tool.call',data:{tool:'Read',file_path:`/r/d${i%2}/f${i}.ts`}})));
assert.equal(buildGraph(many.timeline,3).byDir,true,'past the file limit, files fold into folders');
assert.equal(buildGraph(many.timeline,3).resources.size,2);
// Waterfall: turns of requests, the calls each asked for, subagent turns under their Agent call.
const wf = sample.waterfall;
const mainSteps = raw.filter(r=>r.k==='step'&&r.agent==='main');
assert.equal(wf.top.length,new Set(mainSteps.map(r=>r.turn)).size,'one top-level turn per main turn');
assert.equal(wf.top[0].steps.length,mainSteps.filter(r=>r.turn===wf.top[0].turn).length);
assert.equal(wf.turns.reduce((n,t)=>n+t.steps.reduce((m,x)=>m+x.tools.length,0),0),sample.timeline.lanes.reduce((n,l)=>n+l.tools.length,0),'every tool call is under a request');
const first = wf.top[0].steps[0];
assert.deepEqual(plain(first.segments.map(g=>g.kind)),['waiting','thinking','writing','input'],'request split into waiting, thinking, writing, tool input');
assert.ok(first.tools.every(b=>first.toolIds.includes(b.id)),'calls matched to the request whose tool block named them');
assert.equal(first.stop.reason,'tool_use');
const spawnCall = wf.top[0].steps.flatMap(x=>x.tools).find(b=>b.kind==='agent');
assert.equal(spawnCall.subTurns?.length,1,'the subagent turn sits under the Agent call that started it');
assert.equal(spawnCall.subTurns[0].agent,'rounding-tests');
assert.ok(wf.top[0].prompt.startsWith('Checkout sometimes shows'),'turn labelled with its prompt');
assert.ok(wf.top[0].t1>=Math.max(...wf.top[0].steps.map(x=>x.t1)),'turn ends after its last request');
const reminder = buildIndex([
  {k:'msg',seq:1,t:1,agent:'main',i:0,role:'user',content:[{type:'text',text:'<system-reminder>ignore me</system-reminder>'},{type:'text',text:'Fix the bug'}]},
  {k:'step',seq:2,t:1,agent:'main',turn:'t1',step:0,model:'claude-opus-5-5',msgs:1},
  {k:'stop',seq:3,t:5,agent:'main',turn:'t1',step:0,reason:'end_turn'}
]).waterfall;
assert.equal(reminder.top[0].prompt,'Fix the bug','system reminders are not the prompt');
assert.deepEqual(plain(reminder.top[0].steps[0].segments.map(g=>[g.kind,g.t0,g.t1])),[['waiting',1,5]],'a request with no blocks is all waiting');
// Tokens: one point per reply with usage; context = new input + cache reads + cache writes.
const tk = sample.tokens;
const stops = raw.filter(r=>r.k==='stop'&&r.usage);
assert.equal(tk.requests.length,stops.length,'one point per reply with usage');
const sum = key => stops.reduce((n,r)=>n+(r.usage[key]||0),0);
assert.deepEqual(plain(tk.total),{input:sum('input_tokens'),output:sum('output_tokens'),cacheRead:sum('cache_read_input_tokens'),cacheWrite:sum('cache_creation_input_tokens')});
assert.ok(tk.requests.every(r=>r.context===r.input+r.cacheRead+r.cacheWrite));
assert.ok(tk.requests.every((r,i)=>i===0||r.t>=tk.requests[i-1].t),'in time order');
assert.equal(tk.cumulative.at(-1).output,tk.total.output,'running total ends at the total');
assert.deepEqual(plain([...tk.byAgent.keys()].sort()),['main','rounding-tests']);
assert.equal(tk.peak.context,Math.max(...tk.requests.map(r=>r.context)));
const pcts = raw.filter(r=>r.k==='frame'&&r.set?.usage).map(r=>r.set.usage.contextPct);
assert.equal(tk.contextPct.at(-1).pct,pcts.at(-1),'the monitor context percentage follows the frames');
assert.ok(tk.limits.has('five_hour'));
const odd = buildIndex([
  {k:'step',seq:1,t:1,agent:'main',turn:'t',step:0,model:'claude-opus-5-5',msgs:2},
  {k:'stop',seq:2,t:3,agent:'main',turn:'t',step:0,reason:'end_turn',usage:{input_tokens:'5',output_tokens:-1,cache_read_input_tokens:10}},
  {k:'compact',seq:3,t:4,agent:'main',before:40,after:3}
]).tokens;
assert.deepEqual(plain([odd.requests[0].input,odd.requests[0].output,odd.requests[0].context]),[0,0,10],'non-numbers and negatives count as zero');
assert.equal(odd.compactions.length,1);
// Loops: identical calls in a row, repeating cycles, and repeats spread over a few minutes.
assert.equal(sample.loops.length,0,'the sample has no loops');
let seqNo = 0;
const call = (t, tool, input, agent = 'main', fail = false) => {
  const inSeq = ++seqNo;
  return [{k:'in',seq:inSeq,t,ev:'tool.call',...(agent==='main'?{}:{agent}),data:{tool,tool_use_id:'u'+inSeq,...input}},
    fail ? {k:'err',seq:++seqNo,t:t+100,of:inSeq,ev:'tool.call',dur:100,error:'failed'} : {k:'out',seq:++seqNo,t:t+100,of:inSeq,ev:'tool.call',dur:100,data:{}}];
};
const recs = [
  ...call(1000,'Bash',{command:'npm test',description:'first'},'main',true),
  ...call(2000,'Bash',{command:'npm test',description:'again'},'main',true),
  ...call(3000,'Bash',{command:'npm test',timeout:5000},'main',true),
  ...call(4000,'Read',{file_path:'/a.ts'}),
  ...[0,1,2].flatMap(i => [...call(10000+i*2000,'Edit',{file_path:'/b.ts',old_string:'x',new_string:'y'}), ...call(11000+i*2000,'Bash',{command:'make'})]),
  ...[0,1,2,3].flatMap(i => [...call(30000+i*60000,'Read',{file_path:'/c.ts'}), ...call(30500+i*60000,'Grep',{pattern:'p'+i})]),
  ...[0,1,2,3].map(i => call(400000+i*1000,'mcp__ccd_turn__update_plan',{advance:true})).flat(),
  ...call(500000,'Glob',{pattern:'*.ts'},'worker'),
  ...call(501000,'Glob',{pattern:'*.ts'},'worker')
];
const found = buildIndex(recs).loops;
const kinds = found.map(l=>[l.kind,l.agent,l.reps,l.period]);
assert.deepEqual(plain(kinds),[['stuck','main',3,1],['cycle','main',3,2],['repeat','main',4,1]],'one loop of each kind, worst first; plan updates and two calls are not loops');
assert.equal(found[0].errors,3,'failed calls in a loop are counted');
assert.ok(found[0].label.startsWith('Bash npm test'),'description and timeout do not change the call');
assert.equal(found[1].label,'Edit → Bash');
assert.ok(found[0].calls.every(b=>b.loop===found[0]),'calls point at their loop');
// Where time went: each moment goes to one thing, the most specific when they overlap.
const { timeBreakdown, toolTimeStats, slowestCalls } = context;
for (const lane of sample.timeline.lanes) {
  const b = timeBreakdown(sample, lane.id, sample.start, sample.end);
  const sum = [...b.parts.values()].reduce((n,v)=>n+v,0);
  assert.ok(Math.abs(sum-b.total)<1e-6,'parts add up to the range for '+lane.id);
}
const sub = timeBreakdown(sample,'rounding-tests',sample.start,sample.end);
const subLane = sample.timeline.lanes.find(l=>l.id==='rounding-tests');
assert.equal(sub.total,subLane.last-subLane.first,'a subagent counts only while it existed');
const tb = buildIndex([
  {k:'step',seq:1,t:1000,agent:'main',turn:'t',step:0,model:'claude-opus-5-5',msgs:1},
  {k:'block',seq:2,t:3000,t0:2000,agent:'main',turn:'t',step:0,i:0,kind:'thinking',text:'x'},
  {k:'block',seq:3,t:4000,t0:3000,agent:'main',turn:'t',step:0,i:1,kind:'tool',tool:{id:'u1',name:'Bash',input:{}}},
  {k:'stop',seq:4,t:4000,agent:'main',turn:'t',step:0,reason:'tool_use'},
  {k:'in',seq:5,t:4000,ev:'tool.call',data:{tool:'Bash',tool_use_id:'u1',command:'make'}},
  {k:'out',seq:6,t:9000,of:5,ev:'tool.call',dur:5000,data:{}},
  {k:'in',seq:7,t:5000,ev:'tool.call',data:{tool:'Read',tool_use_id:'u2',file_path:'/a'}},
  {k:'err',seq:8,t:6000,of:7,ev:'tool.call',dur:1000,error:'nope'},
  {k:'step',seq:9,t:9500,agent:'main',turn:'t',step:1,model:'claude-opus-5-5',msgs:3},
  {k:'stop',seq:10,t:10000,agent:'main',turn:'t',step:1,reason:'end_turn'}
]);
const parts = Object.fromEntries(timeBreakdown(tb,'main',0,12000).parts);
assert.deepEqual(plain(parts),{idle:1000+2000,waiting:1000+500,thinking:1000,input:1000,'tool:bash':5000,turn:500},'overlapping Read goes to the Bash call started first; gaps in a turn and outside it are told apart');
const st = toolTimeStats(tb,0,12000);
assert.deepEqual(plain(st.map(g=>[g.name,g.calls,g.total,g.max,g.failed])),[['Bash',1,5000,5000,0],['Read',1,1000,1000,1]]);
assert.equal(slowestCalls(tb,0,12000,1)[0].name,'Bash');
assert.equal(toolTimeStats(tb,4500,12000).length,1,'only calls that started in the range');
// Overview time axis: idle gaps shrink, active stretches keep their proportions, always monotonic.
const { timeAxis } = context;
const busy = [{t0:0,t1:10000},{t0:12000,t1:20000},{t0:3620000,t1:3630000}];
const lin = timeAxis(busy,0,3630000,100,false);
assert.equal(lin.x(0),0); assert.equal(lin.x(3630000),100); assert.equal(lin.gaps.length,0);
const ax = timeAxis(busy,0,3630000,100,true);
assert.equal(ax.x(0),0); assert.equal(Math.round(ax.x(3630000)),100);
assert.equal(ax.gaps.length,1,'only the hour-long gap shrinks; the 2 s gap is kept');
assert.ok(ax.gaps[0].w<20,'the shrunk gap is narrow');
assert.ok(Math.abs((ax.x(10000)-ax.x(0))-(ax.x(3630000)-ax.x(3620000)))<1e-6,'equal busy stretches stay equal');
let prev=-1; for(let t=0;t<=3630000;t+=9000){const v=ax.x(t);assert.ok(v>=prev,'monotonic at '+t);prev=v;}
assert.equal(timeAxis([],0,1000,50,true).x(500),25,'no activity: linear');
// Log version 3: http, git, head and stop fields; `same`; markers; logs with no frames.
const { headAt, gitAt, modelAt, httpCsv, csvCell } = context;
assert.equal(parseLine('{"k":"in","seq":2,"t":1,"ev":"tool.describe","same":"x"}'),null,'same must be a seq or true');
assert.equal(parseLine('{"k":"in","seq":2,"t":1,"ev":"tool.describe","same":0}'),null);
assert.equal(parseLine('{"k":"out","seq":2,"t":1,"of":1,"ev":"prompt.compose","same":true}').same,true,'older logs: same true');
assert.equal(parseLine('{"k":"http","seq":2,"t":1,"of":1,"status":"200"}'),null,'an http line with a wrong type is skipped');
assert.equal(parseLine('{"k":"http","seq":2,"t":1,"of":1,"url":"https://x/","status":null,"error":"boom"}').status,undefined,'null fields of an http line count as absent');
assert.equal(parseLine('{"k":"git","seq":2,"t":1,"dirty":"3"}'),null);
assert.equal(parseLine('{"k":"stop","seq":2,"t":1,"http":["1"]}'),null);
assert.equal(parseLine('{"k":"head","seq":1,"t":1,"v":3,"ver":"0.8.0","options":{"self":false}}').options.self,false);
assert.equal(parseLine('{"k":"frame","seq":2,"t":1,"key":true,"set":{"sample":"x"}}').set.sample,undefined,'a malformed sample is dropped, the frame kept');
const messages = 'https://api.anthropic.com/v1/messages?beta=true';
const v3 = buildIndex([
  {k:'head',seq:1,t:1000,v:3,ver:'0.8.0',engine:'2.1.330',model:'claude-opus-5-5',os:'windows',options:{self:false,name:''}},
  {k:'git',seq:2,t:1001,branch:'main',commit:'abcdef123456',dirty:0},
  {k:'in',seq:3,t:1010,ev:'tool.describe',data:{tool:'Read'}},
  {k:'out',seq:4,t:1011,of:3,ev:'tool.describe',dur:1,data:{description:'reads'}},
  {k:'in',seq:5,t:1020,ev:'tool.describe',same:3},
  {k:'out',seq:6,t:1021,of:5,ev:'tool.describe',dur:1,same:4},
  {k:'in',seq:7,t:1030,ev:'tool.describe',same:4},
  {k:'in',seq:8,t:1031,ev:'agent.offer',same:99},
  {k:'step',seq:9,t:2000,agent:'main',turn:'t1',step:0,model:'claude-opus-5-5',msgs:1},
  {k:'in',seq:10,t:2000,ev:'http.fetch',data:{url:messages,init:{method:'POST',body:'{}'}}},
  {k:'out',seq:11,t:2300,of:10,ev:'http.fetch',dur:300,data:{value:{status:529,ok:false}}},
  {k:'http',seq:12,t:2300,of:10,url:messages,method:'POST',status:529,ok:false,retry:0,model:'claude-opus-5-5',bytes:2,chars:2,sha256:'aa',dur:300,agent:'main',turn:'t1',step:0},
  {k:'in',seq:13,t:2800,ev:'http.fetch',data:{url:messages,init:{method:'POST',body:'{}'}}},
  {k:'out',seq:14,t:3100,of:13,ev:'http.fetch',dur:300,data:{value:{status:200,ok:true}}},
  {k:'http',seq:15,t:3100,of:13,url:messages,method:'POST',status:200,ok:true,id:'req_1',cid:'cid-1',retry:1,cls:'main_loop',model:'claude-opus-5-5',bytes:2,chars:2,sha256:'aa',dur:300,stream:true,agent:'main',turn:'t1',step:0},
  {k:'block',seq:16,t:4000,t0:3500,agent:'main',turn:'t1',step:0,i:0,kind:'text',text:'hi'},
  {k:'stop',seq:17,t:4100,agent:'main',turn:'t1',step:0,reason:'end_turn',usage:{input_tokens:1,output_tokens:1},first:1500,chunks:9,http:[10,13],req:'req_1'},
  {k:'in',seq:18,t:4200,ev:'http.fetch',data:{url:'https://example.invalid/t',init:{method:'GET'}}},
  {k:'err',seq:19,t:4500,of:18,ev:'http.fetch',dur:300,error:'TypeError: fetch failed'},
  {k:'http',seq:20,t:4500,of:18,url:'https://example.invalid/t',method:'GET',retry:0,dur:300,error:'TypeError: fetch failed'},
  {k:'in',seq:21,t:4600,ev:'ui.toast',data:{text:'Saved, "ok"'}},
  {k:'out',seq:22,t:4600,of:21,ev:'ui.toast',dur:0},
  {k:'in',seq:23,t:4700,ev:'ui.notice',data:{tool_use_id:'u1'}},
  {k:'git',seq:24,t:4800,branch:'main',commit:'abcdef123456',dirty:2}
]);
const line = seq => v3.events.find(e=>e.r.seq===seq).r;
assert.deepEqual(plain(line(5).data),{tool:'Read'},'same: the data of the earlier in line');
assert.equal(line(5).repeatOf,3);
assert.deepEqual(plain(line(6).data),{description:'reads'},'same on the out side');
assert.equal(line(7).repeatMissing,true,'same must point at a line of the same side');
assert.equal(line(7).data,undefined);
assert.equal(line(8).repeatMissing,true,'a same that is not in the file is marked, not guessed');
assert.ok(!JSON.stringify(line(5)).includes('repeatOf'),'the mark is not part of the line as shown');
assert.ok(JSON.stringify(line(5)).includes('"tool":"Read"'),'repeated data is searched like any other');
assert.equal(v3.http.length,3);
assert.deepEqual(plain(v3.http.map(h=>[h.t0,h.t1,h.failed,h.retry,h.isModel,h.host,h.path])),[[2000,2300,true,0,true,'api.anthropic.com','/v1/messages?beta=true'],[2800,3100,false,1,true,'api.anthropic.com','/v1/messages?beta=true'],[4200,4500,true,0,false,'example.invalid','/t']]);
assert.equal(v3.events.find(e=>e.order===v3.http[1].inOrder).r.seq,13,'an http line leads to its http.fetch in line');
const s0 = v3.waterfall.top[0].steps[0];
assert.deepEqual(plain(s0.http.map(h=>h.r.seq)),[12,15],'a request lists its HTTP attempts, retries included');
assert.deepEqual(plain([s0.stop.first,s0.stop.chunks,s0.stop.req]),[1500,9,'req_1']);
assert.deepEqual(plain(v3.http[1].owner),{agent:'main',turn:1,step:0});
assert.equal(v3.http[2].owner,null,'a call that is not a model request belongs to no request');
const noList = buildIndex([
  {k:'step',seq:1,t:10,agent:'main',turn:'t',step:0,model:'claude-opus-5-5',msgs:1},
  {k:'http',seq:2,t:20,of:99,url:'https://api.anthropic.com/v1/messages',method:'POST',status:200,ok:true,dur:5,agent:'main',turn:'t',step:0},
  {k:'stop',seq:3,t:30,agent:'main',turn:'t',step:0,reason:'end_turn'}
]);
assert.equal(noList.waterfall.top[0].steps[0].http.length,1,'without a list on the stop line, http lines are matched by agent, turn and step');
assert.equal(noList.http[0].inOrder,undefined,'an http line whose http.fetch is not in the file still shows');
assert.equal(noList.http[0].t0,15,'its start is its end less its duration');
// The retry count comes from a request header; when the engine hands it over as [redacted] the line says 0.
const hidden = buildIndex([
  {k:'step',seq:1,t:10,agent:'main',turn:'t',step:0,model:'claude-opus-5-5',msgs:1},
  {k:'http',seq:2,t:20,of:90,url:'https://api.anthropic.com/v1/messages',method:'POST',status:429,ok:false,retry:0,cid:'[redacted]',dur:5,agent:'main',turn:'t',step:0},
  {k:'http',seq:3,t:40,of:91,url:'https://api.anthropic.com/v1/messages',method:'POST',status:200,ok:true,retry:0,cid:'[redacted]',dur:5,agent:'main',turn:'t',step:0},
  {k:'stop',seq:4,t:50,agent:'main',turn:'t',step:0,reason:'end_turn'}
]);
assert.deepEqual(plain(hidden.http.map(h=>[h.retry,Boolean(h.retryByOrder),h.failed])),[[0,false,true],[1,true,false]],'a request\'s second call is a retry by its place');
assert.deepEqual(plain(v3.http.map(h=>[h.retry,Boolean(h.retryByOrder)])),[[0,false],[1,false],[0,false]],'a logged retry count is kept as it is');
// Then the recorder also cannot file the retry under its request: the viewer does, by model and time.
const loose = buildIndex([
  {k:'step',seq:1,t:10,agent:'main',turn:'t',step:0,model:'claude-opus-5-5',msgs:1},
  {k:'in',seq:2,t:11,ev:'http.fetch',data:{}},
  {k:'http',seq:3,t:20,of:2,url:'https://api.anthropic.com/v1/messages',method:'POST',status:429,ok:false,retry:0,id:'req_bad',model:'claude-opus-5-5',dur:9,agent:'main',turn:'t',step:0},
  {k:'http',seq:4,t:22,of:98,url:'https://api.anthropic.com/v1/messages',method:'POST',status:200,ok:true,retry:0,id:'req_other',model:'claude-haiku-5-5',dur:1},
  {k:'in',seq:5,t:25,ev:'http.fetch',data:{}},
  {k:'http',seq:6,t:40,of:5,url:'https://api.anthropic.com/v1/messages',method:'POST',status:200,ok:true,retry:0,id:'req_ok',model:'claude-opus-5-5',dur:15},
  {k:'stop',seq:7,t:50,agent:'main',turn:'t',step:0,reason:'end_turn',first:30,http:[2],req:'req_bad'},
  {k:'http',seq:8,t:90,of:99,url:'https://api.anthropic.com/v1/messages',method:'POST',status:200,ok:true,retry:0,id:'req_late',model:'claude-opus-5-5',dur:5}
]);
assert.deepEqual(plain(loose.waterfall.top[0].steps[0].http.map(h=>[h.r.id,h.retry,Boolean(h.adopted)])),[['req_bad',0,false],['req_ok',1,true]],'the call after a refused one, same model, before the reply ended');
assert.deepEqual(plain(loose.http.filter(h=>!h.owner).map(h=>h.r.id)),['req_other','req_late'],'another model\'s call and a later call are left alone');
assert.equal(gitAt(v3,1000),null); assert.equal(gitAt(v3,1001).dirty,0); assert.equal(gitAt(v3,9999).dirty,2);
assert.equal(headAt(v3,0).ver,'0.8.0','before the first head: the first run'); assert.equal(headAt(v3,5000).engine,'2.1.330');
assert.equal(headAt(buildIndex([]),0),null);
assert.deepEqual(plain(v3.notes.map(n=>[n.kind,n.text,n.t])),[['toast','Saved, "ok"',4600]],'a notice without text is not a marker');
// Markers from the engine's own hook events: notifications, a refused tool call, a turn that ended in an
// error. And the model in use: the head line's, then each model switch and each main request.
const hooks = buildIndex([
  {k:'head',seq:1,t:100,v:3,ver:'0.8.2',model:'claude-opus-5-5'},
  {k:'in',seq:2,t:200,ev:'classic.PostModelSwitch',data:{from_model:'claude-opus-5-5',to_model:'claude-fable-5-2'}},
  {k:'step',seq:3,t:300,agent:'sub1',turn:'s',step:0,model:'claude-haiku-5-5',msgs:1},
  {k:'step',seq:4,t:400,agent:'main',turn:'t',step:0,model:'claude-fable-5-2',msgs:1},
  {k:'in',seq:5,t:500,ev:'ui.notify',data:{text:'Done: fixed',title:'Claude'}},
  {k:'in',seq:6,t:501,ev:'classic.Notification',data:{message:'Done: fixed',title:'Claude',notification_type:'plugin_notification'}},
  {k:'in',seq:7,t:600,ev:'classic.Notification',data:{message:'Claude needs your permission to use Bash',title:'Claude',notification_type:'permission_prompt'}},
  {k:'in',seq:8,t:700,ev:'classic.PermissionDenied',data:{tool_name:'Bash',tool_input:{command:'rm -rf build',description:'Clean'},reason:'Not allowed here'}},
  {k:'in',seq:9,t:800,ev:'classic.StopFailure',data:{agent_id:'sub1',error:'invalid_request',last_assistant_message:'API Error: refused'}},
  {k:'in',seq:10,t:900,ev:'classic.StopFailure',data:{error:'rate_limit'}},
  {k:'in',seq:11,t:950,ev:'classic.Notification',data:{title:'Claude'}},
  {k:'out',seq:12,t:951,of:11,ev:'classic.Notification',dur:1,data:{}},
  {k:'in',seq:13,t:960,ev:'classic.Notification',data:{message:'Done: fixed',title:'Claude'}},
  {k:'step',seq:14,t:1000,agent:'main',turn:'t',step:1,model:'claude-opus-5-5',msgs:3},
  {k:'head',seq:1,t:2000,v:3,ver:'0.8.2',model:'claude-sonnet-5-5'}
]);
assert.deepEqual(plain(hooks.notes.map(n=>[n.kind,n.t,n.text,n.title,n.agent,n.type??''])),[
  ['notify',500,'Done: fixed','Claude','main',''],
  ['notify',600,'Claude needs your permission to use Bash','Claude','main','permission_prompt'],
  ['denied',700,'Not allowed here\nrm -rf build','Bash','main',''],
  ['fail',800,'API Error: refused','invalid_request','sub1',''],
  ['fail',900,'rate_limit','','main',''],
  ['notify',960,'Done: fixed','Claude','main','']
],'an alert logged by ui.notify and by the Notification hook is one marker; the same text later is another; no message, no marker');
assert.deepEqual(plain(hooks.models.map(m=>[m.t,m.model,m.from])),[[100,'claude-opus-5-5','head'],[200,'claude-fable-5-2','switch'],[1000,'claude-opus-5-5','request'],[2000,'claude-sonnet-5-5','head']],'a subagent\'s model is not the model in use');
assert.equal(modelAt(hooks,0).model,'claude-opus-5-5','before the first: the first'); assert.equal(modelAt(hooks,999).model,'claude-fable-5-2');
assert.equal(modelAt(hooks,1500).from,'request'); assert.equal(modelAt(hooks,9999).model,'claude-sonnet-5-5'); assert.equal(modelAt(buildIndex([]),0),null);
// A call that counts tokens has the Messages path, but it is not a model request and never a request's retry.
const counted = buildIndex([
  {k:'step',seq:1,t:10,agent:'main',turn:'t',step:0,model:'claude-opus-5-5',msgs:1},
  {k:'http',seq:2,t:20,of:90,url:'https://api.anthropic.com/v1/messages?beta=true',method:'POST',status:529,ok:false,retry:0,model:'claude-opus-5-5',dur:5,agent:'main',turn:'t',step:0},
  {k:'http',seq:3,t:30,of:91,url:'https://api.anthropic.com/v1/messages/count_tokens?beta=true',method:'POST',status:200,ok:true,retry:0,model:'claude-opus-5-5',dur:4},
  {k:'stop',seq:4,t:50,agent:'main',turn:'t',step:0,reason:'end_turn'}
]);
assert.deepEqual(plain(counted.http.map(h=>[h.isModel,h.isCount,Boolean(h.owner)])),[[true,false,true],[false,true,false]],'a token count after a refused request is not its retry');
// No frames (a log written without the monitor itself): empty monitor state, everything else from the other lines.
assert.equal(v3.frames.length,0); assert.equal(v3.writers.length,0);
assert.deepEqual(plain(stateAt(v3,3000)),plain(stateAt(buildIndex([]),0)),'no frames: empty monitor state, no error');
assert.equal(v3.timeline.lanes[0].id,'main'); assert.ok(v3.timeline.lanes[0].phases.length>0,'phases from the model stream');
assert.equal(v3.tokens.requests.length,1);
// CSV of the http lines.
const csv = httpCsv(v3.http).split('\r\n');
assert.equal(csv.length,v3.http.length+2,'a header, a row per call, and a final line end');
assert.ok(csv[0].startsWith('start,end,dur_ms,method,url,status,ok,error,retry'));
assert.ok(csv[2].includes(',req_1,cid-1,2,2,aa,'),'request-id, client id, body size and hash side by side');
assert.equal(csvCell('a,"b"\n'),'"a,""b""\n"'); assert.equal(csvCell('=1+1'),"'=1+1"); assert.equal(csvCell(-5),'-5'); assert.equal(csvCell(undefined),'');
// Older logs: `same: true` is the previous out of that event, within its writer.
const older = buildIndex([
  {k:'head',seq:1,t:1,v:2},
  {k:'in',seq:2,t:2,ev:'prompt.compose',data:{}},{k:'out',seq:3,t:3,of:2,ev:'prompt.compose',dur:1,data:{text:'A'}},
  {k:'in',seq:4,t:4,ev:'prompt.compose',data:{}},{k:'out',seq:5,t:5,of:4,ev:'prompt.compose',dur:1,same:true},
  {k:'head',seq:1,t:10,v:2},
  {k:'in',seq:2,t:11,ev:'prompt.compose',data:{}},{k:'out',seq:3,t:12,of:2,ev:'prompt.compose',dur:1,same:true}
]);
assert.deepEqual(plain(older.events.find(e=>e.r.t===5).r.data),{text:'A'});
assert.equal(older.events.find(e=>e.r.t===12).r.repeatMissing,true,'not across a reload');
// seq restarts per writer: a `same` is resolved in the line's own writer. A file cut at its start (first
// seq not 1) has lost the lines before it, so a `same` below that seq is missing, whatever another writer has.
const cut = buildIndex([
  {k:'in',seq:43,t:100,ev:'prompt.section',data:{name:'a',text:'old writer'}},
  {k:'head',seq:1,t:200,v:3},
  {k:'in',seq:2,t:201,ev:'prompt.section',data:{name:'b',text:'new writer'}},
  {k:'in',seq:3,t:202,ev:'prompt.section',same:2},
  {k:'in',seq:44,t:203,ev:'prompt.section',same:2},
  {k:'in',seq:45,t:204,ev:'prompt.section',same:43}
]);
const at = t => cut.events.find(e=>e.r.t===t).r;
assert.equal(at(202).data.text,'new writer');
assert.equal(at(203).repeatMissing,true,'seq 2 of the cut writer is gone: the other writer\'s seq 2 is a different line');
assert.equal(at(204).data.text,'old writer');
// The sample logs: with the monitor, the same session written without it, and as recorder 0.7 wrote it
// (log version 2). Skipped when another log is given on the command line.
if (!process.argv[2]) {
assert.ok(sample.http.length>0 && sample.git.length===2,'the sample has http and git lines');
assert.deepEqual(plain(sample.notes.map(n=>n.kind)),['notice','denied','notify','toast','notify'],'the sample\'s markers; its last alert is logged twice and marked once');
assert.equal(sample.http.filter(h=>h.isCount).length,1,'one token count, which is not a model request');
assert.deepEqual(plain(sample.models.map(m=>[m.model,m.from])),[['claude-sonnet-5-5','head'],['claude-opus-5-5','switch']],'the model was switched before the first request');
assert.equal(sample.http.filter(h=>h.failed).length,2,'one refused request and one failed call');
assert.ok(sample.http.filter(h=>h.isModel).every(h=>h.owner&&h.inOrder!==undefined),'every model request is filed under a request and has its http.fetch');
assert.ok(sample.waterfall.turns.every(t=>t.steps.every(x=>x.http.length>=1&&x.stop.first>=0&&typeof x.stop.req==='string')));
assert.equal(sample.waterfall.top[0].steps[3].http.length,2,'the retried request has both attempts');
assert.ok(raw.filter(r=>r.same!==undefined).every(r=>r.data!==undefined&&!r.repeatMissing),'every same in the sample resolves');
assert.equal(stateAt(sample,sample.end).sample?.memMb,446,'the resource sample is part of the monitor state');
const bare = buildIndex((await readFile(new URL('../samples/session_sample_nomonitor.log',import.meta.url),'utf8')).split(/\r?\n/).filter(Boolean).map(parseLine));
assert.equal(bare.frames.length,0); assert.equal(headAt(bare,bare.start).options.self,false);
assert.equal(bare.http.length,sample.http.length); assert.equal(bare.waterfall.turns.length,sample.waterfall.turns.length);
assert.equal(bare.timeline.lanes.length,sample.timeline.lanes.length,'the same lanes without frames');
assert.equal(bare.tokens.requests.length,sample.tokens.requests.length); assert.equal(bare.loops.length,0);
assert.deepEqual(plain(bare.waterfall.top[0].steps.map(x=>x.http.length)),plain(sample.waterfall.top[0].steps.map(x=>x.http.length)),'renumbered seqs still link requests to their calls');
for (const lane of bare.timeline.lanes) { const b = timeBreakdown(bare, lane.id, bare.start, bare.end); assert.ok(Math.abs([...b.parts.values()].reduce((n,v)=>n+v,0)-b.total)<1e-6); }
const v2 = buildIndex((await readFile(new URL('../samples/session_sample_v2.log',import.meta.url),'utf8')).split(/\r?\n/).filter(Boolean).map(parseLine));
assert.equal(v2.heads[0].v,2); assert.equal(v2.http.length,0); assert.equal(v2.git.length,0); assert.equal(v2.notes.length,0);
assert.equal(v2.frames.length,sample.frames.length,'a version 2 log replays the monitor as before');
assert.equal(v2.timeline.lanes.reduce((n,l)=>n+l.tools.length,0),sample.timeline.lanes.reduce((n,l)=>n+l.tools.length,0),'the same tool calls');
assert.deepEqual(plain(v2.tokens.total),plain(sample.tokens.total),'the same tokens');
assert.ok(v2.waterfall.turns.every(t=>t.steps.every(x=>x.http.length===0&&x.stop.first===undefined&&x.stop.req===undefined)),'no HTTP attempts, first piece or request-id in a version 2 log');
assert.equal(headAt(v2,v2.start).ver,undefined); assert.equal(gitAt(v2,v2.end),null);
}
// Journals and the search across sessions (the same matching as tools/find.mjs).
const { parseJournal, searchWords, searchJournal, journalIndexer } = context;
assert.deepEqual(plain(searchWords('Login  "npm test" BUG')),['login','npm test','bug'],'a phrase in quotes is one word');
const jl = parseJournal([
  JSON.stringify({v:1,session:'s1',title:'Fix login',n:1,t0:1000,t1:2000,ms:1000,prompt:'The login page fails',answer:'Fixed the redirect in auth.ts',files:['src/auth.ts'],cmds:['npm test'],agents:[],tokens:10,log:'a.log',seq0:5,seq1:40}),
  '{broken',
  JSON.stringify({v:1,session:'s1',title:'Fix login',n:2,t0:5000,t1:6000,ms:1000,prompt:'Now add a logout button',answer:'Added it',files:[],cmds:['npm run build'],agents:['Review the button'],tokens:5,log:'a.log',seq0:41,seq1:80}),
  JSON.stringify({title:42,files:'x',prompt:null})
].join('\n'),'a.journal.jsonl');
assert.equal(jl.length,3,'a broken journal line is skipped');
assert.deepEqual(plain([jl[2].title,jl[2].files,jl[2].prompt,jl[2].t0]),['',[],'',0],'fields of the wrong type become empty');
assert.deepEqual(plain(searchJournal(jl,'login',0).map(h=>h.e.n)),[2,1],'the title counts, newest turn first');
assert.deepEqual(plain(searchJournal(jl,'login REDIRECT',0).map(h=>h.e.n)),[1],'all words must match, in any case');
assert.deepEqual(plain(searchJournal(jl,'"npm test"',0).map(h=>h.e.n)),[1]);
assert.deepEqual(plain(searchJournal(jl,'npm test',0).map(h=>h.e.n)),[1],'both words, anywhere');
assert.deepEqual(plain(searchJournal(jl,'logout',0)[0].where),[],'a word only in the prompt has no other place to show');
assert.deepEqual(plain(searchJournal(jl,'redirect',0)[0].where),[{field:'answer',text:'Fixed the redirect in auth.ts'}]);
assert.deepEqual(plain(searchJournal(jl,'button',0)[0].where.map(w=>w.field)),['agents']);
assert.equal(searchJournal(jl,'login',3000).length,1,'turns that ended before the period are left out');
assert.equal(searchJournal(jl,'',0).length,3,'no words: every turn, to browse');
assert.equal(searchJournal(jl,'nothing-has-this',0).length,0);
const ix = journalIndexer('x.log');
for (const r of [
  {k:'head',seq:1,t:1,v:3,session:'sess',title:'Old title'},
  {k:'in',seq:2,t:2,ev:'classic.UserPromptSubmit',data:{session_title:' New title '}},
  {k:'in',seq:3,t:3,ev:'prompt.submit',data:{text:'<system-reminder>x</system-reminder>Fix it'}},
  {k:'in',seq:4,t:10,ev:'turn.start',data:{turnId:'t1'}},
  {k:'in',seq:5,t:11,ev:'tool.call',data:{tool:'Read',file_path:'/a.ts'}},
  {k:'in',seq:6,t:12,ev:'tool.call',data:{tool:'Edit',file_path:'C:\\src\\a.ts'}},
  {k:'in',seq:7,t:13,ev:'tool.call',data:{tool:'Edit',file_path:'C:\\src\\a.ts'}},
  {k:'in',seq:8,t:14,ev:'tool.call',data:{tool:'Bash',command:'npm test'}},
  {k:'in',seq:9,t:15,ev:'tool.call',data:{tool:'Agent',description:'Check it'}},
  {k:'in',seq:10,t:16,ev:'tool.call',agent:'sub',data:{tool:'Bash',command:'ls'}},
  {k:'stop',seq:11,t:17,agent:'main',turn:'t1',step:0,reason:'end_turn',usage:{input_tokens:5,output_tokens:7,cache_read_input_tokens:100,model:'claude-opus-5-5'}},
  {k:'in',seq:12,t:18,ev:'turn.complete',agent:'sub',data:{answer:'sub done'}},
  {k:'in',seq:13,t:20,ev:'turn.complete',data:{answer:'Done',durationMs:9,reason:'answer',turnId:'t1'}},
  {k:'in',seq:14,t:30,ev:'tool.call',data:{tool:'Bash',command:'after the turn'}}
]) ix.feed(JSON.stringify(r));
ix.feed('{"k":"in","ev":"turn.start" broken');
assert.deepEqual(plain(ix.entries),[{journal:'',session:'sess',title:'New title',n:1,t0:10,t1:20,ms:9,prompt:'Fix it',answer:'Done',files:['C:/src/a.ts'],cmds:['npm test','ls'],agents:['Check it'],errors:0,tokens:112,model:'claude-opus-5-5',log:'x.log',seq0:4,seq1:13}],
  'one line per finished main turn: its prompt without reminders, edited files once, commands, agents, tokens');
if (!process.argv[2]) {
  const written = parseJournal(await readFile(new URL('../samples/session_sample.journal.jsonl',import.meta.url),'utf8'),'session_sample.journal.jsonl');
  const made = journalIndexer('session_sample.log');
  for (const r of raw) made.feed(JSON.stringify(r));
  assert.equal(written.length,1,'the sample session is one turn');
  assert.deepEqual(plain(made.entries.map(e=>({...e,journal:'session_sample.journal.jsonl'}))),plain(written),'the sample journal is what reading the sample log gives');
  assert.equal(searchJournal(written,'rounding "npm test"',0).length,1,'found by a word of the prompt and a command');
  assert.equal(searchJournal(written,'total.ts',0)[0].where.some(w=>w.field==='files'),true,'found by a changed file');
}
// The Railmap's plan in frames (`set.rail`, plugin 0.9.0): its shape is checked, it folds like the other `set`
// values, and the layout says which groups wait and which can run.
{
  const { railError, railView } = context;
  const g = (id, needs, ...phases) => ({ id, title:`Group ${id}`, model:'opus', effort:'high', needs, phases:phases.map(p => ({ id:String(p), title:`Phase ${p}` })) });
  const graph = { plan:'Build', groups:[g('A',[],1,2), g('B',['A'],3), g('C',['A'],4,5), g('D',['B'],6), g('E',['B'],7,8), g('F',['C','D','E'],9,10), g('G',['F'],11,12)] };
  const rail = { path:'/p/plans/build.md', graph };
  const row = (state, more = {}) => ({ group:'A', state, ...more });
  const withStatus = phases => ({ ...rail, status:{ plan:'build.md', updated:'2026-12-05T10:00:00.000Z', phases } });
  const frameLine = set => JSON.stringify({ k:'frame', seq:2, t:10, key:true, set });
  assert.equal(railError(rail),'');
  assert.equal(railError(withStatus({ '1':row('done',{ commit:'a1b2c3d' }), '99':row('running') })),'','a status row for a phase the graph lacks is no error');
  assert.ok(parseLine(frameLine({ rail })),'a frame with a plan is read');
  assert.ok(parseLine(frameLine({ turn:{ isRunning:false } })),'a frame without a plan is read as before');
  const edit = change => { const copy = plain(rail); change(copy); return copy; };
  const bad = {
    'no graph': { path:'/p/x.md' },
    'no path': { graph },
    'not an object': 'plans/build.md',
    'no groups': edit(r => { r.graph.groups = []; }),
    'a group id twice': edit(r => { r.graph.groups[1].id = 'A'; }),
    'a phase id twice': edit(r => { r.graph.groups[1].phases[0].id = '1'; }),
    'a group without phases': edit(r => { r.graph.groups[2].phases = []; }),
    'an unknown need': edit(r => { r.graph.groups[1].needs = ['Z']; }),
    'a need on itself': edit(r => { r.graph.groups[1].needs = ['B']; }),
    'needs in a circle': edit(r => { r.graph.groups[0].needs = ['G']; }),
    'needs that are no list': edit(r => { r.graph.groups[1].needs = 'A'; }),
    'a title that is no text': edit(r => { r.graph.groups[0].title = { toString:null }; }),
    'a status without phases': { ...rail, status:{ updated:'now' } },
    'a state nobody knows': withStatus({ '1':row('exploded') }),
    'a status row that is no object': withStatus({ '1':'done' }),
    'too many groups': edit(r => { r.graph.groups = Array.from({ length:201 }, (_, i) => g(`G${i}`, [], `p${i}`)); }),
  };
  for (const [what, value] of Object.entries(bad)) {
    assert.notEqual(railError(value),'',`${what} is refused`);
    assert.equal(parseLine(frameLine({ rail:value })),null,`a frame with ${what} is skipped`);
  }

  const v0 = railView(graph);
  const of = (view, id) => view.groups.find(x => x.group.id === id);
  assert.deepEqual([v0.groups.length, v0.total, v0.layers, v0.columns],[7,12,5,9],'seven groups, twelve phases, five layers, nine columns');
  assert.deepEqual(plain(v0.counts),{ pending:12, running:0, done:0, failed:0, skipped:0 },'without a status every phase is pending');
  assert.deepEqual(v0.groups.map(x => [x.group.id, x.layer, x.column]),[['A',0,0],['B',1,2],['C',1,2],['D',2,3],['E',2,3],['F',3,5],['G',4,7]],'groups in layers by their needs');
  assert.deepEqual(v0.groups.map(x => x.state),['ready','waiting','waiting','waiting','waiting','waiting','waiting'],'only the group that needs nothing can run');
  assert.deepEqual(of(v0,'F').waitsFor,['C','D','E'],'F waits for C, D and E');
  const v1 = railView(graph, { phases:{ '1':row('done'), '2':row('done'), '3':row('running'), '4':row('done'), '5':row('done') } });
  assert.deepEqual(v1.groups.map(x => x.state),['done','running','done','waiting','waiting','waiting','waiting']);
  assert.deepEqual(of(v1,'F').waitsFor,['D','E'],'a done group is no longer waited for');
  assert.deepEqual(plain(v1.counts),{ pending:7, running:1, done:4, failed:0, skipped:0 });
  const over = Object.fromEntries(['1','2','3','4','5','7','8'].map(id => [id, row('done')]));
  const vSkip = railView(graph, { phases:{ ...over, '6':row('skipped') } });
  assert.equal(of(vSkip,'F').state,'ready','a skipped phase does not hold up what needs it');
  assert.equal(of(vSkip,'G').state,'waiting');
  assert.equal(of(railView(graph, { phases:{ ...over, '6':row('failed') } }),'D').state,'failed');
  assert.equal(of(railView(graph, { phases:{ ...over, '6':row('failed') } }),'F').state,'waiting','a failed phase holds up what needs it');
  assert.deepEqual(of(railView({ groups:[g('A',[],1), g('B',['A'],2), g('C',['A','B'],3)] }),'C').implied,['A'],'a need another need brings with it is marked');
  const odd = { groups:[g('A',[],'constructor','__proto__')] };
  assert.deepEqual(railView(odd, { phases:{} }).groups[0].phases.map(p => p.state),['pending','pending'],'a phase id is never looked up on the prototype');
  // A phase the file leaves pending after the run went past it: counted as done, marked.
  const chain = { groups:[g('A',[],'a1','a2'), g('B',['A'],'b1'), g('C',['B'],'c1')] };
  const gone = railView(chain, { phases:{ a1:row('pending'), a2:row('done'), b1:row('pending'), c1:row('done') } });
  assert.deepEqual(plain(gone.counts),{ pending:0, running:0, done:4, failed:0, skipped:0 },'a group that waits for it has run: passed');
  assert.deepEqual(plain(gone.unrecorded),['a1','b1']);
  assert.deepEqual(gone.groups.map(x => x.state),['done','done','done']);
  const tail = railView(chain, { phases:{ a1:row('done'), a2:row('done'), b1:row('done'), c1:row('pending') } });
  assert.deepEqual([tail.counts.done, tail.counts.pending, tail.unrecorded.length],[3,1,0],'the last phase of the plan is not guessed');
  assert.equal(railView(chain, { phases:{ a1:row('running'), b1:row('done') } }).groups[0].phases[0].state,'running','running is the file\'s own word');

  const folded = buildIndex([
    { k:'head', seq:1, t:100, v:3 },
    { k:'frame', seq:2, t:100, key:true, set:{ rail }, agents:{}, ops:[], say:'' },
    { k:'frame', seq:3, t:120, set:{ rail:withStatus({ '1':row('running',{ started:'2026-12-05T10:00:00.000Z' }) }) } },
    { k:'frame', seq:4, t:130, say:'still' },
    { k:'frame', seq:5, t:140, key:true, set:{ turn:{ isRunning:false, startedAt:0 } }, agents:{}, ops:[], say:'' },
  ].map(r => parseLine(JSON.stringify(r))));
  assert.equal(folded.hasRail,true);
  assert.equal(stateAt(folded,99).rail,undefined,'no plan before the first frame');
  assert.equal(stateAt(folded,100).rail.status,undefined,'the plan before the executor wrote a status');
  assert.equal(stateAt(folded,120).rail.status.phases['1'].state,'running','a later frame replaces the plan and its status');
  assert.equal(stateAt(folded,130).rail.status.phases['1'].state,'running','a frame that does not name the plan keeps it');
  assert.equal(stateAt(folded,140).rail,undefined,'a keyframe without a plan drops it');
  stateAt(folded,120).rail.graph.groups.length = 0;
  assert.equal(stateAt(folded,120).rail.graph.groups.length,7,'a seek result cannot change the recording');
  const older = buildIndex((await readFile(new URL('../samples/session_sample_v2.log',import.meta.url),'utf8')).split(/\r?\n/).filter(Boolean).map(parseLine));
  assert.equal(older.hasRail,false,'a log without a plan has none');
  assert.equal('rail' in stateAt(older,older.end),false,'and its monitor state is what it was');

  const lines = (await readFile(new URL('../samples/session_sample_railmap.log',import.meta.url),'utf8')).split(/\r?\n/).filter(Boolean);
  const parsed = lines.map(parseLine);
  assert.equal(parsed.includes(null),false,'every line of the Railmap sample is read');
  const railed = buildIndex(parsed), at = s => stateAt(railed,railed.start+s*1000).rail, states = s => railView(at(s).graph,at(s).status).groups.map(x => `${x.group.id}:${x.state}`).join(' ');
  assert.equal(railed.hasRail,true);
  assert.equal(at(5),undefined,'the sample has no plan before it reads one');
  assert.equal(at(10).status,undefined);
  assert.equal(states(10),'A:ready B:waiting C:waiting D:waiting E:waiting');
  assert.equal(states(61),'A:done B:running C:running D:ready E:waiting','two groups run side by side, a third can run');
  assert.equal(states(121),'A:done B:done C:failed D:done E:waiting','a failed phase, and a skipped one that counts as over');
  assert.equal(states(180),'A:done B:done C:done D:done E:running');
  assert.deepEqual(plain(railView(at(180).graph,at(180).status).counts),{ pending:0, running:1, done:6, failed:0, skipped:1 });
}
console.log(`Core checks passed: parsing, response attribution, reloads, isolated seeks, keyframe resets, timeline lanes, graph, waterfall, tokens, loops, time, overview axis, log version 3 (http, git, same, no frames), markers and the model in use, journals and search, the Railmap's plan (shape, fold, layout), and ${sample.frames.length} sample frame boundaries.`);
