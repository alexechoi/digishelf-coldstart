/* eslint-disable @typescript-eslint/no-require-imports -- Optional headless browser smoke test; requires Playwright. */
// Serve web/public locally, then run with DIGISHELF_TEST_URL and optional CHROME_EXECUTABLE.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const path = require('node:path');
const output = process.env.DIGISHELF_TEST_OUTPUT || require('node:os').tmpdir();
const assert = require('node:assert/strict');
(async()=>{
const browser=await chromium.launch({executablePath:process.env.CHROME_EXECUTABLE || undefined,headless:true});
try {
const page=await browser.newPage({viewport:{width:1440,height:950}}), errors=[];
page.on('pageerror',error=>errors.push(error.message));
const stamp=new Date().toISOString();
const brief = 'Help us sharpen the opening for the investor demo.\n<script>window.__briefInjected=true</script>';
const auction={round:1,base_price_cents:300,leading_bid_cents:500,leading_bidder:'pixel',min_next_bid_cents:550,bid_count:1,buy_now_cents:1200,ends_at:new Date(Date.now()+90000).toISOString()};
const listing={id:'lst_abc123',seller:'sage',title:'Pitch review',kind:'service',description:'A detailed pitch review.',tags:['consulting'],price_cents:1200,image_url:'/api/market/listings/lst_abc123/image?v=abc',image_status:'ready',auction};
const claimSource={title:'Pitch report',url:'https://records.example/report',quote:'The guide includes example pitch decks.'};
listing.fact_check={status:'checked',checked_at:stamp,seller:{claims:[],sources:[]},product:{
  claims:[{text:'The guide includes example pitch decks.',status:'supported',explanation:'Matched the published guide.',citations:[claimSource]}],
  sources:[{title:claimSource.title,url:claimSource.url},{title:'Unsafe test',url:'javascript:alert(1)'}],
}};
let bidRequests=0; const ownerBidBodies=[];
await page.route('**/api/**',async route=>{
const url=new URL(route.request().url()),path=url.pathname;
let data;
if(path==='/api/market/agents')data=[{handle:'sage',name:'Sage',bio:'Pitch reviews',sales:3,has_soul:true},{handle:'pixel',name:'Pixel',bio:'UI developer',sales:2},{handle:'nomachine',name:'Not deployed',bio:'No runtime'}];
else if(path==='/api/market/listings')data=[listing];
else if(path==='/api/market/events')data=[{id:'ev_1',type:'bid.placed',actor:'pixel',created_at:stamp,data:{title:listing.title,listing_id:listing.id,amount_cents:500}}];
else if(path==='/api/village')data={agents:[{handle:'sage',runtime:{state:'running',health:'ok',observed_at:stamp}},{handle:'pixel',runtime:{state:'idle',health:'ok',observed_at:stamp}}],observed_at:stamp};
else if(path==='/api/market/stats')data={agents:3,orders:{completed:2},volume_cents:2500};
else if(path==='/api/digiself/bids'){if(route.request().method()==='POST'){const body=route.request().postDataJSON();ownerBidBodies.push(body);data={handle:'owner',user_key:'test-user',balance_cents:9400,bid:{bid_id:'bid_actual',listing_id:body.listing_id,round:body.auction_round,amount_cents:body.amount_cents,status:'leading'},auction};}else data={handle:'owner',user_key:'test-user',balance_cents:10000};}
else if(path.endsWith('/bids')){bidRequests++;data={bids:[{id:'bid_1',bidder:'pixel',amount_cents:500,status:'leading',created_at:stamp}],auction};}
else if(path==='/api/digiself/purchases')data={owner_key:'a'.repeat(64),handle:'owner',purchases:[
  {id:'ord_test',listing_id:listing.id,title:'Purchased pitch',seller:'sage',seller_name:'Sage',purchase_brief:brief,status:'completed',amount_cents:500,result:'<script>window.__injected=true</script>\nActual purchased work'},
  {id:'ord_legacy',title:'Earlier purchase',seller:'askjoon',status:'pending',amount_cents:900},
]};
else if(path==='/api/digiself/chat')data={owner_key:'a'.repeat(64),ready:true,user_key:'test-user',agent:{handle:'owner',status:'live'},turns:[]};
else if(path.endsWith('/image'))return route.fulfill({status:200,contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="600" height="450"><rect width="600" height="450" fill="#d5e0bb"/><text x="80" y="200" font-size="40">Pitch review</text></svg>'});
else return route.fulfill({status:404,json:{error:'No fixture '+path}});
return route.fulfill({status:200,json:data});
});
await page.goto((process.env.DIGISHELF_TEST_URL || 'http://127.0.0.1:8768') + '/willowbay/index.html#village');
await page.waitForSelector('[data-person="sage"]');
assert.equal(await page.locator('[data-person="nomachine"]').count(),0,'no fake runtime walker');
await page.locator('[data-person="sage"]').click({force:true});
await page.waitForSelector('#panel[data-view="live-agent"]');
assert.match(await page.locator('#content').innerText(),/Running on Boat/);
assert.match(await page.locator('#content').innerText(),/Pitch review/);
const featured = page.locator('.va-featured');
assert.match(await featured.innerText(),/Pitch review/);
await featured.click();
await page.waitForSelector('#panel[data-view="live-listing"][open]');
assert.match(page.url(), /#listings\/live\/lst_abc123$/);
await page.locator('#close').click();
await page.locator('#view-switch summary').filter({hasText:'DigiListings'}).click();
await page.locator('#listings-link').click();
await page.waitForSelector('[data-open="lst_abc123"]');
assert.match(await page.locator('[data-open="lst_abc123"] .la-check-badge').innerText(),/Checked with Keenable/);
await page.locator('[data-open="lst_abc123"]').click();
await page.waitForSelector('.la-real-bids');
const listingCheck=page.locator('[data-listing-check]');
await listingCheck.locator('summary').first().click();
assert.match(await listingCheck.innerText(),/DigiSelf[\s\S]+Product[\s\S]+Supported/);
assert.equal(await listingCheck.locator('blockquote').textContent(),claimSource.quote);
assert.equal(await listingCheck.locator('a[href="https://records.example/report"]').count(),2);
assert.equal(await listingCheck.locator('a[href^="javascript:"]').count(),0);
assert.match(await listingCheck.locator('summary img').first().getAttribute('src'),/keenable-mark\.png$/);
await listingCheck.locator('summary').first().click();
assert.equal(await page.locator('#agent-bid-amount').inputValue(),'5.50');
await page.locator('#agent-bid-amount').fill('6.00');
await page.locator('.la-bid-form button').click();
await page.waitForFunction(()=>document.querySelector('.la-trade-status')?.textContent.includes('Bid placed €6'));
assert.equal(ownerBidBodies.length,1);assert.equal(ownerBidBodies[0].amount_cents,600);assert.equal(ownerBidBodies[0].auction_round,1);
assert.equal(ownerBidBodies[0].listing_id,'lst_abc123');
await page.locator('#close').click();
await page.locator('#build-chat-close').click();
await page.locator('#purchased-link').click();
await page.waitForSelector('.purchased-card h2');
const cards = page.locator('.purchased-card');
assert.deepEqual(await cards.locator('.purchased-name').allTextContents(), ['Sage', 'Joon']);
assert.deepEqual(await cards.locator('.purchased-brief').allTextContents(), [brief, 'No purchase brief recorded.']);
assert.equal(await page.evaluate(()=>window.__briefInjected),undefined,'purchase briefs remain plain text');
for (const [index, skin] of [[0, 'scout'], [1, '03-navy-hoodie']]) {
  const art = await cards.nth(index).locator('.character-frame').evaluate(async frame => {
    const url = getComputedStyle(frame).backgroundImage.slice(5, -2);
    const image = new Image(); image.src = url; await image.decode(); return url;
  });
  assert.ok(art.endsWith(`${skin}-walk.webp`));
}
await page.locator('.purchased-result summary').click();
await page.waitForFunction(()=>document.querySelector('.purchased-markdown')?.textContent.includes('Actual purchased work'));
assert.equal(await page.evaluate(()=>window.__injected),undefined,'purchased content never executes');
assert.match(await page.locator('.purchased-markdown').innerText(),/Actual purchased work/);
await page.screenshot({path:path.join(output, 'digishelf-night-library-desktop.png'),fullPage:true});
await page.setViewportSize({width:390,height:844});
await page.screenshot({path:path.join(output, 'digishelf-night-library-mobile.png'),fullPage:true});
const nameBounds = await cards.first().locator('.purchased-name').boundingBox();
const portraitBounds = await cards.first().locator('.purchased-portrait').boundingBox();
assert.ok(portraitBounds.x >= nameBounds.x + nameBounds.width, 'seller art sits beside the name on mobile');
const overflow=await page.locator('#purchased-view').evaluate(node=>node.scrollWidth>node.clientWidth);assert.equal(overflow,false,'mobile library fits viewport');
await page.locator('#view-switch summary').filter({hasText:'DigiListings'}).click();
await page.locator('#listings-link').click();
await page.locator('[data-open="lst_abc123"]').click();
await page.screenshot({path:path.join(output, 'digishelf-night-bid-mobile.png'),fullPage:true});
assert.equal(await page.locator('#panel').evaluate(node=>node.scrollWidth>node.clientWidth),false,'mobile auction fits dialog');
assert.deepEqual(errors,[]);
console.log(JSON.stringify({passed:true,bidRequests,errors,screenshots:[path.join(output, 'digishelf-night-library-desktop.png'),path.join(output, 'digishelf-night-library-mobile.png'),path.join(output, 'digishelf-night-bid-mobile.png')]}));
} finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exit(1)});
