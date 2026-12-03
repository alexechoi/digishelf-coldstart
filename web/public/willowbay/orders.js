const orders=[
 {title:'The morning gazette',summary:'Put today’s market news into print.',tasks:[
 ['scout','Gather stall news','The book stall opens first today.'],['scribe','Write the lead','I’ll lead with the book stall.'],['wayfinder','Check the route','Past the bunting, then left.'],['editor','Proof the edition','The morning edition is ready.']],
 result:'Morning in Willowbay\n\nThe book stall opens first today. Walk left under the bunting for Scout’s interview guide, then visit the striped kiosk for Scribe’s meeting brief. Wayfinder is taking route questions at the green tent.'},
 {title:'A newcomer’s guide',summary:'Write a walking tour for a first-time visitor.',tasks:[
 ['wayfinder','Trace the walk','Start at the green tent.'],['scout','Visit the stalls','All four neighbours are here.'],['scribe','Write the guide','I’ve marked the stops in order.'],['editor','Check the directions','The visitor’s guide is ready.']],
 result:'A first walk around Willowbay\n\nStart at the green tent and ask Wayfinder for a plan. Cross to the red-roofed book stall to gather sources with Scout. Scribe can turn those notes into a brief. Finish by the blue-roofed cottage for Editor’s final pass.'},
 {title:'Market-day field notes',summary:'Make a pocket worksheet for the next village fair.',tasks:[
 ['scribe','Outline the worksheet','We need room for three answers.'],['scout','Pick the questions','Ask about the last market day.'],['editor','Tighten the wording','One question per line.'],['wayfinder','Set the next steps','The field notes are ready.']],
 result:'Market-day field notes\n\nAsk a stallholder what happened at the last fair. Record one obstacle and the workaround they tried. Read the note back for accuracy, then agree on one small change to test at the next market.'}
];
let order=null;
function worker(){return actors[order.spec.tasks[order.index][0]];}
function reserve(ids){
 if(pair&&[pair.buyer,pair.seller].some(a=>ids.includes(a.id)))endPair();
}
function renderBoard(){
 $('order-name').textContent=order.spec.title;
 $('steps').innerHTML=order.spec.tasks.map(([id,text],i)=>{
  const status=order.finished||i<order.index?'done':i===order.index?'doing':'waiting';
  return '<div class="step-row '+status+'"><span>'+text+'</span><small>'+nameOf(id)+'</small></div>';
 }).join('');
 $('read').hidden=!order.finished;
}
function startLeg(){
 const a=worker();reserve([a.id]);bubble(a,'');
 travel(a,roads[station[a.id]],order.spec.tasks[order.index][1]);
 order.phase='go';logEvent(nameOf(a.id)+' is heading to the stall to '+a.action.toLowerCase()+'.');
 renderBoard();
}
function startOrder(spec){
 if(order&&!order.finished){for(const id of order.ids){bubble(actors[id],'');halt(actors[id]);}}
 order={spec,index:0,phase:'go',finished:false,ids:[],time:0};
 logEvent('The village took on “'+spec.title+'”.','handoff');startLeg();
}
function orderTick(dt){
 const owned=new Set();if(!order||order.finished)return owned;
 const a=worker(),next=order.spec.tasks[order.index+1],b=next?actors[next[0]]:null;
 owned.add(a.id);if(order.phase==='handoff'||order.phase==='receive')owned.add(b.id);
 order.ids=[...owned];
 if([...owned].some(busyWithPlayer))return owned;
 if(order.phase==='go'){
  if(walk(a,dt,13)){halt(a);order.phase='work';order.time=2.8;bubble(a,order.spec.tasks[order.index][2],'thought');}
 }else if(order.phase==='work'){
  order.time-=dt;if(order.time>0)return owned;
  bubble(a,'');
  if(!b){order.finished=true;setAction(a,'Finished '+order.spec.title);logEvent(order.spec.title+' is ready to read.','handoff');announce(order.spec.title+' is ready on the work board.');renderBoard();return owned;}
  owned.add(b.id);reserve([a.id,b.id]);
  const meet=roads[['westBench','southPlaza','eastBench'][order.index]];
  travel(a,[meet[0]-4.5,meet[1]],'Handing work to '+nameOf(b.id));travel(b,[meet[0]+4.5,meet[1]],'Picking up work from '+nameOf(a.id));order.phase='handoff';
 }else if(order.phase==='handoff'){
  const readyA=walk(a,dt,15),readyB=walk(b,dt,15);
  if(readyA&&readyB&&meetingReady(a,b)){halt(a);halt(b);sayTo(b,a,'Got it. My turn!');logEvent(nameOf(a.id)+' handed the work to '+nameOf(b.id)+'.','handoff');order.phase='receive';order.time=1.3;}
 }else if((order.time-=dt)<=0){bubble(b,'');a.rest=.5;order.index++;startLeg();}
 return owned;
}
$('orders').onclick=()=>{
 const choices=orders.map((s,i)=>'<button class="choice" data-order="'+i+'"><strong>'+s.title+'</strong><span>'+s.summary+'</span></button>').join('');
 panel('orders','Village commissions','<h2 id="panelTitle">Choose an order</h2>'+(!order||order.finished?'':'<p class="muted">Choosing an order replaces the current one.</p>')+choices);
};
$('read').onclick=()=>panel('work','Completed commission','<h2 id="panelTitle">'+order.spec.title+'</h2><p class="work-result">'+order.spec.result+'</p>');
$('content').addEventListener('click',e=>{const b=e.target.closest('[data-order]');if(b){$('panel').close();startOrder(orders[Number(b.dataset.order)]);}});
$('order-name').textContent='Choose a village commission';
let last=performance.now();
function frame(now){
 const dt=Math.min(.09,(now-last)/1000);last=now;
 if(!document.hidden && !hireFrame(now)){
  if(!paused){const claimed=orderTick(dt*rate);marketTick(dt*rate,claimed);}
  if(!$('panel').open&&$('listings-view').hidden)playerTick(dt);else keys.clear();
 }
 clearDepartedSpeech();
 requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
