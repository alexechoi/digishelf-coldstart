/* eslint-disable @typescript-eslint/no-require-imports -- Actual React payment controls with held local actions; provider network blocked. */
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const esbuild=require('esbuild'),http=require('node:http'),path=require('node:path'),assert=require('node:assert/strict');
(async()=>{
 const bundle=await esbuild.build({stdin:{contents:`import React from'react';import{createRoot}from'react-dom/client';import{PaymentControls}from'./src/app/agent/payment-controls';const root=createRoot(document.getElementById('root'));window.__requests=[];window.fetch=(url,options)=>new Promise(resolve=>window.__requests.push({url,options,resolve:(body,status=200)=>resolve(new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}}))}));window.__mount=(owner,handle='own-agent',key=owner)=>root.render(<PaymentControls key={key} accountId={owner} handle={handle}/>);window.__mount('owner-one');`,resolveDir:path.resolve(__dirname,'..'),loader:'tsx'},bundle:true,write:false,format:'iife',jsx:'automatic',plugins:[{name:'fixture',setup(build){
  build.onResolve({filter:/^@\/components\/skeleton$/},()=>({path:'skeleton',namespace:'fixture'}));
  build.onResolve({filter:/\.module\.css$/},()=>({path:'styles',namespace:'fixture'}));
  build.onLoad({filter:/.*/,namespace:'fixture'},({path:kind})=>({loader:'js',contents:kind==='styles'?'export default {};':'export const Skeleton=()=>null;'}));
 }}]});
 const server=http.createServer((req,res)=>{res.setHeader('content-type',req.url==='/fixture.js'?'text/javascript':'text/html');res.end(req.url==='/fixture.js'?bundle.outputFiles[0].text:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script src="/fixture.js"></script>');});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port;
 const browser=await chromium.launch({executablePath:process.env.CHROME_EXECUTABLE||undefined,headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}}),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(origin);
  await page.waitForFunction(()=>window.__requests.length===1);
  await page.evaluate(()=>window.__requests[0].resolve({handle:'own-agent',enabled:true,mode:'test',authorizations:[{id:'auth_old',state:'active',max_charge_cents:12300,total_limit_cents:40000,spent_cents:0,expires_at:'2027-01-01'}],payments:[]}));
  await page.getByText('€123.00 per charge · €400.00 total',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Save card with Creem · €5.00',exact:true}).click();
  await page.waitForFunction(()=>window.__requests.length===2);
  assert.equal(await page.evaluate(()=>JSON.parse(window.__requests[1].options.body).action),'setup');
  assert.equal(await page.evaluate(()=>window.__requests[1].options.headers['X-DigiShelf-Account']),'owner-one');
  assert.equal(await page.evaluate(()=>window.__requests[1].options.headers['X-DigiShelf-Handle']),'own-agent');
  await page.evaluate(()=>window.__mount('owner-two','other-agent'));
  await page.waitForFunction(()=>window.__requests.length===3);
  assert.equal(await page.evaluate(()=>window.__requests[1].options.signal.aborted),true);
  assert.equal(await page.evaluate(()=>window.__requests[2].options.headers['X-DigiShelf-Account']),'owner-two');
  await page.evaluate(()=>window.__requests[2].resolve({handle:'other-agent',enabled:false,mode:'test',authorizations:[],payments:[]}));
  await page.getByText('Card charges aren’t enabled here. You can fund your agent and approve individual purchases through Creem.',{exact:true}).waitFor();
  assert.doesNotMatch(await page.locator('#root').innerText(),/123\.00|400\.00/);
  await page.evaluate(()=>window.__requests[1].resolve({checkout_url:'https://creem.io/test/checkout/SHOULD_NOT_NAVIGATE'}));
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(new URL(page.url()).origin,origin,'a stale old-account setup response must not redirect');
  // The account prop is itself a boundary even if a future caller forgets key.
  await page.evaluate(()=>window.__mount('owner-three','third-agent','owner-two'));
  await page.waitForFunction(()=>window.__requests.length===4);
  assert.doesNotMatch(await page.locator('#root').innerText(),/123\.00|400\.00|Card charges aren’t enabled/);
  // Hold old settings and then replace account again. A late successful GET and
  // late response cannot restore old settings.
  await page.evaluate(()=>window.__mount('owner-four','fourth-agent'));
  await page.waitForFunction(()=>window.__requests.length===5);
  await page.evaluate(()=>window.__requests[3].resolve({handle:'third-agent',enabled:true,mode:'test',authorizations:[{id:'auth_third',state:'active',max_charge_cents:33300,total_limit_cents:50000,spent_cents:0,expires_at:'2027-01-01'}],payments:[]}));
  await page.evaluate(()=>window.__requests[4].resolve({handle:'fourth-agent',enabled:false,mode:'test',authorizations:[],payments:[]}));
  await page.getByText('Card charges aren’t enabled here. You can fund your agent and approve individual purchases through Creem.',{exact:true}).waitFor();
  assert.doesNotMatch(await page.locator('#root').innerText(),/333\.00|123\.00/);
  // An old action's catch/finally cannot replace the new account's message or
  // enable its controls while its own action remains pending.
  await page.evaluate(()=>window.__mount('owner-five','fifth-agent'));
  await page.waitForFunction(()=>window.__requests.length===6);
  await page.evaluate(()=>window.__requests[5].resolve({handle:'fifth-agent',enabled:true,mode:'test',authorizations:[],payments:[]}));
  await page.getByRole('button',{name:'Save card with Creem · €5.00',exact:true}).click();
  await page.waitForFunction(()=>window.__requests.length===7);
  await page.evaluate(()=>window.__mount('owner-six','sixth-agent'));
  await page.waitForFunction(()=>window.__requests.length===8);
  await page.evaluate(()=>window.__requests[7].resolve({handle:'sixth-agent',enabled:true,mode:'test',authorizations:[],payments:[]}));
  await page.getByRole('button',{name:'Save card with Creem · €5.00',exact:true}).click();
  await page.waitForFunction(()=>window.__requests.length===9);
  await page.evaluate(()=>window.__requests[6].resolve({error:'Old private action failed'},503));
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(await page.getByRole('button',{name:'Save card with Creem · €5.00',exact:true}).isDisabled(),true);
  assert.doesNotMatch(await page.locator('#root').innerText(),/Old private/);
  await page.evaluate(()=>window.__requests[8].resolve({error:'Current payment unavailable'},503));
  await page.getByRole('alert').filter({hasText:'Current payment unavailable'}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Save card with Creem · €5.00',exact:true}).isDisabled(),false);
  // Another tab can replace auth cookies while this component stays mounted.
  // Focus must reauthenticate even after actions, and mismatch clears old state.
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await page.waitForFunction(()=>window.__requests.length===10);
  await page.evaluate(()=>window.__requests[9].resolve({error:'Your account changed. Refresh payments.'},409));
  await page.getByRole('alert').filter({hasText:'Your account changed'}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Save card with Creem · €5.00',exact:true}).count(),0);
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await page.waitForFunction(()=>window.__requests.length===11);
  await page.evaluate(()=>window.__requests[10].resolve({handle:'sixth-agent',enabled:true,mode:'test',authorizations:[],payments:[]}));
  await page.getByRole('button',{name:'Save card with Creem · €5.00',exact:true}).click();
  await page.waitForFunction(()=>window.__requests.length===12);
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'));});
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(await page.getByRole('button',{name:'Save card with Creem · €5.00',exact:true}).count(),0);
  assert.equal(await page.evaluate(()=>window.__requests[11].options.signal.aborted),true);
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:false});document.dispatchEvent(new Event('visibilitychange'));});
  await page.waitForFunction(()=>window.__requests.length===13);
  await page.evaluate(()=>window.__requests[12].resolve({error:'Your account changed. Refresh payments.'},409));
  await page.getByRole('alert').filter({hasText:'Your account changed'}).waitFor();
  await page.evaluate(()=>window.__requests[11].resolve({checkout_url:'https://creem.io/test/checkout/SHOULD_NOT_NAVIGATE'}));
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(new URL(page.url()).origin,origin);
  // Without a focus/visibility event, setup still performs one final expected-
  // owner GET before navigation. A changed-cookie 409 cannot redirect or retain grants.
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await page.waitForFunction(()=>window.__requests.length===14);
  await page.evaluate(()=>window.__requests[13].resolve({handle:'sixth-agent',enabled:true,mode:'test',authorizations:[],payments:[]}));
  await page.getByRole('button',{name:'Save card with Creem · €5.00',exact:true}).click();
  await page.waitForFunction(()=>window.__requests.length===15);
  await page.evaluate(()=>window.__requests[14].resolve({checkout_url:'https://creem.io/test/checkout/SHOULD_NOT_NAVIGATE'}));
  await page.waitForFunction(()=>window.__requests.length===16);
  assert.equal(await page.evaluate(()=>window.__requests[15].options.method),'GET');
  assert.equal(await page.evaluate(()=>window.__requests[15].options.headers['X-DigiShelf-Account']),'owner-six');
  await page.evaluate(()=>window.__requests[15].resolve({error:'Your account changed. Refresh payments.'},409));
  await page.getByRole('alert').filter({hasText:'Your account changed'}).waitFor();
  assert.equal(new URL(page.url()).origin,origin);
  assert.equal(await page.getByRole('button',{name:'Save card with Creem · €5.00',exact:true}).count(),0);
  // Dispose private values before bfcache entry; restoration must reverify and
  // no previous restoration GET may repopulate them after a second pagehide.
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await page.waitForFunction(()=>window.__requests.length===17);
  await page.evaluate(()=>window.__requests[16].resolve({handle:'sixth-agent',enabled:true,mode:'test',authorizations:[{id:'auth_six',state:'active',max_charge_cents:77700,total_limit_cents:90000,spent_cents:0,expires_at:'2027-01-01'}],payments:[]}));
  await page.getByText('€777.00 per charge · €900.00 total',{exact:true}).waitFor();
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})));
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.doesNotMatch(await page.locator('#root').innerText(),/777\.00/);
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
  await page.waitForFunction(()=>window.__requests.length===18);
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})));
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
  await page.waitForFunction(()=>window.__requests.length===19);
  await page.evaluate(()=>window.__requests[18].resolve({error:'Your account changed. Refresh payments.'},409));
  await page.getByRole('alert').filter({hasText:'Your account changed'}).waitFor();
  await page.evaluate(()=>window.__requests[17].resolve({handle:'sixth-agent',enabled:true,mode:'test',authorizations:[{id:'auth_late',state:'active',max_charge_cents:88800,total_limit_cents:90000,spent_cents:0,expires_at:'2027-01-01'}],payments:[]}));
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.doesNotMatch(await page.locator('#root').innerText(),/777\.00|888\.00/);
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({passed:true,oldSetupRedirectIgnored:true,privateSettingsCleared:true,unkeyedPropChangeGuarded:true,lateSettingsIgnored:true,oldErrorAndFinallyIgnored:true,crossTabMismatchCleared:true,busyVisibilityFenced:true,preRedirectReauthenticated:true,bfcacheReverified:true,providerRequests:0,errors}));
 }finally{await browser.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exit(1);});
