// Optional end-to-end checks: requires Playwright and a locally installed Edge/Chromium.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(process.env.PLAYWRIGHT_MODULE_ROOT
  ? join(process.env.PLAYWRIGHT_MODULE_ROOT,'package.json') : import.meta.url);
const { chromium } = require('playwright');
const root = fileURLToPath(new URL('../',import.meta.url));
const samplePath = join(root,'samples/session_sample.log');
const sample = await readFile(samplePath,'utf8');
const records = sample.trim().split('\n').map(JSON.parse);
const start = records[0].t, end = records.at(-1).t;
const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL||'msedge',headless:true});
const page = await browser.newPage({viewport:{width:1536,height:1000}});
const errors=[], network=[];
page.on('pageerror',e=>errors.push(e.message));
page.on('request',r=>{if(!r.url().startsWith('file:'))network.push(r.url());});
const output = join(root,'.test-output');
await mkdir(output,{recursive:true});
async function load(name,text) {
  await page.locator('.file-input').first().setInputFiles({name,mimeType:'text/plain',buffer:Buffer.from(text)});
  await page.waitForFunction(()=>document.querySelector('#notice').textContent.includes('records')&&document.querySelector('#layout').hidden===false);
}
async function seek(offset) {
  await page.locator('#scrub').evaluate((input,value)=>{input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));},offset);
}
let temporary;
try {
  await page.goto(new URL('../../plugin/replay/replay.html',import.meta.url).href);
  assert.equal(await page.locator('#welcome').isVisible(),true);
  await load('sample.log',sample);
  assert.match(await page.locator('#notice').textContent(),/96 records/);
  await seek(60000);
  assert.ok((await page.locator('#monitor').innerText()).includes('sonnet'));
  assert.equal(await page.evaluate(()=>document.documentElement.scrollHeight<=innerHeight+1),true,'desktop panels fit the viewport');
  assert.equal(await page.locator('#conversation').evaluate(e=>e.scrollHeight>e.clientHeight),true,'conversation scrolls within its panel');
  const desktop = join(output,'replay-desktop.png');
  await page.screenshot({path:desktop,fullPage:true});
  // Tool arguments and thinking details must expand without executing recorded HTML.
  await seek(end-start);
  assert.equal(await page.locator('#turnStatus').textContent(),'Idle');
  const expected=records.filter(r=>r.k==='frame').at(-1).set.plan.items.length;
  assert.equal(await page.locator('.plan li.completed').count(),expected);
  const summary=page.locator('#conversation details summary').first();
  await summary.click();
  assert.equal(await summary.evaluate(e=>e.parentElement.open),true);
  await page.locator('#eventFilter').selectOption('tool.call');
  assert.ok(await page.locator('.event').count()>0);
  assert.ok((await page.locator('#events').innerText()).includes('tool.call'));
  await page.locator('#agentFilter').selectOption('main');
  assert.equal(await page.locator('.event-agent').evaluateAll(es=>es.every(e=>e.textContent.startsWith('main'))),true);
  await page.locator('#search').fill('no-such-event-zzzz');
  await page.waitForFunction(()=>document.querySelector('#events').textContent.includes('No matching'));
  await page.locator('#search').fill('');
  await page.waitForFunction(()=>document.querySelectorAll('.event').length>0);
  await page.locator('.event-button').first().click();
  assert.equal(await page.locator('.event.selected pre').count(),1);
  await page.locator('#eventFilter').selectOption('');
  await page.locator('#agentFilter').selectOption('');
  await seek(0);
  await page.locator('#speed').selectOption('60');
  await page.locator('#play').click();
  await page.waitForFunction(()=>Number(document.querySelector('#scrub').value)>1000);
  await page.locator('#play').click();
  assert.match(await page.locator('#play').textContent(),/Play/);
  await page.locator('h1').click();
  await page.keyboard.press('ArrowRight');
  assert.ok(await page.locator('.event.selected').count()>0);
  await seek(end-start-100);
  await page.locator('#play').click();
  await page.waitForFunction(()=>document.querySelector('#play').textContent.includes('Play'));
  assert.equal(Number(await page.locator('#scrub').inputValue()),end-start);
  await page.locator('#play').click();
  await page.waitForFunction(()=>Number(document.querySelector('#scrub').value)<30000);
  await page.locator('#play').click();
  await seek(60000);
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'no mobile horizontal overflow');
  await page.screenshot({path:join(output,'replay-mobile.png'),fullPage:true});
  await page.setViewportSize({width:1536,height:1000});
  const malicious={k:'msg',seq:1000,t:end,agent:'main',role:'user',content:'<img src=x onerror="window.bad=true"> <script>window.bad=true</script>'};
  const unusual=[
    {k:'block',seq:1002,t:end,agent:'main',kind:'tool',tool:{name:{toString:null},input:{text:'keep this data visible'}}},
    {k:'msg',seq:1003,t:end,agent:'main',role:'user',content:[{type:'tool_use',name:{toString:null},input:{}},{type:'tool_result',tool_use_id:{toString:null},content:'result'}]}
  ];
  await load('damaged.log',sample+JSON.stringify(malicious)+'\n{broken\n'+JSON.stringify({k:'frame',seq:1001,t:end,set:{tasks:[null]}})+'\n'+unusual.map(JSON.stringify).join('\n')+'\n{"k":');
  await seek(end-start);
  assert.match(await page.locator('#notice').textContent(),/3 malformed lines skipped/);
  assert.equal(await page.locator('#conversation img, #conversation script').count(),0);
  assert.equal(await page.evaluate(()=>window.bad),undefined);
  // Exercise actual drag-and-drop, including the file's stream path.
  await page.evaluate(text=>{
    const transfer=new DataTransfer();transfer.items.add(new File([text],'dropped.log',{type:'text/plain'}));
    document.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:transfer}));
  },sample);
  await page.waitForFunction(()=>document.querySelector('#notice').textContent.startsWith('dropped.log ·'));
  await page.locator('.file-input').first().setInputFiles({name:'empty.log',mimeType:'text/plain',buffer:Buffer.alloc(0)});
  await page.waitForFunction(()=>document.querySelector('#notice').textContent.includes('No valid recorder'));
  assert.equal(await page.locator('#welcome').isVisible(),true);
  await load('sample.log',sample);

  if(process.argv.includes('--large')) {
    temporary=await mkdtemp(join(tmpdir(),'claude-replay-test-'));
    const path=join(temporary,'large.log'),stream=createWriteStream(path);
    const header=records.find(r=>r.k==='head'),key=records.find(r=>r.k==='frame'&&r.key);
    stream.write(JSON.stringify({...header,seq:1})+'\n'+JSON.stringify({...key,seq:2})+'\n');
    const content='Large-recording playback test. '.repeat(40);
    let size=0,count=0;
    while(size<105*1024*1024) {
      const line=JSON.stringify({k:'msg',seq:++count+2,t:start+count,agent:'main',role:'user',content})+'\n';
      size+=Buffer.byteLength(line);if(!stream.write(line))await once(stream,'drain');
    }
    stream.end();await once(stream,'finish');
    await page.evaluate(()=>{window.heartbeats=0;window.heartbeatTimer=setInterval(()=>window.heartbeats++,10);});
    const begin=performance.now();
    await page.locator('.file-input').first().setInputFiles(path);
    await page.waitForFunction(()=>document.querySelector('#notice').textContent.startsWith('large.log ·'),{},{timeout:90000});
    await seek(count);
    assert.equal(await page.locator('#conversation .entry').count(),160,'large recordings render a bounded conversation window');
    assert.ok(await page.evaluate(()=>window.heartbeats)>10,'streaming parser yields to the browser');
    await page.evaluate(()=>clearInterval(window.heartbeatTimer));
    console.log(`Large-file check passed: ${(size/1024/1024).toFixed(1)} MiB, ${count.toLocaleString()} messages, ${((performance.now()-begin)/1000).toFixed(1)}s.`);
  }
  assert.deepEqual(errors,[],'no browser exceptions');
  assert.deepEqual(network,[],'no network requests');
  console.log('Browser checks passed: file:// loading, drag-and-drop, playback/restart/stepping, filters, seeking, detail expansion, mobile layout, malformed lines, and escaped content.');
  console.log(`Screenshots: ${output}`);
} finally {
  await browser.close();
  if(temporary)await rm(temporary,{recursive:true,force:true});
}
