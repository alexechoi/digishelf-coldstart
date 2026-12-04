/* eslint-disable @typescript-eslint/no-require-imports -- A real bidder without a Boat actor must retain face artwork through API failure/polling. */
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const http=require('node:http'),fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),esbuild=require('esbuild');
const root=path.resolve(__dirname,'../public'),art=path.join(root,'willowbay/assets');
const designs=['scout','scribe','wayfinder','editor','01-navy-blazer','02-black-blazer','03-navy-hoodie','04-white-tee','05-striped-sweater','06-black-quarter-zip','gleb','08-david'];
const handle='unmapped-bidder';let hash=0;for(const letter of handle)hash=(hash*31+letter.charCodeAt(0))>>>0;
const target=designs[hash%designs.length]+'-walk.webp';assert.notEqual(target,'scout-walk.webp');
const stamp=new Date().toISOString(),auction=()=>({round:1,base_price_cents:500,min_next_bid_cents:1000,bid_count:1,leading_bid_cents:900,leading_bidder:handle,buy_now_cents:3000,ends_at:new Date(Date.now()+90000).toISOString()});
const listing=()=>({id:'lst_unmapped01',seller:'mapped',title:'Original scoped API review',description:'Original API findings.',kind:'service',tags:[],price_cents:3000,image_status:'failed',active:true,auction:auction()});
let bundle,mode='failed',remoteReads=0,localReads=0,bidReads=0,writes=0;
const json=(res,body)=>{res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(body));};
const serve=async(req,res)=>{try{
 const route=new URL(req.url,'http://fixture').pathname;if(req.method!=='GET'){writes++;res.writeHead(405);res.end();return;}
 if(route==='/api/market/agents')return json(res,[{handle:'mapped',name:'Mapped specialist'},{handle,name:'Unmapped bidder'}]);
 if(route==='/api/village')return json(res,{observed_at:stamp,agents:[{handle:'mapped',runtime:{state:'running',health:'ok',observed_at:stamp}}]});
 if(route==='/api/market/listings')return json(res,[listing()]);
 if(route==='/api/market/listings/lst_unmapped01/bids'){bidReads++;return json(res,{auction:auction(),bids:[{id:'bid_actual',bidder:handle,amount_cents:900,status:'leading',created_at:stamp}]});}
 if(route==='/api/market/events')return json(res,[]);
 if(route==='/api/market/stats')return json(res,{agents:2,orders:{completed:0},volume_cents:0});
 if(route.startsWith('/api/'))return json(res,{});
 if(route==='/willowbay/village-art.bundle.js'){res.writeHead(200,{'content-type':'text/javascript','cache-control':'no-store'});res.end(mode==='no-helper'?'':bundle);return;}
 if(route.startsWith('/village-art/')){
  const name=route.split('/').pop();if(name===target){remoteReads++;if(mode==='stall')return;res.writeHead(503,{'cache-control':'no-store'});res.end();return;}
  const pixels=await fs.readFile(path.join(art,name));res.writeHead(200,{'content-type':'image/webp','cache-control':'public, max-age=31536000, immutable'});res.end(pixels);return;
 }
 const file=path.resolve(root,'.'+decodeURIComponent(route));if(!file.startsWith(root+path.sep))throw Error('outside');
 if(route==='/willowbay/assets/'+target)localReads++;
 const pixels=await fs.readFile(file);res.writeHead(200,{'content-type':({'.js':'text/javascript','.css':'text/css','.html':'text/html','.webp':'image/webp','.jpg':'image/jpeg','.png':'image/png','.woff2':'font/woff2'})[path.extname(file)]||'application/octet-stream','cache-control':'no-store'});res.end(pixels);
 }catch{res.writeHead(404);res.end();}};
const server=http.createServer(serve),assetServer=http.createServer(serve);
(async()=>{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));await new Promise(resolve=>assetServer.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port,assetOrigin='http://127.0.0.1:'+assetServer.address().port,assets={};
 for(const name of ['christmas-market.webp','you-sprite.webp','you-walk.webp','you-thinking.webp','scout-walk.webp','scout-thinking.webp',target]){const pixels=await fs.readFile(path.join(art,name));assets[name]=assetOrigin+'/village-art/'+crypto.createHash('sha256').update(pixels).digest('hex')+'/'+name;}
 bundle=(await esbuild.build({entryPoints:[path.resolve(__dirname,'../src/browser/village-art.js')],bundle:true,write:false,format:'iife',define:{__VILLAGE_ART__:JSON.stringify({assets})}})).outputFiles[0].text;
 const browser=await chromium.launch({executablePath:process.env.CHROME_EXECUTABLE||undefined,headless:true});
 try{
  for(const scenario of ['failed','stall','no-helper']){
   mode=scenario;remoteReads=0;localReads=0;bidReads=0;const errors=[];
   const page=await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'});page.on('pageerror',error=>errors.push(error.message));
   await page.goto(origin+'/willowbay/index.html#village',{waitUntil:'domcontentloaded'});
   await page.waitForFunction(()=>document.querySelectorAll('.person').length===2);
   assert.equal(await page.locator('[data-person="unmapped-bidder"]').count(),0,'bidder has no mapped Boat actor');
   assert.equal(remoteReads,0,'distinct bidder skin was not preloaded by another actor');
   await page.locator('#view-switch summary').filter({hasText:'DigiListings'}).click();
   await page.locator('#listings-link').click();await page.locator('[data-open="lst_unmapped01"]').click();
   const avatar=page.locator('[data-bidders] [data-agent="unmapped-bidder"] .la-trader-avatar');await avatar.waitFor();
   await page.waitForFunction(name=>document.querySelector('[data-bidders] [data-agent="unmapped-bidder"] .la-trader-avatar')?.style.getPropertyValue('--avatar-art').includes('assets/'+name),target,{timeout:13000});
   await avatar.evaluate(async node=>{const image=new Image();image.src=getComputedStyle(node).backgroundImage.match(/url\(["']?(.*?)["']?\)/)[1];await image.decode();if(image.naturalWidth!==1024)throw Error('Fallback character pixels missing');});
   assert.equal(await avatar.isVisible(),true);assert.ok(localReads>=1);
   assert.equal(remoteReads,scenario==='no-helper'?0:1,'one shared remote probe across presence/history/polling');
   const previousReads=bidReads;
   await new Promise((resolve,reject)=>{const began=Date.now();const tick=()=>bidReads>=previousReads+2?resolve():Date.now()-began>7000?reject(Error('Bid polling did not repaint history')):setTimeout(tick,20);tick();});
   assert.equal(remoteReads,scenario==='no-helper'?0:1,'repaint never retries an already failed/stalled artwork URL');
   await page.waitForFunction(name=>document.querySelectorAll('[data-avatar-art="'+name+'"]').length>=2&&[...document.querySelectorAll('[data-avatar-art="'+name+'"]')].every(node=>node.style.getPropertyValue('--avatar-art').includes('assets/')),target);
   assert.deepEqual(errors,[]);await page.close();
  }
  assert.equal(writes,0);console.log(JSON.stringify({passed:true,mappedActors:1,unmappedBidder:handle,distinctSkin:target,failedApiFallback:true,stalledApiFallback:true,sharedProbeOnce:true,pollRepaintLocal:true,noHelperFallback:true,providerRequests:0,writes}));
 }finally{await browser.close();server.closeAllConnections();assetServer.closeAllConnections();await Promise.all([new Promise(resolve=>server.close(resolve)),new Promise(resolve=>assetServer.close(resolve))]);}
})().catch(error=>{console.error(error);server.closeAllConnections();assetServer.closeAllConnections();server.close();assetServer.close();process.exit(1);});
