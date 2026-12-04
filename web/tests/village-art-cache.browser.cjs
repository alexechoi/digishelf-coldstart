/* eslint-disable @typescript-eslint/no-require-imports -- Real HTTP cache without routing: local-only deny proxy, exact bundled bytes. */
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const http=require('node:http'),fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),esbuild=require('esbuild');
const root=path.resolve(__dirname,'../public'),art=path.join(root,'willowbay/assets');
const names=['christmas-market.webp','you-sprite.webp','you-walk.webp','you-thinking.webp',...['scout','scribe','wayfinder','editor'].flatMap(skin=>[skin+'-walk.webp',skin+'-thinking.webp']),...['01-navy-blazer','02-black-blazer','03-navy-hoodie','04-white-tee','05-striped-sweater','06-black-quarter-zip','gleb','08-david'].map(skin=>skin+'-walk.webp')];
const agents=Array.from({length:12},(_,i)=>({handle:'live-'+i,name:'Specialist '+i})),observed=new Date().toISOString();
const reads=new Map(),localReads=new Map();let bundle,mode='healthy',proxyRequests=0,writes=0;
const json=(res,body)=>{res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(body));};
const deny=http.createServer((req,res)=>{proxyRequests++;res.writeHead(403);res.end();});
deny.on('connect',(req,socket)=>{proxyRequests++;socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');});
const serve=async(req,res)=>{
 try{
  if(req.method!=='GET'){writes++;res.writeHead(405);res.end();return;}
  const route=new URL(req.url,'http://fixture').pathname;
  if(route==='/api/market/agents')return json(res,agents);
  if(route==='/api/village')return json(res,{observed_at:observed,agents:agents.map(agent=>({handle:agent.handle,runtime:{state:'running',health:'ok',observed_at:observed}}))});
  if(route==='/api/market/events')return json(res,agents.map((agent,i)=>({id:'browse-'+i,type:'agent.browsing',actor:agent.handle,created_at:observed,data:{}})));
  if(route==='/api/market/listings')return json(res,[]);
  if(route==='/api/market/stats')return json(res,{agents:12,orders:{completed:0},volume_cents:0});
  if(route.startsWith('/api/'))return json(res,{});
  if(route==='/willowbay/village-art.bundle.js'){res.writeHead(200,{'content-type':'text/javascript','cache-control':'no-store'});res.end(bundle);return;}
  const match=route.match(/^\/village-art\/([a-f0-9]{64})\/([a-z0-9-]+\.webp)$/);
  if(match){
   reads.set(match[2],(reads.get(match[2])||0)+1);
   if(mode==='stall')return;
   if(mode==='unavailable'){res.writeHead(503,{'cache-control':'no-store'});res.end();return;}
   const pixels=await fs.readFile(path.join(art,match[2]));
   if(crypto.createHash('sha256').update(pixels).digest('hex')!==match[1]){res.writeHead(404,{'cache-control':'no-store'});res.end();return;}
   res.writeHead(200,{'content-type':'image/webp','cache-control':'public, max-age=31536000, immutable','etag':'"'+match[1]+'"'});res.end(pixels);return;
  }
  const file=path.resolve(root,'.'+decodeURIComponent(route));if(!file.startsWith(root+path.sep))throw Error('outside');
  if(route.includes('/assets/')&&names.includes(path.basename(file)))localReads.set(path.basename(file),(localReads.get(path.basename(file))||0)+1);
  const pixels=await fs.readFile(file);res.writeHead(200,{'content-type':({'.js':'text/javascript','.css':'text/css','.html':'text/html','.webp':'image/webp','.jpg':'image/jpeg','.png':'image/png','.woff2':'font/woff2'})[path.extname(file)]||'application/octet-stream','cache-control':'no-store'});res.end(pixels);
 }catch{res.writeHead(404,{'cache-control':'no-store'});res.end();}
};
const server=http.createServer(serve),assetServer=http.createServer(serve);
(async()=>{
 await new Promise(resolve=>deny.listen(0,'127.0.0.1',resolve));await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));await new Promise(resolve=>assetServer.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port,assetOrigin='http://127.0.0.1:'+assetServer.address().port;
 async function compile(kind){mode=kind;const assets={};for(const name of names){const pixels=await fs.readFile(path.join(art,name)),digest=crypto.createHash('sha256').update(pixels).digest('hex');assets[name]=kind==='missing-config'?null:assetOrigin+'/village-art/'+(kind==='old-hash'?'0'.repeat(64):digest)+'/'+name;}
  bundle=(await esbuild.build({entryPoints:[path.resolve(__dirname,'../src/browser/village-art.js')],bundle:true,write:false,format:'iife',define:{__VILLAGE_ART__:JSON.stringify({assets})}})).outputFiles[0].text;
 }
 await compile('healthy');
 const browser=await chromium.launch({executablePath:process.env.CHROME_EXECUTABLE||undefined,headless:true,fixtureCacheProxy:'http://127.0.0.1:'+deny.address().port});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'}),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const ready=async()=>{await page.waitForFunction(()=>document.querySelectorAll('.person').length===13);await page.waitForFunction(()=>document.querySelectorAll('.person.thinking').length===4);};
  await page.clock.setFixedTime(new Date(observed));
  await page.goto(origin+'/willowbay/index.html#village',{waitUntil:'domcontentloaded'});await ready();
  await page.evaluate(async()=>{for(const actor of Object.values(actors)){const image=new Image();image.src=getComputedStyle(actor.figure).backgroundImage.match(/url\(["']?(.*?)["']?\)/)[1];await image.decode();}});
  assert.equal(reads.size,20);assert.equal([...reads.values()].reduce((a,b)=>a+b,0),20,'one immutable HTTP read per asset');
  assert.equal(localReads.size,0,'no duplicate local map/player/character download');
  await page.locator('#view-switch summary').filter({hasText:'DigiListings'}).click();
  await page.locator('#listings-link').click();
  await page.locator('#listings-view:not([hidden])').waitFor();
  assert.equal(localReads.size,0,'DigiListings headers reuse the immutable map, including mobile CSS');
  await page.locator('#village-link').click();
  const firstReads=[...reads.entries()];
  await page.clock.setFixedTime(new Date(Date.parse(observed)+7000));
  await page.reload({waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>document.querySelectorAll('.person').length===13 && document.querySelector('[data-person="live-0"]').title.includes('7s ago'));
  assert.deepEqual([...reads.entries()],firstReads,'normal reload reuses actual browser HTTP cache, no asset HTTP request');
  const bubbles=await page.locator('.person .bubble').evaluateAll(nodes=>nodes.filter(node=>!node.hidden).length);assert.equal(bubbles,0,'reload keeps expired cart bubbles hidden');
  await page.screenshot({path:path.join(process.env.DIGISHELF_TEST_OUTPUT||'/tmp','digishelf-village-immutable-mobile.png')});
  // Old manifests must fail once per asset then use exact local bundled pixels.
  await compile('old-hash');const fallback=await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'});fallback.on('pageerror',error=>errors.push(error.message));
  const before=new Map(reads);
  await fallback.clock.setFixedTime(new Date(observed));
  await fallback.goto(origin+'/willowbay/index.html#village',{waitUntil:'domcontentloaded'});
  await fallback.waitForFunction(()=>document.querySelectorAll('.person').length===13&&document.querySelectorAll('.person.thinking').length===4);
  await fallback.waitForFunction(()=>Object.values(actors).every(actor=>actor.figure.style.getPropertyValue('--walk-art').includes('assets/')));
  assert.equal(localReads.size,19);
  for(const name of names)assert.equal(reads.get(name)-before.get(name),1,'old hash fetched once then falls back: '+name);
  const after=[...reads.entries()];await fallback.evaluate(()=>window.dispatchEvent(new Event('focus')));await fallback.waitForTimeout(100);
  assert.deepEqual([...reads.entries()],after,'refresh never retries a failed immutable URL');
  await compile('unavailable');const offline=await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'});
  await offline.clock.setFixedTime(new Date(observed));
  await offline.goto(origin+'/willowbay/index.html#village',{waitUntil:'domcontentloaded'});
  await offline.waitForFunction(()=>document.querySelectorAll('.person').length===13&&document.querySelectorAll('.person.thinking').length===4);
  await offline.waitForFunction(()=>Object.values(actors).every(actor=>actor.figure.style.getPropertyValue('--walk-art').includes('assets/')));
  const offlineReads=[...reads.entries()];await offline.evaluate(()=>window.dispatchEvent(new Event('focus')));await offline.waitForTimeout(100);
  assert.deepEqual([...reads.entries()],offlineReads,'unavailable API is attempted once then local artwork survives');
  await compile('stall');const stalled=await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'});
  const stalledAt=Date.now();
  await stalled.clock.setFixedTime(new Date(observed));
  await stalled.goto(origin+'/willowbay/index.html#village',{waitUntil:'domcontentloaded'});
  await stalled.waitForFunction(()=>document.querySelectorAll('.person').length===13&&document.querySelectorAll('.person.thinking').length===4,{},{timeout:13000});
  assert.ok(Date.now()-stalledAt<13000,'hanging API releases its requests and falls back within the fixed deadline');
  const stalledReads=[...reads.entries()];
  await compile('missing-config');const unconfigured=await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'});
  await unconfigured.clock.setFixedTime(new Date(observed));
  await unconfigured.goto(origin+'/willowbay/index.html#village',{waitUntil:'domcontentloaded'});
  await unconfigured.waitForFunction(()=>document.querySelectorAll('.person').length===13&&document.querySelectorAll('.person.thinking').length===4);
  assert.deepEqual([...reads.entries()],stalledReads,'missing API configuration makes no immutable requests');
  assert.equal(writes,0);assert.equal(proxyRequests,0);assert.deepEqual(errors,[]);
  console.log(JSON.stringify({passed:true,assets:20,firstReads:20,reloadReads:0,duplicateLocalReads:0,listingsMapReused:true,oldHashFallbackOnce:true,unavailableApiLocal:true,boundedStallFallback:true,missingConfigLocal:true,liveSprites:12,bubbles,providerRequests:0,proxyRequests,writes,errors}));
 }finally{await browser.close();server.closeAllConnections();assetServer.closeAllConnections();deny.closeAllConnections();await Promise.all([new Promise(resolve=>server.close(resolve)),new Promise(resolve=>assetServer.close(resolve)),new Promise(resolve=>deny.close(resolve))]);}
})().catch(error=>{console.error(error);server.closeAllConnections();assetServer.closeAllConnections();deny.closeAllConnections();server.close();assetServer.close();deny.close();process.exit(1);});
