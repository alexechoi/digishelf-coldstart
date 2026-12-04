const scene=$('scene'),actors=Object.create(null);
// Foot positions in the snow-covered market illustration, measured as percentages.
const roads={
 books:[18,52],kiosk:[36,48],maps:[84,51],print:[57,47],
 westBench:[29,64],eastBench:[72,63],northPlaza:[48,53],southPlaza:[51,76],
 leftFork:[24,72],rightFork:[76,74],gate:[50,85]
};
const starts=Object.assign(Object.create(null),{you:'gate'});
const playerWalkSpeed=16;
let aspect=1.5,pending=null,playerActor=null,manualControl=true;
const keys=new Set();
new ResizeObserver(()=>{aspect=scene.clientWidth/Math.max(1,scene.clientHeight);}).observe(scene);
function ground([x,y]){
 x=Math.max(9,Math.min(91,x));
 const edge=Math.abs(x-50)/41;
 return [x,Math.min(91-10*edge,Math.max(46+7*edge,y))];
}
function paint(a){
 const [x,y]=a.pos;a.node.style.left=x+'%';a.node.style.top=y+'%';a.node.style.zIndex=Math.round(y*10);
 a.node.style.height=((a.id==='you'&&!a.owned?12:17)+(y-48)*.095)+'%';
 a.node.style.setProperty('--facing',a.facing);
 a.node.classList.toggle('walking',a.moving);
 if(a===playerActor&&manualControl&&a.moving)keepPlayerInView(a.pos);
 a.figure.style.backgroundPositionX=((a.moving?Math.floor(a.gait)%4:1)*100/3)+'%';
}
const thinkingSkins=new Set(['you','scout','scribe','wayfinder','editor']);
function syncThinkingPose(a){
 a.node.classList.toggle('thinking',a.thinkingReady&&!a.bubble.hidden&&a.bubble.dataset.kind==='thought');
}
function setActorSkin(a,skin){
 if(a.skin===skin)return;
 a.skin=skin;a.node.dataset.skin=skin;
 const figure=document.createElement('span');figure.className='figure';
 a.figure.replaceWith(figure);a.figure=figure;
 if(window.DigiVillageArt)DigiVillageArt.background(figure,'--walk-art',skin+'-walk.webp');
 else figure.style.setProperty('--walk-art','url(assets/'+skin+'-walk.webp)');
 a.node.querySelector('.thinking-pose')?.remove();a.thinkingReady=false;syncThinkingPose(a);
 if(thinkingSkins.has(skin)){
  const pose=document.createElement('img');pose.className='thinking-pose';pose.alt='';pose.draggable=false;
  pose.dataset.pose=skin+'-thinking.webp';figure.after(pose);
  if(window.DigiVillageArt)DigiVillageArt.bindImage(pose,pose.dataset.pose);else pose.src='assets/'+pose.dataset.pose;
  let decoding=false;
  const ready=async()=>{
   if(decoding)return;decoding=true;
   try{await pose.decode();if(pose.isConnected&&a.skin===skin){a.thinkingReady=!!pose.naturalWidth;syncThinkingPose(a);}}
   catch{/* Keep walking artwork if a pose cannot be decoded. */}
   finally{decoding=false;}
  };
  pose.addEventListener('load',ready);if(pose.complete&&pose.naturalWidth)void ready();
 }
 paint(a);
}
function makeActor(id,skin=id){
 const node=document.createElement('button');node.className='person';node.dataset.person=id;
 node.innerHTML='<span class="figure"></span><span class="label"></span><span class="bubble" hidden></span>';
 node.querySelector('.label').textContent=nameOf(id);node.setAttribute('aria-label','View '+nameOf(id)+' activity');
 const a={id,node,figure:node.querySelector('.figure'),bubble:node.querySelector('.bubble'),pos:[...roads[starts[id]||'gate']],route:[],moving:false,facing:1,gait:0,rest:0,thinkingReady:false,action:'Walking the village'};
 node.onclick=e=>{e.stopPropagation();if(a===playerActor)window.dispatchEvent(new CustomEvent('digishelf:open-chat'));else conversation(id);};
 $('actors').append(node);actors[id]=a;setActorSkin(a,skin);return a;
}
function stopManualWalk(){
 keys.clear();pending=null;$('target').hidden=true;
 if(playerActor&&manualControl)halt(playerActor);
}
function setPlayerActor(actor,owned,canMove){
 const old=playerActor;
 if(old===actor&&actor.owned===owned&&manualControl===canMove)return;
 stopManualWalk();
 if(old&&old!==actor){
  old.owned=false;old.node.classList.remove('player');delete old.node.dataset.owned;delete old.node.dataset.manual;
  old.node.setAttribute('aria-label','View '+nameOf(old.id)+' activity');
  old.node.removeAttribute('aria-description');old.node.removeAttribute('title');
  old.controlHint='';old.controlHintUntil=0;
 }
 playerActor=actor;manualControl=canMove;actor.owned=owned;halt(actor);
 actor.node.classList.add('player');actor.node.dataset.manual=String(canMove);
 if(owned)actor.node.dataset.owned='true';else delete actor.node.dataset.owned;
 actor.node.setAttribute('aria-label','Open your DigiSelf');
 if(old!==actor&&old?.node===document.activeElement)actor.node.focus({preventScroll:true});
}
function setAction(a,text){a.action=text;if(a!==playerActor)a.node.title=nameOf(a.id)+' · '+text;}
function travel(a,point,label){
 a.route=[ground(point)];a.detour=[];if(label)setAction(a,label);
}
function halt(a){a.route=[];a.detour=[];a.moving=false;paint(a);}
function walk(a,dt,speed,secondsLeft=null){
 if(!a.route.length){if(a.moving){a.moving=false;paint(a);}return true;}
 const obstacles=Object.values(actors).filter(other=>other!==a).map(other=>other.pos);
 if(!a.detour?.length||!clearSegment(a.pos,a.detour[0],obstacles)){
  a.detour=planWalk(a.pos,a.route[0],obstacles);
 }
 if(secondsLeft!==null){
  let remaining=0,from=a.pos;
  for(const point of a.detour){remaining+=distance(from,point);from=point;}
  speed=Math.min(speed,remaining/Math.max(dt,secondsLeft));
 }
 let budget=speed*dt,total=0;
 while(a.detour.length&&budget>0){
  const dest=a.detour[0];
  if(!clearSegment(a.pos,dest,obstacles)){a.detour=[];break;}
  const d=distance(a.pos,dest),step=Math.min(d,budget),dx=dest[0]-a.pos[0];
  if(Math.abs(dx)>.02)a.facing=Math.sign(dx);
  if(d<=budget){a.pos=dest;a.detour.shift();if(!a.detour.length)a.route.shift();}
  else a.pos=[a.pos[0]+dx*step/d,a.pos[1]+(dest[1]-a.pos[1])*step/d];
  total+=step;budget-=step;
 }
 a.moving=total>.001;a.gait+=total*.56;paint(a);
 return a.route.length===0;
}
function meetingReady(visitor,host){
 const dx=visitor.pos[0]-host.pos[0];
 if(Math.abs(dx)>=5.7&&distance(visitor.pos,host.pos)<=19)return true;
 const others=Object.values(actors).filter(a=>a!==visitor);
 const spots=ring(host.pos).filter(p=>
  Math.abs(p[0]-host.pos[0])>=5.7&&distance(p,ground(p))<.001&&
  others.every(a=>distance(p,a.pos)>=footClearance));
 spots.sort((a,b)=>distance(a,visitor.pos)-distance(b,visitor.pos));
 if(spots.length)travel(visitor,spots[0]);
 return false;
}
function faceEachOther(a,b){
 const direction=Math.sign(b.pos[0]-a.pos[0])||a.facing;
 a.facing=direction;b.facing=-direction;paint(a);paint(b);
}
function bubble(a,text,kind='speech'){
 a.listener=null;a.bubble.textContent=text;a.bubble.hidden=!text;
 a.bubble.dataset.kind=kind;
 syncThinkingPose(a);
 if(text)a.bubble.setAttribute('aria-label',(kind==='thought'?'Thinking: ':'Speaking: ')+text);
 else a.bubble.removeAttribute('aria-label');
}
function sayTo(speaker,listener,text){
 faceEachOther(speaker,listener);
 bubble(speaker,text);
 speaker.listener=listener;
}
function clearDepartedSpeech(){
 for(const a of Object.values(actors)){
  const b=a.listener;
  if(b&&(!b.node.isConnected||a.moving||b.moving||distance(a.pos,b.pos)>19||a.facing!==Math.sign(b.pos[0]-a.pos[0])||b.facing!==-a.facing))bubble(a,'');
 }
}
function logEvent(text,kind='work'){
 const li=document.createElement('li');li.textContent=text;li.dataset.kind=kind;$('wire').prepend(li);
 while($('wire').children.length>24)$('wire').lastElementChild.remove();
}
function busyWithPlayer(id){return pending===id||($('panel').open&&dialogAgent===id);}
function approach(id){
 if(!manualControl||!byId[id]||!actors[id]||actors[id]===playerActor)return;
 pending=id;keys.clear();const a=actors[id];a.moving=false;paint(a);
 const side=a.pos[0]<18?1:a.pos[0]>82?-1:Math.sign(playerActor.pos[0]-a.pos[0])||1;
 const stop=ground([a.pos[0]+side*8.5,a.pos[1]+.5]);
 travel(playerActor,stop);$('target').hidden=true;announce('Walking over to '+byId[id].name+'…');
}
function explainPausedControl(){
 if(!playerActor?.controlHint)return;
 playerActor.controlHintUntil=Date.now()+2500;
 announce(playerActor.node.getAttribute('aria-description'));
}
scene.addEventListener('click',e=>{
 if(e.target.closest('button'))return;
 if(!manualControl){explainPausedControl();return;}
 pending=null;keys.clear();scene.focus({preventScroll:true});
 const r=scene.getBoundingClientRect(),p=ground([(e.clientX-r.left)*100/r.width,(e.clientY-r.top)*100/r.height]);
 travel(playerActor,p);const t=$('target');t.style.left=p[0]+'%';t.style.top=p[1]+'%';t.hidden=false;
});
const directions={w:[0,-1],arrowup:[0,-1],s:[0,1],arrowdown:[0,1],a:[-1,0],arrowleft:[-1,0],d:[1,0],arrowright:[1,0]};
const mapFocused=()=>document.activeElement===document.body||scene.contains(document.activeElement);
document.addEventListener('keydown',e=>{
 if(!mapFocused()||!$('listings-view').hidden||!($('purchased-view')?.hidden??true)||$('panel').open||$('market-tools').matches(':popover-open')||e.isComposing||e.altKey||e.ctrlKey||e.metaKey)return;
 const k=e.key.toLowerCase();
 if(!manualControl){if(directions[k]){e.preventDefault();if(!e.repeat)explainPausedControl();}return;}
 if(directions[k]){e.preventDefault();pending=null;keys.add(k);$('target').hidden=true;}
 if(k==='e'&&!e.repeat){
  const closest=villagers.map(v=>actors[v.id]).filter(a=>a&&a!==playerActor)
   .sort((a,b)=>distance(a.pos,playerActor.pos)-distance(b.pos,playerActor.pos))[0];
  if(closest)conversation(closest.id);
 }
});
document.addEventListener('keyup',e=>{
 if(keys.delete(e.key.toLowerCase())&&!keys.size&&manualControl)halt(playerActor);
});
document.addEventListener('focusin',()=>{if(!mapFocused())stopManualWalk();});
document.addEventListener('willowbayviewchange',stopManualWalk);
document.addEventListener('visibilitychange',()=>{if(document.hidden)stopManualWalk();});
window.addEventListener('blur',stopManualWalk);
function playerTick(dt){
 const a=playerActor;if(!manualControl||!a)return;
 if(keys.size){let x=0,y=0;for(const k of keys){x+=directions[k][0];y+=directions[k][1];}
  travel(a,[a.pos[0]+x*3/aspect,a.pos[1]+y*3]);}
 if(walk(a,dt,playerWalkSpeed)){
  $('target').hidden=true;if(pending){const id=pending;if(!actors[id]){pending=null;return;}if(!meetingReady(a,actors[id]))return;pending=null;halt(a);faceEachOther(a,actors[id]);conversation(id);announce('You met '+nameOf(id)+'.');}
 }
}
function marketTick() { /* Verified roster behaviour is installed by live-village. */ }
setPlayerActor(makeActor('you'),false,true);

const camera=$('camera');
function keepPlayerInView([x,y]){
 const px=scene.clientWidth*x/100,py=scene.clientHeight*y/100;
 const marginX=camera.clientWidth*.17,marginY=camera.clientHeight*.2;
 camera.scrollLeft=Math.max(px-camera.clientWidth+marginX,Math.min(camera.scrollLeft,px-marginX));
 camera.scrollTop=Math.max(py-camera.clientHeight+marginY,Math.min(camera.scrollTop,py-marginY));
}
new ResizeObserver(()=>{
 camera.scrollLeft=(scene.clientWidth-camera.clientWidth)/2;
 camera.scrollTop=(scene.clientHeight-camera.clientHeight)*.45;
}).observe(camera);
const fullscreen=$('fullscreen');
if(document.fullscreenEnabled){
 fullscreen.hidden=false;
 fullscreen.onclick=async()=>{
  try{
   if(document.fullscreenElement)await document.exitFullscreen();
   else await document.documentElement.requestFullscreen();
   $('market-tools').hidePopover();
  }catch{fullscreen.hidden=true;}
 };
 document.addEventListener('fullscreenchange',()=>{fullscreen.textContent=document.fullscreenElement?'Exit full screen':'Full screen';});
}

// Presentation animation never creates trades or changes account balances.
let lastFrame=performance.now();
function villageFrame(now){
 const dt=Math.min(.09,(now-lastFrame)/1000);lastFrame=now;
 if(!document.hidden){
  marketTick(dt);
  if(!$('panel').open&&$('listings-view').hidden&&($('purchased-view')?.hidden??true))playerTick(dt);else keys.clear();
  clearDepartedSpeech();
 }
 requestAnimationFrame(villageFrame);
}
requestAnimationFrame(villageFrame);
