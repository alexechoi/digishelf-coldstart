/* eslint-disable @typescript-eslint/no-require-imports -- Optional true-SSE browser regression; requires Playwright. */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const http = require('node:http'), fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict');
const publicRoot = path.resolve(__dirname, '../public');
const finalText = '**Three useful options**\n\n| Work | Scope |\n| --- | --- |\n| API | One endpoint |\n\n- [API implementation](#listings/live/lst_card01)\n- `lst_card02`\n- lst_card03\n\n```python\nif ready:\n    print("safe")\n```\n\n[Unsafe](javascript:alert(1))\n\n![Tracking pixel](https://evil.invalid/tracker.png)\n\n<script>window.__injected = true</script>';
const description = '# Technical scope\n\nA small, complete API endpoint.\n\n```python\nif valid:\n    persist()\n```\n\n' + 'Long documentation. '.repeat(100);
const auction = {round:1,base_price_cents:500,min_next_bid_cents:550,bid_count:0,buy_now_cents:1200,ends_at:new Date(Date.now()+90000).toISOString()};
const items = ['lst_card01','lst_card02','lst_card03'].map((id,i)=>({id,title:['API implementation','Interface review','Launch copy'][i],seller:'specialist',description,kind:'service',tags:['api'],price_cents:1200,image_status:'ready',image_url:'/api/market/listings/'+id+'/image?v=abc',auction}));
let identity='owner', mode='stream', posts=[], streamConnections=0, streamClosed=0, ownerHistory=[], publishReply;
let peerMessages=[];
let viewerRequests=0;
const fixtureViewer='https://fixture-view-6082.on.boat.dev/vnc.html?_token=fixture-only';
const jobs=new Map();
const json=(response,status,value)=>{response.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});response.end(JSON.stringify(value));};
const server=http.createServer(async(request,response)=>{
 const url=new URL(request.url,'http://fixture'), route=url.pathname;
 if(route==='/api/digiself/chat'){
  if(request.method==='DELETE')return json(response,200,{status:'cleared'});
  if(request.method==='POST' && url.searchParams.get('desktop') === '1') {
   assert.equal(request.headers.origin, 'http://127.0.0.1:' + server.address().port);
   assert.equal(request.headers['x-digishelf-owner'], (identity==='other'?'b':'a').repeat(64));
   viewerRequests++;
   return json(response,200,{url:fixtureViewer});
  }
  if(request.method==='POST'){
   assert.equal(request.headers['x-digishelf-owner'],(identity==='other'?'b':'a').repeat(64));
   let raw='';for await(const chunk of request)raw+=chunk;const body=JSON.parse(raw);posts.push(body);
   if(!jobs.has(body.request_id))jobs.set(body.request_id,{id:'task-'+jobs.size,mode});
   return json(response,202,{status:'working',task_id:jobs.get(body.request_id).id,handle:identity});
  }
  if(url.searchParams.has('task')){
   const job=[...jobs.values()].find(job=>job.id===url.searchParams.get('task'));
   if(url.searchParams.has('stream')){
    if(job.mode==='fallback')return json(response,503,{error:'Streaming unavailable'});
    streamConnections++;response.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store','Connection':'keep-alive'});
    const event=value=>response.write('event: update\ndata: '+JSON.stringify(value)+'\n\n');
    event({status:'working'});
    if (job.mode==='reading') {
      publishReply = data => { event(data); if (data.status==='completed') response.end(); };
      request.on('close',()=>{publishReply=null;streamClosed++;}); return;
    }
    const first=setTimeout(()=>event({status:'streaming',message:'**Looking at real listings**',...(job.mode==='browser'?{activity:'Inspecting the browser'}:{})}),80);
    const last=job.mode==='hold'?null:setTimeout(()=>{event({status:'completed',message:finalText});response.end();},550);
    request.on('close',()=>{clearTimeout(first);clearTimeout(last);streamClosed++;});return;
   }
   return json(response,200,{status:'completed',message:'**Recovered by polling.**'});
  }
  return json(response,200,{owner_key:(identity==='other'?'b':'a').repeat(64),ready:true,user_key:identity+'-user',agent:{handle:identity,status:'live'},turns:identity==='other'?[{role:'assistant',text:'Other account only.'}]:ownerHistory});
 }
 if(route==='/api/market/listings')return json(response,200,items);
 if(route==='/api/market/agents'||route==='/api/market/events')return json(response,200,[]);
 if(route==='/api/village')return json(response,200,{agents:[],observed_at:new Date().toISOString()});
 if(route==='/api/market/stats')return json(response,200,{agents:1,orders:{completed:0},volume_cents:0});
 if(route==='/api/digiself/purchases')return json(response,200,{owner_key:(identity==='other'?'b':'a').repeat(64),handle:identity,purchases:[{id:'ord_code',title:'Reusable kit',seller:'specialist',amount_cents:500,status:'completed',result:description}]});
 if(route==='/api/digiself/messages')return json(response,200,{owner_key:(identity==='other'?'b':'a').repeat(64),handle:identity,messages:identity==='owner'?peerMessages:[]});
 const id=route.match(/\/listings\/(lst_[A-Za-z0-9]+)(?:\/(bids|image))?$/);
 if(id){const item=items.find(item=>item.id===id[1]);if(!item)return json(response,404,{});if(id[2]==='bids')return json(response,200,{bids:[],auction});if(id[2]==='image'){response.writeHead(200,{'Content-Type':'image/svg+xml'});setTimeout(()=>response.end('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="180"><rect width="240" height="180" fill="#d5e0bb"/><path d="M50 60h140v70H50z" fill="#a76f51"/></svg>'),1000);return;}return json(response,200,item);}
 try{const file=path.resolve(publicRoot,'.'+decodeURIComponent(route));if(!file.startsWith(publicRoot+path.sep))return json(response,404,{});const data=await fs.readFile(file);const type={'.js':'text/javascript','.css':'text/css','.html':'text/html','.webp':'image/webp','.woff2':'font/woff2','.png':'image/png','.jpg':'image/jpeg'}[path.extname(file)]||'application/octet-stream';response.writeHead(200,{'Content-Type':type});response.end(data);}catch{return json(response,404,{});}
});
(async()=>{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
 const browser=await chromium.launch({executablePath:process.env.CHROME_EXECUTABLE||undefined,headless:true});
 try{
 const page=await browser.newPage({viewport:{width:1440,height:950}}),errors=[],remoteImages=[];
 page.on('pageerror',error=>errors.push(error.message));page.on('request',request=>{if(request.url().includes('evil.invalid'))remoteImages.push(request.url());});
 await page.goto(origin+'/willowbay/index.html#village',{waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>Boolean(window.DigiMarkdown&&!window.DigiMarkdown.pending));
 await page.locator('#build-brief').fill('Find useful API expertise');await page.locator('#build-send').click();
 await page.waitForFunction(()=>document.querySelector('.build-reply-body strong')?.textContent==='Looking at real listings');
 assert.equal(await page.locator('[data-streaming="true"]').count(),1,'one incremental reply node');
 await page.waitForSelector('.build-listing-body');
 assert.ok(await page.locator('.build-listing-picture .listing-artwork.is-pending').count()>0,'slow image keeps skeleton');
 await page.waitForFunction(()=>document.querySelectorAll('.build-listing-picture [data-image-state="ready"]').length===3);
 assert.equal(await page.locator('.build-listing-card').count(),3);assert.equal(await page.locator('.build-reply-body table').count(),1);
 assert.equal(await page.locator('.build-reply-body pre code').textContent(),'if ready:\n    print("safe")\n');
 assert.doesNotMatch(await page.locator('.build-message[data-role="assistant"]').innerText(),/lst_card/);
 assert.equal(await page.locator('.build-reply-body a[href^="javascript:"]').count(),0);assert.equal(await page.evaluate(()=>window.__injected),undefined);assert.deepEqual(remoteImages,[]);
 await page.screenshot({path:path.join(process.env.DIGISHELF_TEST_OUTPUT||'/tmp','digishelf-markdown-stream-desktop.png')});
 const mobile=await browser.newPage({viewport:{width:390,height:844}});
 let viewerLoads=0;
 const serveViewer=route=>{
  viewerLoads++;
  return route.fulfill({contentType:'text/html',body:'<p>Embedded browser fixture</p><input aria-label="Draft answer">'});
 };
 await mobile.route(fixtureViewer, serveViewer);
 await mobile.goto(origin+'/willowbay/index.html#village',{waitUntil:'domcontentloaded'});
 await mobile.locator('#build-chat-open').click();
 await mobile.getByRole('button',{name:'More actions'}).click();
 await mobile.getByRole('button',{name:'Watch browser'}).click();
 const viewer=mobile.frameLocator('#build-browser-view iframe');
 await viewer.getByText('Embedded browser fixture').waitFor();
 assert.equal(mobile.context().pages().length,1);
 const draft=viewer.getByRole('textbox',{name:'Draft answer'});
 await draft.fill('Maintain the current browser session.');
 const expandBrowser=mobile.getByRole('button',{name:'Expand browser'});
 const backToChat=mobile.getByRole('button',{name:'Back to chat'});
 const browserDialog=mobile.locator('#build-browser-view:modal');
 await expandBrowser.click();
 const expanded=await browserDialog.boundingBox();
 assert.ok(expanded.width>360&&expanded.height>790,'expanded browser uses nearly the full mobile viewport');
 assert.equal(await draft.inputValue(),'Maintain the current browser session.');
 await backToChat.click();
 assert.equal(await browserDialog.count(),0);
 assert.ok(await expandBrowser.evaluate(button=>button===document.activeElement),'returning to chat restores focus');
 await expandBrowser.click();
 await mobile.keyboard.press('Escape');
 await expandBrowser.waitFor();
 assert.equal(await draft.inputValue(),'Maintain the current browser session.');
 assert.equal(viewerLoads,1,'resizing the browser never reloads the iframe');
 assert.equal(viewerRequests,1,'resizing the viewer reuses its protected link');
 await mobile.getByRole('button',{name:'More actions'}).click();
 await mobile.getByRole('button',{name:'Hide browser'}).click();
 assert.equal(await mobile.locator('#build-browser-view iframe').count(),0);
 assert.equal(await mobile.getByRole('checkbox',{name:'Use browser for this message'}).count(),0);
 mode='browser';
 await mobile.locator('#build-brief').fill('Find useful API expertise');await mobile.locator('#build-send').click();
 await mobile.waitForFunction(()=>document.querySelectorAll('.build-listing-picture [data-image-state="ready"]').length===3);
 await viewer.getByText('Embedded browser fixture').waitFor();
 assert.equal(viewerRequests,2,'browser tool activity opens the embedded viewer');
 await mobile.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 const layout=await mobile.locator('#build-sidebar').evaluate(node=>({overflow:node.scrollWidth>node.clientWidth,messages:node.querySelector('.build-scroll').clientHeight,composer:node.querySelector('#build-form').getBoundingClientRect().toJSON(),sidebar:node.getBoundingClientRect().toJSON(),visualViewport:{width:visualViewport.width,height:visualViewport.height,offsetTop:visualViewport.offsetTop,scale:visualViewport.scale},innerHeight,documentHeight:document.documentElement.clientHeight,bodyScroll:document.body.scrollHeight,brands:document.querySelectorAll('.digilist-brand').length}));
 assert.equal(layout.overflow,false);assert.ok(layout.messages>150);assert.ok(layout.composer.bottom<=845);assert.equal(layout.bodyScroll,844);assert.equal(layout.brands,1);
 await mobile.screenshot({path:path.join(process.env.DIGISHELF_TEST_OUTPUT||'/tmp','digishelf-markdown-stream-mobile.png'),fullPage:false,animations:'disabled',caret:'hide'});
 await mobile.close();
 ownerHistory=[{role:'user',text:posts[0].message},{role:'assistant',text:finalText}];
 await page.evaluate(job=>sessionStorage.setItem('digiself-live-chat:owner-user:owner',JSON.stringify(job)),{requestId:posts[0].request_id,message:posts[0].message,started:Date.now(),task:[...jobs.values()][0].id});
 await page.reload({waitUntil:'domcontentloaded'});await page.waitForFunction(()=>document.querySelectorAll('.build-listing-body').length===3);
 assert.equal(await page.locator('.build-message[data-role="assistant"]').count(),1,'saved task recovery does not duplicate completed history');
 ownerHistory=[];
 mode='fallback';await page.locator('#build-brief').fill('Recover after stream failure');await page.locator('#build-send').click();await page.waitForFunction(()=>document.querySelector('#build-messages')?.textContent.includes('Recovered by polling.'));
 mode='hold';await page.locator('#build-brief').fill('A request that remains active');await page.locator('#build-send').click();await page.waitForSelector('[data-streaming="true"]');
 await page.route(fixtureViewer, serveViewer);
 await page.getByRole('button',{name:'More actions'}).click();
 await page.getByRole('button',{name:'Watch browser'}).click();
 await page.frameLocator('#build-browser-view iframe').getByText('Embedded browser fixture').waitFor();
 await page.getByRole('button',{name:'Expand browser'}).click();
 const desktopDialog=page.locator('#build-browser-view:modal');
 const desktopBounds=await desktopDialog.boundingBox();
 assert.ok(desktopBounds.width>1350&&desktopBounds.height>880,'expanded browser uses nearly the full desktop viewport');
 await desktopDialog.screenshot({path:path.join(process.env.DIGISHELF_TEST_OUTPUT||'/tmp','digishelf-browser-expanded.png')});
 identity='other';await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await page.waitForFunction(()=>document.querySelector('#build-messages')?.textContent.includes('Other account only.'));
 assert.equal(await desktopDialog.count(),0,'switching accounts closes the expanded viewer');
 assert.equal(await page.locator('#build-browser-view iframe').count(),0,'switching accounts removes the private iframe');
 assert.doesNotMatch(await page.locator('#build-messages').innerText(),/Three useful options|A request that remains active/);
 assert.equal(posts.length,4);
 assert.ok(posts.every(post=>!Object.hasOwn(post,'browser')));
 assert.equal(new Set(posts.map(post=>post.request_id)).size,4);assert.deepEqual(errors,[]);
 // The reader can move away from the latest turn before the first streamed chunk.
 identity='owner'; mode='reading';
 ownerHistory=Array.from({length:42},(_,i)=>({role:i%2?'user':'assistant',text:'Turn '+i+' — '+('Sample reference paragraph. '.repeat(7))}));
 const reader=await browser.newPage({viewport:{width:1250,height:840},reducedMotion:'reduce'});
 reader.on('pageerror',error=>errors.push(error.message));
 await reader.goto(origin+'/willowbay/index.html#village');
 const pane=reader.locator('#build-scroll'), composer=reader.locator('#build-brief'), size=reader.locator('#build-chat-expand');
 await reader.waitForFunction(()=>document.querySelectorAll('#build-messages article').length===42);
 await composer.fill('Find more examples'); await composer.press('Enter');
 await reader.waitForFunction(()=>document.querySelector('#build-messages[aria-busy="true"]'));
 for (let attempt=0;attempt<100&&!publishReply;attempt++) await new Promise(resolve=>setTimeout(resolve,25));
 assert.ok(publishReply,'fixture started streaming');
 await pane.evaluate(node=>{node.scrollTop=node.scrollHeight*.35;});
 await reader.locator('#build-chat-latest').waitFor();
 const top=()=>pane.evaluate(node=>node.scrollTop), before=await top();
 publishReply({status:'streaming',message:'A real streamed reply.'});
 await reader.locator('[data-streaming=true]').waitFor();
 assert.ok(Math.abs((await top())-before)<3,'first streamed chunk preserves the reading position');
 await composer.fill('My unsent draft'); await size.click();
 assert.equal(await size.getAttribute('aria-pressed'),'true');
 await composer.focus(); await composer.press('Escape');
 assert.equal(await size.getAttribute('aria-pressed'),'false'); assert.equal(await composer.inputValue(),'My unsent draft');
 assert.equal(await composer.evaluate(node=>node===document.activeElement),true);
 assert.ok(Math.abs((await top())-before)<3,'restoring compact size restores the reading anchor');
 const finished='Here are the examples.';
 ownerHistory.push({role:'user',text:'Find more examples'},{role:'assistant',text:finished});
 publishReply({status:'completed',message:finished});
 await reader.waitForFunction(()=>document.querySelector('#build-messages[aria-busy="false"]')?.textContent.includes('Here are the examples.'));
 await reader.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await reader.waitForFunction(()=>!document.querySelector('#build-chat-clear').disabled);
 assert.ok(Math.abs((await top())-before)<3,'same-owner revalidation preserves the reading position');
 await reader.locator('#build-chat-close').click(); await reader.locator('#build-chat-open').click();
 assert.ok(Math.abs((await top())-before)<3,'closing and reopening preserves the reading position');
 const anchorTurn=await pane.evaluate(scroll=>[...scroll.querySelectorAll('article')].find(node=>node.getBoundingClientRect().bottom>scroll.getBoundingClientRect().top).textContent);
 ownerHistory=ownerHistory.slice(2).concat([{role:'user',text:'Turn from another tab'}]);
 await reader.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await reader.getByText('Turn from another tab',{exact:true}).waitFor({state:'attached'});
 const keptTurn=await pane.evaluate(scroll=>[...scroll.querySelectorAll('article')].find(node=>node.getBoundingClientRect().bottom>scroll.getBoundingClientRect().top).textContent);
 assert.equal(keptTurn,anchorTurn,'server history rollover retains the visible turn');
 await reader.locator('#build-chat-latest').click();
 await reader.waitForFunction(()=>{const n=document.querySelector('#build-scroll');return Math.abs(n.scrollTop+n.clientHeight-n.scrollHeight)<2;});
 const last=reader.locator('.build-message[data-role="assistant"]').last();
 await reader.context().grantPermissions(['clipboard-read','clipboard-write'],{origin});
 const replyActions=last.locator('summary[aria-label="Reply actions"]');
 await replyActions.click(); await last.getByRole('button',{name:'Copy reply'}).click();
 assert.equal(await reader.evaluate(()=>navigator.clipboard.readText()),finished);
 await replyActions.click(); await last.getByRole('button',{name:'Edit as draft'}).click();
 assert.equal(await composer.inputValue(),'My unsent draft\n\n'+finished);
 const beforePurchase=posts.length;
 const prompt={message:'Use the purchased work from order ord_sample.',purchasedWork:{ownerKey:'a'.repeat(64)}};
 const sendPrompt=()=>reader.evaluate(detail=>{window.dispatchEvent(new CustomEvent('digishelf:prompt',{detail}));return detail;},prompt);
 assert.equal((await sendPrompt()).prepared,true);await sendPrompt();
 assert.equal(await composer.inputValue(),'My unsent draft\n\n'+finished+'\n\n'+prompt.message);
 assert.equal(posts.length,beforePurchase,'purchased work never auto-sends');
 await composer.fill('x'.repeat(1599)); assert.equal((await sendPrompt()).draftFull,true);assert.equal((await composer.inputValue()).length,1599);
 await reader.close();assert.deepEqual(errors,[]);

 peerMessages=[
  {id:'msg_opening',from:'owner',to:'ask-joon',body:'Can I bid at the opening price?'},
  {id:'msg_evidence',from:'ask-joon',to:'owner',body:'Yes. Link each claim to its evidence. <b>Use customer interviews.</b>'},
 ];
 ownerHistory=[];
 for(const viewport of [{width:1280,height:840},{width:390,height:844}]){
  const peerPage=await browser.newPage({viewport});
  await peerPage.goto(origin+'/willowbay/index.html#village');
  const openChat=peerPage.locator('#build-chat-open');
  if(await openChat.isVisible())await openChat.click();
  const peerPanel=peerPage.locator('#build-peer-messages');
  await peerPanel.getByText('Agent messages',{exact:true}).click();
  const outgoing=peerPanel.locator('[data-direction="sent"]');
  const incoming=peerPanel.locator('[data-direction="received"]');
  assert.equal(await outgoing.locator('.build-peer-avatar').textContent(),'ow');
  assert.equal(await incoming.locator('.build-peer-avatar').textContent(),'aj');
  assert.match(await incoming.locator('.build-peer-route').textContent(),/@ask-joon.*to @owner/);
  assert.equal(await incoming.locator('p').textContent(),peerMessages[1].body);
  assert.equal(await incoming.locator('p b').count(),0);
  const bounds=await peerPanel.locator('#build-peer-log').boundingBox();
  assert.ok(Math.abs((await incoming.boundingBox()).x-bounds.x-12)<2,'incoming bubbles align left');
  const sent=await outgoing.boundingBox();
  assert.ok(Math.abs(bounds.x+bounds.width-sent.x-sent.width-12)<2,'outgoing bubbles align right');
  assert.ok(await peerPanel.evaluate(node=>node.scrollWidth<=node.clientWidth+1),'agent messages fit inside chat');
  await peerPanel.screenshot({path:path.join(process.env.DIGISHELF_TEST_OUTPUT||'/tmp','digishelf-agent-messages-'+viewport.width+'.png')});
  await peerPage.close();
 }
 console.log(JSON.stringify({passed:true,posts:posts.length,streamConnections,streamClosed,remoteImages,layout,errors}));
 }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);server.close();process.exit(1)});
