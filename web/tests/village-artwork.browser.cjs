/* eslint-disable @typescript-eslint/no-require-imports -- Isolated real-asset pose/roster regression, no production accounts. */
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const http = require('node:http'), fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict');
const root = path.resolve(__dirname,'../public'), holes = Array.from({length:4},(_,i) => ({handle:'directory-only-'+i,name:'Directory '+i}));
const live = Array.from({length:12},(_,i) => ({handle:'live-'+i,name:'Specialist '+i}));
const observed = new Date().toISOString(), poseRequests = [], errors = [];
let delayedPose, writes = 0;
const json = (res,code,body) => {res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(body));};
const server = http.createServer(async(req,res) => {
  if(req.method !== 'GET') {writes++;return json(res,405,{});}
  const route = new URL(req.url,'http://fixture').pathname;
  if(route === '/api/market/agents') return json(res,200,[...holes,...live]);
  if(route === '/api/village') return json(res,200,{observed_at:observed,agents:live.map(agent => ({handle:agent.handle,runtime:{state:'running',health:'ok',observed_at:observed}}))});
  if(route === '/api/market/events') return json(res,200,live.map((agent,i) => ({id:'observed-browse-'+i,actor:agent.handle,type:'agent.browsing',created_at:observed,data:{}})));
  if(route === '/api/market/listings') return json(res,200,[]);
  if(route === '/api/market/stats') return json(res,200,{agents:16,orders:{completed:0},volume_cents:0});
  if(route.startsWith('/api/')) return json(res,401,{error:'Sign in',sign_in_url:'/login'});
  if(route.endsWith('-thinking.webp')) {
    poseRequests.push(route.split('/').pop());
    if(route.endsWith('/scribe-thinking.webp')) {res.writeHead(404);res.end();return;}
    if(route.endsWith('/scout-thinking.webp')) {delayedPose = res;return;}
  }
  try {
    const file = path.resolve(root,'.'+decodeURIComponent(route));if(!file.startsWith(root+path.sep)) return json(res,404,{});
    const body = await fs.readFile(file), type = {'.js':'text/javascript','.css':'text/css','.html':'text/html','.woff2':'font/woff2','.webp':'image/webp','.jpg':'image/jpeg','.png':'image/png'}[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200,{'Content-Type':type});res.end(body);
  } catch {res.writeHead(404);res.end();}
});
(async() => {
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  const browser = await chromium.launch({executablePath:process.env.CHROME_EXECUTABLE || undefined,headless:true});
  try {
    const page = await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'});page.on('pageerror',error => errors.push(error.message));
    await page.addInitScript(() => {
      const decode = HTMLImageElement.prototype.decode;
      HTMLImageElement.prototype.decode = async function() {
        const result = await decode.call(this);
        if(this.src.endsWith('/wayfinder-thinking.webp')) await new Promise(resolve => {window.releaseThinkingDecode = resolve;});
        return result;
      };
    });
    await page.clock.setFixedTime(new Date(observed));
    await page.goto('http://127.0.0.1:'+server.address().port+'/willowbay/index.html#village',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(() => document.querySelectorAll('.person').length === 13 && document.querySelector('[data-person="live-0"] .bubble')?.hidden === false);
    await page.waitForFunction(() => typeof window.releaseThinkingDecode === 'function');
    assert.equal(await page.locator('[data-person^="directory-only"]').count(),0,'unmapped roster entries do not become actors');
    await page.evaluate(async() => {for(const id of ['live-0','live-1','live-2']) {const figure=document.querySelector('[data-person="'+id+'"] .figure'),image=new Image();image.src=getComputedStyle(figure).backgroundImage.match(/url\(["']?(.*?)["']?\)/)[1];await image.decode();if(image.naturalWidth!==1024)throw Error('Missing decoded walk artwork');}});
    const snapshot = id => page.locator('[data-person="'+id+'"]').evaluate(node => ({thinking:node.classList.contains('thinking'),figureVisibility:getComputedStyle(node.querySelector('.figure')).visibility,bubble:node.querySelector('.bubble').textContent,bubbleVisible:!node.querySelector('.bubble').hidden,pose:node.querySelector('.thinking-pose') ? {complete:node.querySelector('.thinking-pose').complete,width:node.querySelector('.thinking-pose').naturalWidth,display:getComputedStyle(node.querySelector('.thinking-pose')).display} : null}));
    for(const id of ['live-0','live-1','live-2']) {
      const state = await snapshot(id);assert.equal(state.thinking,false);assert.equal(state.figureVisibility,'visible');assert.equal(state.bubbleVisible,true);assert.equal(state.bubble,'🛒');
    }
    assert.equal((await snapshot('live-2')).pose.width,256,'loaded pixels alone do not hide the walk figure before decode resolves');
    await page.evaluate(() => window.releaseThinkingDecode());
    await page.waitForFunction(() => document.querySelector('[data-person="live-2"]').classList.contains('thinking'));
    assert.equal((await snapshot('live-2')).pose.display,'block');assert.equal((await snapshot('live-2')).figureVisibility,'hidden');
    assert(delayedPose,'actual scout skin supports the delayed thinking asset despite its shifted roster index');
    const scout = await fs.readFile(path.join(root,'willowbay/assets/scout-thinking.webp'));delayedPose.writeHead(200,{'Content-Type':'image/webp'});delayedPose.end(scout);
    await page.waitForFunction(() => document.querySelector('[data-person="live-0"]').classList.contains('thinking'));
    assert.equal((await snapshot('live-0')).pose.width,256);assert.equal((await snapshot('live-1')).figureVisibility,'visible','failed thinking image leaves the real walk figure visible');
    for(let i=4;i<12;i++) assert.equal((await snapshot('live-'+i)).pose,null,'unsupported assigned skin never requests a nonexistent thinking pose');
    assert.deepEqual(poseRequests.filter(name => !['you-thinking.webp','scout-thinking.webp','scribe-thinking.webp','wayfinder-thinking.webp','editor-thinking.webp'].includes(name)),[]);
    const clearance = await page.evaluate(() => {const people=Object.values(actors);return people.flatMap((a,i) => people.slice(i+1).map(b => Math.hypot((a.pos[0]-b.pos[0])*1.55,a.pos[1]-b.pos[1])));});
    assert.ok(clearance.every(value => value >= 10-.00001),'initial actors, including Moomin, retain the established foot clearance in reduced motion');
    assert.equal(await page.locator('.person .bubble').evaluateAll(nodes => nodes.filter(node => !node.hidden).length),12,'asset failure never removes genuine observed bubbles');
    await page.clock.setFixedTime(new Date(Date.parse(observed)+7000));
    await page.waitForFunction(()=>document.querySelectorAll('.person.thinking').length===0 && [...document.querySelectorAll('.person .bubble')].every(node=>node.hidden));
    assert.equal((await snapshot('live-0')).figureVisibility,'visible','expiring a cart restores the walking artwork');
    assert.equal(writes,0);assert.deepEqual(errors,[]);
    await page.screenshot({path:path.join(process.env.DIGISHELF_TEST_OUTPUT || '/tmp','digishelf-village-artwork-mobile.png'),fullPage:false});
    console.log(JSON.stringify({passed:true,liveActors:12,rosterHoles:4,delayedLoadFallback:true,decodedBeforeSwitch:true,failedPoseFallback:true,unsupportedPoseRequests:0,spawnClearance:true,freshBubbles:12,expiredBubbles:0,writes,errors}));
  } finally {await browser.close();server.closeAllConnections();await new Promise(resolve => server.close(resolve));}
})().catch(error => {console.error(error);server.closeAllConnections();server.close();process.exit(1);});
