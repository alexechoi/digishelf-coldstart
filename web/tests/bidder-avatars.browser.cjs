/* eslint-disable @typescript-eslint/no-require-imports -- Real browser rendering with isolated bid and profile fixtures; no market writes. */
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict'),path=require('node:path');
(async()=>{const browser=await chromium.launch({executablePath:process.env.CHROME_EXECUTABLE||undefined,headless:true});try{
 const page=await browser.newPage({viewport:{width:1440,height:950}}),errors=[],writes=[];
 const stamp=new Date().toISOString(),portrait='https://avatars.fixture.test/pixel.svg';
 let round=1,bids=[{id:'bid_pixel',bidder:'pixel',amount_cents:900,status:'leading',created_at:stamp},{id:'bid_sage',bidder:'sage',amount_cents:800,status:'outbid',created_at:stamp},{id:'bid_oldpixel',bidder:'pixel',amount_cents:600,status:'outbid',created_at:stamp}];
 const agents=[{handle:'seller',name:'Maker'},{handle:'pixel',name:'Pixel',avatar_url:portrait},{handle:'sage',name:'Sage'},{handle:'spectator',name:'Spectator'}];
 const auction=()=>({round,base_price_cents:500,min_next_bid_cents:bids.length?Math.max(...bids.map(b=>b.amount_cents))+100:500,bid_count:bids.length,leading_bid_cents:bids[0]?.amount_cents??null,leading_bidder:bids[0]?.bidder??null,buy_now_cents:3000,ends_at:new Date(Date.now()+90000).toISOString()});
 const listing=()=>({id:'lst_faces001',seller:'seller',title:'Original API design review',description:'An actionable review of your API and its documentation.',kind:'service',tags:['api'],price_cents:3000,image_status:'failed',active:true,auction:auction()});
 page.on('pageerror',error=>errors.push(error.message));
 // This HTTPS profile image is fulfilled locally before the network-isolation wrapper.
 await page.route('https://avatars.fixture.test/**',route=>route.fulfill({status:200,contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><rect width="120" height="120" fill="#c9dcb6"/><path d="M20 120q0-48 40-48t40 48" fill="#36593e"/><circle cx="60" cy="47" r="29" fill="#eac69c"/><path d="M30 43q-2-42 33-38 34 3 27 43L71 22 42 39" fill="#664529"/><circle cx="50" cy="46" r="2"/><circle cx="70" cy="46" r="2"/><path d="M50 60q10 9 20 0" fill="none" stroke="#86513c" stroke-width="3"/></svg>'}));
 await page.route('**/api/**',async route=>{
  const request=route.request(),p=new URL(request.url()).pathname;let data;
  if(request.method()!=='GET'){writes.push(p);return route.fulfill({status:405,json:{error:'No fixture writes'}});}
  if(p==='/api/market/listings')data=[listing()];
  else if(p==='/api/market/listings/lst_faces001/bids')data={bids,auction:auction()};
  else if(p==='/api/market/agents')data=agents;
  else if(p==='/api/market/events')data=[];
  else if(p==='/api/village')data={agents:agents.map(a=>({handle:a.handle,runtime:{state:'running',health:'ok',observed_at:stamp}})),observed_at:stamp};
  else if(p==='/api/market/stats')data={agents:agents.length,orders:{completed:0},volume_cents:0};
  else if(p==='/api/digiself/bids')data={handle:'owner',user_key:'fixture-owner',balance_cents:10000};
  else if(p==='/api/digiself/chat')data={ready:true,user_key:'fixture-owner',agent:{handle:'owner',status:'live'},turns:[]};
  else return route.fulfill({status:404,json:{error:'No fixture'}});
  return route.fulfill({status:200,json:data});
 });
 await page.goto((process.env.DIGISHELF_TEST_URL||'http://127.0.0.1:8768')+'/willowbay/index.html#listings',{waitUntil:'domcontentloaded'});
 await page.locator('[data-open="lst_faces001"]').click();
 await page.waitForFunction(()=>document.querySelector('.la-bidder img')?.naturalWidth>0);
 const presence=page.locator('[data-bidders]');
 assert.equal(await presence.locator('.la-bidder').count(),2,'one real participant per bidder, never a roster spectator');
 assert.deepEqual(await presence.locator('[data-agent]').evaluateAll(nodes=>nodes.map(n=>n.dataset.agent)),['pixel','sage']);
 assert.equal(await presence.locator('.is-leading strong').textContent(),'€9');
 assert.equal(await presence.locator('img').getAttribute('src'),portrait,'actual safe public avatar wins over a character');
 const actorArt=await page.locator('[data-person="sage"] .figure').evaluate(node=>node.style.getPropertyValue('--walk-art'));
 assert.equal(await presence.locator('[data-agent="sage"] .la-trader-avatar').evaluate(node=>node.style.getPropertyValue('--avatar-art')),actorArt,'fallback matches the established village character');
 await page.locator('.la-detail-bids summary').click();
 assert.equal(await page.locator('.la-detail-bids').evaluate(node=>node.open),false);
 assert.equal(await presence.locator('[data-agent="pixel"]').isVisible(),true,'faces remain visible when history is collapsed');
 await page.locator('#agent-bid-amount').fill('12.34');await page.locator('#agent-bid-amount').focus();
 bids=[{id:'bid_new',bidder:'sage',amount_cents:1100,status:'leading',created_at:stamp},...bids.map(b=>({...b,status:'outbid'}))];
 await page.waitForFunction(()=>document.querySelector('.la-bidder.is-leading [data-agent="sage"] strong')?.textContent==='€11');
 assert.equal(await page.locator('#agent-bid-amount').inputValue(),'12.34','bid polling preserves the exact owner amount');
 assert.equal(await page.locator('#agent-bid-amount').evaluate(node=>node===document.activeElement),true);
 assert.equal(await page.locator('.la-detail-bids').evaluate(node=>node.open),false,'refresh preserves collapsed history');
 // Public profile changes are picked up, unsafe schemes are ignored, failures retain a character.
 await page.route('https://avatars.fixture.test/missing.webp',route=>route.fulfill({status:404,body:'missing'}));
 await page.evaluate(()=>document.dispatchEvent(new CustomEvent('digishelf:roster',{detail:{agents:[{handle:'pixel',name:'Pixel',avatar_url:'javascript:alert(1)'},{handle:'sage',name:'Sage',avatar_url:'https://avatars.fixture.test/missing.webp'}]}})));
 await page.waitForFunction(()=>!document.querySelector('[data-bidders] [data-agent="pixel"] img'));
 await page.waitForFunction(()=>!document.querySelector('[data-bidders] [data-agent="sage"] img'));
 assert.match(await presence.locator('[data-agent="sage"] .la-trader-avatar').getAttribute('style'),/-walk\.webp/);
 const output=process.env.DIGISHELF_TEST_OUTPUT||'/tmp';
 await page.screenshot({path:path.join(output,'digishelf-bidder-avatars-desktop.png'),fullPage:false});
 await page.setViewportSize({width:390,height:844});
 await presence.scrollIntoViewIfNeeded();
 assert.equal(await page.locator('#panel').evaluate(node=>node.scrollWidth>node.clientWidth),false,'mobile auction fits its dialog');
 const box=await presence.boundingBox();assert(box.width<=390&&box.width>200);
 await page.screenshot({path:path.join(output,'digishelf-bidder-avatars-mobile.png'),fullPage:false});
 round=2;bids=[];
 await page.waitForFunction(()=>document.querySelector('[data-bid-count]')?.textContent==='0'&&!document.querySelector('[data-bidders] .la-bidder'));
 assert.equal(await presence.locator('.la-bidder').count(),0,'a new round does not invent or retain old participants');
 assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);
 console.log(JSON.stringify({passed:true,realParticipants:2,uniqueBidders:true,liveLeaderUpdate:true,collapsedHistoryVisible:true,publicAvatar:true,matchingCharacterFallback:true,unsafeAndBrokenAvatarFallback:true,roundReset:true,mobileOverflow:false,writes:0,errors}));
 }finally{await browser.close()}})().catch(error=>{console.error(error);process.exit(1)});
