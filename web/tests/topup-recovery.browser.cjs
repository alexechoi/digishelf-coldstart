/* eslint-disable @typescript-eslint/no-require-imports -- Actual React payment component, isolated loopback fixture and fake server actions. */
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const esbuild=require('esbuild'),http=require('node:http'),path=require('node:path'),assert=require('node:assert/strict');
(async()=>{
 const bundle=await esbuild.build({stdin:{contents:`import React from 'react';import{createRoot}from'react-dom/client';import{TopUp}from'./src/app/agent/topup';const root=createRoot(document.getElementById('root'));window.__checks=[];window.__starts=[];window.__mount=(owner,handle='own-agent',key=owner)=>root.render(<TopUp key={key} accountId={owner} handle={handle} stats={null}/>);window.__mount('owner-one');`,resolveDir:path.resolve(__dirname,'..'),loader:'tsx'},bundle:true,write:false,format:'iife',jsx:'automatic',plugins:[{name:'fixture',setup(build){
  build.onResolve({filter:/topup-actions$/},()=>({path:'actions',namespace:'fixture'}));
  build.onResolve({filter:/^next\/navigation$/},()=>({path:'router',namespace:'fixture'}));
  build.onResolve({filter:/^@\/components\/skeleton$/},()=>({path:path.resolve(__dirname,'../src/components/skeleton.tsx')}));
  build.onResolve({filter:/^@\/components\//},()=>({path:'components',namespace:'fixture'}));
  build.onResolve({filter:/^lucide-react$/},()=>({path:'icons',namespace:'fixture'}));
  build.onResolve({filter:/\.module\.css$/},()=>({path:'styles',namespace:'fixture'}));
  build.onLoad({filter:/.*/,namespace:'fixture'},({path:kind})=>({loader:'js',contents:({
   actions:`export const checkTopup=(...args)=>new Promise(resolve=>window.__checks.push({args,resolve}));export const startTopup=(...args)=>new Promise(resolve=>window.__starts.push({args,resolve}));`,
   router:`export const useRouter=()=>router;const router={refresh(){window.__refreshes=(window.__refreshes||0)+1;}};`,
   components:`export const AnalyticsBento=()=>null;`,
   icons:`export const Package=()=>null,ShoppingBag=()=>null,Wallet=()=>null;`,
   styles:`export default {};`,
  })[kind]}));
 }}]});
 const server=http.createServer((req,res)=>{
  res.setHeader('content-type',req.url==='/fixture.js'?'text/javascript':'text/html');
  res.end(req.url==='/fixture.js'?bundle.outputFiles[0].text:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><button id="outside" onclick="window.outsideClicks=(window.outsideClicks||0)+1">Continue to sessions</button><div id="root"></div><script src="/fixture.js"></script>');
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port;
 const browser=await chromium.launch({executablePath:process.env.CHROME_EXECUTABLE||undefined,headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}}),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(origin+'/?topup=return&checkout_id=ch_private1');
  await page.waitForFunction(()=>window.__checks.length===1);
  await page.evaluate(()=>window.__checks[0].resolve({topup:{checkout_id:'ch_private1',handle:'own-agent',purpose:'budget',amount_cents:1000,status:'refunded'}}));
  await page.getByText('Payment refunded.',{exact:true}).waitFor();
  assert.doesNotMatch(await page.locator('#root').innerText(),/added to/);
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('digishelf:topup:owner-one:own-agent')),null);
  // Hold a response belonging to the former verified account while the same
  // handle is rendered under a new account. No late private value may appear.
  await page.evaluate(()=>{sessionStorage.setItem('digishelf:topup:owner-one:own-agent','ch_oldheld1');window.__mount('owner-one','own-agent','new-run');});
  await page.waitForFunction(()=>window.__checks.length===2);
  await page.evaluate(()=>{sessionStorage.setItem('digishelf:topup:owner-two:own-agent','ch_newheld1');window.__mount('owner-two');});
  await page.waitForFunction(()=>window.__checks.length===3);
  assert.deepEqual(await page.evaluate(()=>window.__checks[2].args),['ch_newheld1','owner-two','own-agent']);
  await page.evaluate(()=>window.__checks[1].resolve({topup:{handle:'own-agent',amount_cents:999999,status:'credited',purpose:'budget'}}));
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.doesNotMatch(await page.locator('#root').innerText(),/9999|added to/);
  await page.evaluate(()=>window.__checks[2].resolve({topup:{handle:'own-agent',amount_cents:1000,status:'payment_review',purpose:'order',unallocated_cents:600}}));
  await page.getByText('Payment needs review. €6.00 remains with Creem.',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Recheck payment',exact:true}).click();
  await page.waitForFunction(()=>window.__checks.length===4);
  assert.deepEqual(await page.evaluate(()=>window.__checks[3].args),['ch_newheld1','owner-two','own-agent']);
  assert.equal(await page.evaluate(()=>window.__starts.length),0,'status recovery never creates a checkout');
  await page.evaluate(()=>window.__checks[3].resolve({topup:{handle:'own-agent',amount_cents:1000,status:'expired',purpose:'budget'}}));
  await page.getByText('Checkout expired. No payment confirmed.',{exact:true}).waitFor();
  const outside=page.locator('#outside');
  const bounds=await outside.boundingBox();
  await page.getByRole('button',{name:'€10',exact:true}).click();
  await page.waitForFunction(()=>window.__starts.length===1);
  const opening=page.getByRole('dialog',{name:'Opening checkout'});
  await opening.getByText('€10 top-up via Creem',{exact:true}).waitFor();
  await opening.getByRole('status',{name:'Loading checkout'}).waitFor({state:'attached'});
  assert.equal(await page.locator('#root button').filter({hasText:'€5'}).isDisabled(),true);
  await page.mouse.click(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
  await page.keyboard.press('Escape');
  assert.equal(await opening.isVisible(),true,'the page stays locked while checkout is opening');
  assert.equal(await page.evaluate(()=>window.outsideClicks||0),0);
  assert.equal(await page.evaluate(()=>window.__starts.length),1);
  await page.evaluate(()=>window.__starts[0].resolve({error:'Creem is temporarily unavailable.'}));
  await opening.waitFor({state:'hidden'});
  assert.equal(await page.getByRole('alert').innerText(),'Creem is temporarily unavailable.');
  await outside.click();
  assert.equal(await page.evaluate(()=>window.outsideClicks),1);

  // A checkout initiation response from a disposed account cannot set an error,
  // store a reference or redirect the newly signed-in account.
  await page.getByRole('button',{name:'€10',exact:true}).click();
  await page.waitForFunction(()=>window.__starts.length===2);
  assert.equal(await page.evaluate(()=>window.__starts[1].args[3]===window.__starts[0].args[3]),true);
  await page.evaluate(()=>window.__mount('owner-three','another-agent'));
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await opening.waitFor({state:'hidden'});
  await page.evaluate(()=>window.__starts[1].resolve({url:'https://creem.io/test/checkout/SHOULD_NOT_NAVIGATE',checkoutId:'ch_stale01'}));
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(new URL(page.url()).origin,origin);
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('digishelf:topup:owner-two:own-agent')),null);
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('digishelf:topup:owner-three:another-agent')),null);
  assert.doesNotMatch(await page.locator('#root').innerText(),/Payment needs review|expired|added to/);
  assert.equal(await page.evaluate(()=>window.__refreshes||0),0);
  // Actual browser SecurityError from denied sessionStorage must not strand the
  // return URL or lose a same-run manual recheck reference.
  const denied=await browser.newPage({viewport:{width:390,height:844}});
  denied.on('pageerror',error=>errors.push(error.message));
  await denied.addInitScript(()=>Object.defineProperty(window,'sessionStorage',{get(){throw new DOMException('Storage denied','SecurityError');}}));
  await denied.goto(origin+'/?topup=return&checkout_id=ch_denied01');
  await denied.waitForFunction(()=>window.__checks.length===1);
  assert.equal(await denied.evaluate(()=>{try{sessionStorage.getItem('probe');return false;}catch(error){return error.name==='SecurityError';}}),true);
  await denied.evaluate(()=>window.__checks[0].resolve({topup:{handle:'own-agent',amount_cents:1000,status:'payment_review',purpose:'order',unallocated_cents:600}}));
  await denied.getByText('Payment needs review. €6.00 remains with Creem.',{exact:true}).waitFor();
  await denied.getByRole('button',{name:'Recheck payment',exact:true}).click();
  await denied.waitForFunction(()=>window.__checks.length===2);
  assert.deepEqual(await denied.evaluate(()=>window.__checks[1].args),['ch_denied01','owner-one','own-agent']);
  await denied.evaluate(()=>window.__checks[1].resolve({topup:{handle:'own-agent',amount_cents:1000,status:'refunded',purpose:'budget'}}));
  await denied.getByText('Payment refunded.',{exact:true}).waitFor();
  assert.equal(await denied.evaluate(()=>window.__starts.length),0);

  // Keep the original document in place to inspect the UI after the redirect starts.
  await page.evaluate(()=>{
   window.navigation.addEventListener('navigate',event=>{
    if(new URL(event.destination.url).pathname!=='/checkout-fixture')return;
    event.preventDefault();
    window.__checkoutHandoff=true;
   });
  });
  await page.getByRole('button',{name:'€10',exact:true}).click();
  await page.waitForFunction(()=>window.__starts.length===3);
  await page.evaluate(url=>window.__starts[2].resolve({url,checkoutId:'ch_opening1'}),origin+'/checkout-fixture');
  await page.waitForFunction(()=>window.__checkoutHandoff);
  assert.equal(await opening.isVisible(),true,'the wallet stays locked during the navigation handoff');
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
  await opening.waitFor({state:'hidden'});

  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({passed:true,terminalRefund:true,reviewRemainder:true,sameCheckoutRecheck:true,accountChangeIgnored:true,checkoutLocksPage:true,errorUnlocksPage:true,staleRedirectPrevented:true,deniedStorageRecovered:true,providerRequests:0,errors}));
 }finally{await browser.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exit(1);});
