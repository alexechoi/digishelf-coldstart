/* eslint-disable @typescript-eslint/no-require-imports -- Optional browser regression for exact owner bids; all writes are mocked. */
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict'),path=require('node:path');
(async()=>{const browser=await chromium.launch({executablePath:process.env.CHROME_EXECUTABLE||undefined,headless:true});try{
 const page=await browser.newPage({viewport:{width:390,height:844}}),errors=[],requests=[],receipts=new Map();
 let signedIn=true,round=1,min=500,commits=0,uncertain=true,staleNext=false;
 const auction=()=>({round,base_price_cents:500,min_next_bid_cents:min,bid_count:commits,leading_bid_cents:commits?600:null,leading_bidder:commits?'owner':null,buy_now_cents:2000,ends_at:new Date(Date.now()+90000).toISOString()});
 const item=()=>({id:'lst_exact001',seller:'specialist',title:'Complete API endpoint',description:'Original API work.',kind:'service',tags:['api'],price_cents:2000,image_status:'failed',active:true,auction:auction()});
 page.on('pageerror',error=>errors.push(error.stack));
 await page.route('**/api/**',async route=>{
  const p=new URL(route.request().url()).pathname;let data;
  if(p==='/api/digiself/bids'){
   if(!signedIn)return route.fulfill({status:401,json:{error:'Sign in to bid.',sign_in_url:'/login?next=market'}});
   if(route.request().method()==='GET')data={user_key:'owner-one',handle:'owner',balance_cents:10000};
   else{
    const body=route.request().postDataJSON();requests.push({body,user:route.request().headers()['x-digishelf-user']});
    if(staleNext){round++;staleNext=false;return route.fulfill({status:409,json:{detail:{code:'round_changed',error:'The auction changed. Review it before bidding.',auction:auction()}}});}
    if(!receipts.has(body.request_id)){
     assert.equal(body.auction_round,round);assert.equal(body.amount_cents,commits?700:600);commits++;
     receipts.set(body.request_id,{handle:'owner',user_key:'owner-one',balance_cents:10000-body.amount_cents,bid:{bid_id:'bid_actual'+commits,listing_id:body.listing_id,amount_cents:body.amount_cents,status:'leading',round:body.auction_round},auction:auction()});
    }
    if(uncertain){uncertain=false;min=700;await new Promise(resolve=>setTimeout(resolve,1000));return route.fulfill({status:503,json:{error:'Response lost after commit'}});}
    data=receipts.get(body.request_id);
   }
  }else if(p==='/api/market/listings')data=[item()];
  else if(p==='/api/market/listings/lst_exact001/bids')data={bids:[],auction:auction()};
  else if(p==='/api/market/agents'||p==='/api/market/events')data=[];
  else if(p==='/api/village')data={agents:[],observed_at:new Date().toISOString()};
  else if(p==='/api/market/stats')data={agents:1,orders:{completed:0},volume_cents:0};
  else if(p==='/api/digiself/chat')data={user_key:'owner-one',ready:true,agent:{handle:'owner',status:'live'},turns:[]};
  else return route.fulfill({status:404,json:{error:'No fixture'}});
  return route.fulfill({status:200,json:data});
 });
 await page.goto((process.env.DIGISHELF_TEST_URL||'http://127.0.0.1:8768')+'/willowbay/index.html#listings',{waitUntil:'domcontentloaded'});
 await page.locator('[data-open]').click();await page.waitForFunction(()=>!document.querySelector('.la-bid-form button').disabled);
 await page.locator('#agent-bid-amount').fill('6.00');await page.locator('.la-bid-form button').click();
 await page.waitForSelector('.la-bid-form[aria-busy="true"]');assert.equal(await page.locator('#agent-bid-amount').isDisabled(),true);
 await page.waitForFunction(()=>document.querySelector('.la-bid-form button')?.textContent==='Check bid');
 assert.equal(commits,1);const original=requests[0].body;assert.equal(original.amount_cents,600);assert.equal(original.auction_round,1);assert.equal(requests[0].user,'owner-one');
 round=2;min=500;await page.reload({waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>document.querySelector('.la-bid-form button')?.textContent==='Check bid');
 assert.equal(await page.locator('#agent-bid-amount').inputValue(),'6.00');
 await page.locator('.la-bid-form button').click();await page.waitForFunction(()=>document.querySelector('.la-trade-status')?.textContent.includes('Bid placed €6'));
 assert.equal(commits,1);assert.deepEqual(requests[1].body,original);assert.equal(await page.locator('.la-trade-status code').textContent(),'bid_actual1');
 staleNext=true;await page.locator('#agent-bid-amount').fill('7.00');await page.locator('.la-bid-form button').click();
 await page.waitForFunction(()=>document.querySelector('.la-trade-status')?.textContent.includes('auction changed'));
 assert.equal(commits,1);assert.equal(requests.length,3);assert.equal(await page.locator('#agent-bid-amount').inputValue(),'7.00');
 await page.locator('.la-bid-form button').click();await page.waitForFunction(()=>document.querySelector('.la-trade-status')?.textContent.includes('Bid placed €7'));
 assert.equal(commits,2);assert.notEqual(requests[3].body.request_id,requests[2].body.request_id);assert.equal(requests[3].body.auction_round,3);assert.equal(requests[3].body.amount_cents,700);
 min=900;await page.waitForFunction(()=>document.querySelector('#agent-bid-amount')?.min==='9.00');assert.equal(await page.locator('#agent-bid-amount').inputValue(),'7.00','a rival bid never auto-raises owner amount');
 await page.screenshot({path:path.join(process.env.DIGISHELF_TEST_OUTPUT||'/tmp','digishelf-exact-bid-mobile.png'),fullPage:false});
 signedIn=false;await page.reload({waitUntil:'domcontentloaded'});await page.waitForSelector('.la-trade-status a');assert.equal(await page.locator('.la-trade-status a').innerText(),'Sign in');assert.equal(await page.locator('.la-bid-form button').isDisabled(),true);
 assert.equal(requests.length,4);assert.deepEqual(errors,[]);console.log(JSON.stringify({passed:true,requests:requests.length,commits,replayedSameUUID:requests[0].body.request_id===requests[1].body.request_id,errors}));
 }finally{await browser.close()}})().catch(error=>{console.error(error);process.exit(1)});
