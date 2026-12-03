// Pound-denominated demo accounts have their own funds, spending caps and saved drafts.
const defaultBrief = 'Draft a one-page sponsorship proposal for our Helsinki AI hackathon. We expect 100 builders. Find a suitable cloud sponsor and ask for €2,000 in cloud credits for attendees.';
const accounts = {personal:'Personal', team:'Hackathon team'};
let accountId = sessionStorage.getItem('willowbay-hiring-account') || 'personal';
if (!Object.hasOwn(accounts,accountId)) accountId='personal';
const accountKey = id => 'willowbay-hiring-v1-'+id;
function readAccount(id) {
  const saved=localStorage.getItem(accountKey(id));
  return saved ? JSON.parse(saved) : {funds:id==='personal'?20:0, jobs:[]};
}
let hiringAccount=readAccount(accountId);
const latestHire=()=>hiringAccount.jobs.at(-1);
const age=job=>Math.max(0,(Date.now()-job.start)/1000);
// Lengthen the walks to the bookshop, map stall, and back without stretching the conversations.
const walkingLegs=[[.9,3,2],[11,13,5],[23,26,4]];
function hireTime(job,second) {
  if(!job.pacedWalk)return second;
  return walkingLegs.reduce((time,[begin,end,extra])=>{
    const progress=Math.max(0,Math.min(1,(second-begin)/(end-begin)));
    return time+progress*extra;
  },second);
}
const duration=job=>hireTime(job,job.budget<17?17:33);
const hireIsPlaying=()=>Boolean(latestHire()&&age(latestHire())<duration(latestHire()));
function spent(job) {
  if(job.budget<17)return 0;
  const elapsed=age(job);
  return elapsed>=hireTime(job,28)?17:elapsed>=hireTime(job,18)?5:0;
}
const available=account=>account.funds-account.jobs.reduce((sum,job)=>sum+spent(job),0);
async function changeAccount(id,change) {
  const commit=()=>{
    const fresh=readAccount(id);
    change(fresh);
    localStorage.setItem(accountKey(id),JSON.stringify(fresh));
    if(id===accountId) hiringAccount=fresh;
  };
  if(navigator.locks) await navigator.locks.request(accountKey(id),commit);
  else commit();
}
window.addEventListener('storage',e=>{
  if(e.key===accountKey(accountId)){hiringAccount=readAccount(accountId);lastCue='';}
});

function briefTerms(brief) {
  const count=Number(brief.match(/([\d,]+)\s+(?:builders|attendees|participants|students)/i)?.[1].replaceAll(',',''))||100;
  const euros=Number(brief.match(/€\s*([\d,]+)/)?.[1].replaceAll(',',''))||2000;
  const event=brief.match(/(?:our|for the|at the)\s+([^.!?\n]{1,65}?hackathon)\b/i)?.[1]||'Helsinki AI hackathon';
  const ask='€'+euros.toLocaleString('en-GB');
  const each='€'+(euros/count).toLocaleString('en-GB',{maximumFractionDigits:2});
  return {count,ask,each,event};
}
function writeProposal(job) {
  const {count,ask,each,event}=briefTerms(job.brief);
  const extra=job.brief.split(/(?<=[.!?])\s+/).filter(line=>!defaultBrief.includes(line)&&!line.includes(event)&&!/(builders|attendees|participants|students|€)/i.test(line));
  return [
    'Would Northstar Cloud give '+count+' builders '+each+' each to deploy a working prototype at our '+event+'?',
    'Dear Northstar Cloud partnerships team,',
    'We’re asking for '+ask+' in cloud credits for the '+event+'. Each team could use its builders’ credits to host a model endpoint, connect a database or keep a working demo online after the weekend.',
    'For Northstar, this puts your platform in front of '+count+' people at the moment they choose where to deploy. In return, we’ll credit Northstar at the opening and demo night, include your quick-start guide in the builder pack, and share an opt-in roundup of projects deployed on your platform.',
    ...extra,
    'Could we book a 15-minute call this week to confirm the credit codes, eligibility and a contact for teams that need deployment help?',
    'The '+event+' organizing team'
  ].join('\n\n');
}

// A cue names its listener for dialogue. A cue without a listener is a private thought. The two accepted rates stay fixed.
function negotiation(job) {
  const writerBid=Math.max(1,Math.min(11,job.budget-10));
  const researchBid=Math.max(0,Math.min(4,job.budget-17));
  const {each}=briefTerms(job.brief);
  const cues=[
    [0,'Search','Finding two specialists','you','Searching listings for a proposal writer and a cloud sponsor researcher.','2 matches'],
    [3,'Writer · round 1','Bookshop opening ask','scout','£12 for a one-page proposal. Who are we pitching, and why would they care?','Ask £12','you'],
    [6,'Writer · round 2','DigiSelf counters','you','I’ll pay you £'+writerBid+' for the draft.','Bid £'+writerBid,'scout'],
    [8,'Writer · round 3','Writer holds the price','scout','That’s too low. £12 if you bring me a sponsor and a pitch angle.','Ask £12','you'],
    [10,'Handoff','Brief pinned at the bookshop','you','Let me find a sponsor that fits.','Writer £12','scout'],
    [11,'Search','Crossing to the map stall','you','The map stall might have a match.','Writer £12'],
    [13,'Research · round 1','Map stall opening ask','wayfinder','£5 for one sponsor match and a pitch angle.','Ask £5','you'],
    [15,'Research · round 2','DigiSelf counters','you',researchBid?'Would you take £'+researchBid+' for the match?':'Can you include the research for free?','Bid £'+researchBid,'wayfinder']
  ];
  if(job.budget<17){
    cues.push([17,'Budget reached','No deal','wayfinder','I need £5. Together the two specialists need £17.','£0 spent','you']);
  }else{
    cues.push(
      [17,'Research · round 3','Researcher holds at £5','wayfinder','Too low. £5 buys the match and the pitch angle.','Ask £5','you'],
      [18,'Research · agreed','Research purchased','you','Agreed. £5 for the research.','Paid £5','wayfinder'],
      [20,'Research note','Northstar Cloud','wayfinder','Ask them to put '+each+' in credits into each builder’s hands so teams can deploy this weekend.','Paid £5','you'],
      [23,'Handoff','Taking the note to the writer','you','I’ll take Northstar’s deployment angle back to the writer.','Writer £12'],
      [26,'Writer · agreed','Writer receives the note','scout','I’ll make the per-builder credit ask the first line. £12 as agreed.','Agreed £12','you'],
      [28,'Payment','Proposal sealed','you','Here’s £12 for the finished proposal.','Paid £12','scout'],
      [30,'Delivery','Returning with your envelope','you','One proposal, addressed to Northstar Cloud.','Total £17'],
      [33,'Delivered','Your proposal is ready','you','Your Northstar proposal is ready. I spent £17.','Total £17']
    );
  }
  return cues.map(([second,...cue])=>[hireTime(job,second),...cue]);
}
const playerToken=document.createElement('span');
playerToken.className='paper-token carried';
actors.you.node.append(playerToken);
let lastCue='', previousJob=null, cues=[], lastMotion=0;
// Everyone uses the village walking paths, including bystanders clearing a stall.
function takePosition(actor,point,deadline,t,dt){
 const changed=actor.hireStop!==point;
 if(changed){
  travel(actor,point);actor.hireStop=point;
 }else if(!actor.route.length&&distance(actor.pos,point)>1){
  const open=Object.values(actors).every(other=>other===actor||distance(other.pos,point)>footClearance);
  if(open)travel(actor,point);
 }
 const speed=actor.id==='you'?playerWalkSpeed:Infinity;
 walk(actor,dt,speed,Math.max(dt,deadline-t+dt));
}
const hireSpots={
 writer:[18,54],researcher:[84,54],bookshop:[27,55],mapStall:[75,55],
 foreground:[50,80],kiosk:[38,67],cottage:[65,70]
};
function drawJourney(job,t,dt){
 const time=second=>hireTime(job,second);
 takePosition(actors.scribe,hireSpots.kiosk,time(2),t,dt);
 takePosition(actors.editor,hireSpots.cottage,time(2),t,dt);
 takePosition(actors.scout,hireSpots.writer,time(2.6),t,dt);
 takePosition(actors.wayfinder,hireSpots.researcher,time(9),t,dt);
 // Let the opening thought register before DigiSelf sets off for the bookshop.
 if(t<.9)return;
 if(t<time(11))takePosition(actors.you,hireSpots.bookshop,time(2.8),t,dt);
 else if(t<time(23))takePosition(actors.you,hireSpots.mapStall,time(12.9),t,dt);
 else if(t<time(30))takePosition(actors.you,hireSpots.bookshop,time(25.9),t,dt);
 else takePosition(actors.you,hireSpots.foreground,time(32.9),t,dt);
}
function showHireLine(cue){
 const speaker=actors[cue[3]],listener=actors[cue[6]];
 if(listener){
  if(speaker.moving||listener.moving||distance(speaker.pos,listener.pos)>19)return;
  if(speaker.bubble.hidden)sayTo(speaker,listener,cue[4]);
 }else if(speaker.bubble.hidden)bubble(speaker,cue[4],'thought');
}
function refreshHireListings() {
  const box=$('hire-listings'), playing=hireIsPlaying();
  box.hidden=!playing;
  if(playing)box.innerHTML='<strong>Hiring for your sponsorship proposal</strong><a href="#village">Watch negotiation →</a><div>'+hiringOffers.map(ad=>'<a href="#listings/'+ad.id+'">'+ad.item+' · £'+ad.price+'</a>').join('')+'</div>';
  for(const ad of hiringOffers){
    document.querySelector('[data-offer="'+ad.id+'"]')?.closest('article').classList.toggle('hired-listing',playing);
  }
}
function setHiringPlayback(playing) {
  $('pause').disabled=playing;$('speed').disabled=playing;
  $('live').textContent=playing?'Negotiation live':paused?'Paused':'Live';
}
function hireFrame(now) {
  const job=latestHire();
  if(!job){
    if(lastCue!=='idle'){
      setHiringPlayback(false);actors.scout.node.classList.remove('note-received');
      $('hire-live').hidden=true;playerToken.hidden=true;$('brief-pin').hidden=true;
      bubble(actors.you,'I need a sponsorship proposal for our hackathon.','thought');lastCue='idle';previousJob=null;
      refreshHireListings();
    }
    return false;
  }
  if(previousJob!==job.start||!lastCue){
    previousJob=job.start;cues=negotiation(job);
    if(pair)endPair();pending=null;keys.clear();
    for(const a of Object.values(actors)){halt(a);a.hireStop=null;bubble(a,'');}
  }
  const elapsed=Math.min(age(job),duration(job));
  const cue=cues.findLast(c=>c[0]<=elapsed);
  const key=accountId+'-'+job.start+'-'+cue[0];
  const playing=elapsed<duration(job);
  const holdingReply=job.budget<17&&age(job)<duration(job)+2.5;
  if(playing||holdingReply||key!==lastCue){
    drawJourney(job,elapsed,Math.max(.001,Math.min(.1,(now-lastMotion)/1000)));
    lastMotion=now;
  }
  if(key!==lastCue){
    setHiringPlayback(playing);
    for(const a of [actors.you,actors.scout,actors.wayfinder])bubble(a,'');

    $('hire-round').textContent=accounts[accountId]+' · £'+available(hiringAccount)+' in account · '+cue[1];
    $('hire-title').textContent=cue[2];$('hire-line').textContent=cue[4];
    const prior=cues[cues.indexOf(cue)-1];
    const bidding=prior&&/^(Ask|Bid) £/.test(cue[5])&&/^(Ask|Bid) £/.test(prior[5]);
    $('hire-quote').textContent=bidding?prior[5]+' → '+cue[5]:cue[5];$('hire-remaining').textContent='£'+(job.budget-spent(job))+' of £'+job.budget+' left';
    $('hire-result').hidden=playing;$('hire-result').textContent=job.budget<17?'Adjust brief & budget':'Open proposal';
    const at=second=>elapsed>=hireTime(job,second);
    $('brief-pin').hidden=!at(10)||at(26)||!playing;
    playerToken.hidden=!at(20)||job.budget<17||(at(26)&&!at(28));
    playerToken.textContent=at(28)?'Envelope':'Northstar note';
    actors.scout.node.classList.toggle('note-received',at(26)&&!at(28));
    logEvent(cue[2]+' — '+cue[4],'handoff');
    refreshHireListings();
    if(typeof currentAd!=='undefined'&&currentAd?.hiring)updateStallAction(currentAd);
    showHireLine(cue);
    lastCue=key;
  }
  if(playing||holdingReply)showHireLine(cue);
  $('hire-live').hidden=!$('listings-view').hidden;
  $('hire-progress').value=elapsed;$('hire-progress').max=duration(job);
  return playing||holdingReply;
}

function openDigiSelf(){
  if(hireIsPlaying()){openHiringAccount();return;}
  if(latestHire()&&latestHire().budget>=17){openEnvelope(latestHire());return;}
  openHiringAccount();
}
function goToHiring(){
  if(location.hash!=='#village'){history.pushState(null,'','#village');switchView();}
  if(!hireIsPlaying())openDigiSelf();
}
function openHiringAccount(){
  const job=latestHire(), active=hireIsPlaying(), balance=available(hiringAccount);
  panel('hiring','Simulated hiring account','<h2 id="panelTitle">Get a sponsorship proposal</h2>'+
    '<form id="hire-form"><div class="account-row"><label>Account<select id="hire-owner"><option value="personal">Personal</option><option value="team">Hackathon team</option></select></label><div><small>Account balance</small><strong>£'+balance+'</strong></div></div>'+
    (active?'<p>Your DigiSelf is hiring two specialists with a £'+job.budget+' cap.</p><button class="primary" type="button" id="watch-job">Watch negotiation</button>':
    '<label>Brief for your DigiSelf<textarea id="hire-brief" rows="4" maxlength="1600" required></textarea></label>'+
    '<div class="account-row"><label>Hiring budget (£)<input id="hire-budget" type="number" min="1" max="10000" step="1" required></label>'+
    '<label>Add demo funds (£)<input id="hire-fund" type="number" min="0" max="10000" step="1" value="0" required></label></div>'+
    '<p class="muted">Your agent can agree prices up to your hiring budget. Added funds stay in this account.</p>'+
    '<p role="status" id="hire-error"></p><button class="primary" type="submit">Get my proposal</button>')+'</form><div id="past-jobs"></div>');
  $('hire-owner').value=accountId;
  $('hire-owner').onchange=e=>{
    accountId=e.target.value;sessionStorage.setItem('willowbay-hiring-account',accountId);
    hiringAccount=readAccount(accountId);lastCue='';previousJob=null;
    for(const a of Object.values(actors))bubble(a,'');
    openHiringAccount();
  };
  if(active)$('watch-job').onclick=()=>{$('panel').close();goToHiring();};
  else{
    $('hire-brief').value=job?.brief||defaultBrief;
    $('hire-budget').value=job&&job.budget<17?17:20;
    $('hire-form').onsubmit=startHiring;
  }
  for(const previous of [...hiringAccount.jobs].reverse()){
    if(previous.budget<17||age(previous)<duration(previous))continue;
    const link=document.createElement('button');
    link.className='previous-proposal';link.textContent='Open Northstar proposal · '+new Date(previous.start).toLocaleString([], {month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
    link.onclick=()=>openEnvelope(previous);$('past-jobs').append(link);
  }
}
async function startHiring(event){
  event.preventDefault();
  const id=accountId,brief=$('hire-brief').value.trim(),budget=$('hire-budget').valueAsNumber,topUp=$('hire-fund').valueAsNumber;
  const error=$('hire-error'), submit=event.submitter;
  if(!brief){error.textContent='Give your DigiSelf a brief first.';return;}
  if(!Number.isInteger(budget)||budget<1||budget>10000||!Number.isInteger(topUp)||topUp<0||topUp>10000)return;
  submit.disabled=true;
  try{
    await changeAccount(id,account=>{
      const previous=account.jobs.at(-1);
      if(previous&&age(previous)<duration(previous))throw Error('This account already has a negotiation in progress.');
      if(budget>available(account)+topUp)throw Error('Add £'+(budget-available(account)-topUp)+' more in demo funds or lower the hiring budget.');
      const origins=Object.fromEntries(['you','scout','wayfinder'].map(who=>[who,[...actors[who].pos]]));
      account.funds+=topUp;
      account.jobs.push({start:Date.now(),brief,budget,origins,pacedWalk:true});
    });
    if(id!==accountId)return;
    $('panel').close();goToHiring();lastCue='';
  }catch(err){error.textContent=err.message;submit.disabled=false;}
}
function openEnvelope(job){
  const id=accountId;
  const receipt='<dl class="checkout-totals"><div><dt>Wayfinder · sponsor research</dt><dd>£5</dd></div><div><dt>Scout · proposal writing</dt><dd>£12</dd></div><div><dt>Remaining from £'+job.budget+'</dt><dd>£'+(job.budget-17)+'</dd></div></dl>';
  panel('proposal','From the bookshop · '+accounts[id]+' account','<h2 id="panelTitle">Your Northstar proposal</h2>'+
    '<label for="proposal-text">Editable draft</label><textarea id="proposal-text" rows="12"></textarea>'+
    '<details class="original-brief"><summary>Original brief & research note</summary><p id="original-brief"></p><p id="source-note"></p></details>'+
    receipt+'<div class="offer-actions"><button class="primary" id="copy-proposal">Copy proposal</button><button class="secondary" id="next-proposal">Hiring account</button></div><small id="draft-status" role="status"></small>');
  const draft=$('proposal-text'),status=$('draft-status');
  draft.value=job.draft??writeProposal(job);
  $('original-brief').textContent=job.brief;
  $('source-note').textContent='Wayfinder’s note · Northstar Cloud (fictional demo sponsor). Ask for '+briefTerms(job.brief).each+' per builder to deploy a working prototype that weekend.';
  draft.oninput=async()=>{
    const value=draft.value;
    try{await changeAccount(id,account=>{const saved=account.jobs.find(j=>j.start===job.start);saved.draft=value;});status.textContent='Saved to your demo account.';}
    catch{status.textContent='Couldn’t save this edit. Copy your draft to keep it.';}
  };
  $('copy-proposal').onclick=async()=>{
    try{await navigator.clipboard.writeText(draft.value);status.textContent='Proposal copied.';}
    catch{draft.focus();draft.select();status.textContent=document.execCommand('copy')?'Proposal copied.':'Draft selected. Use your device’s Copy command.';}
  };
  $('next-proposal').onclick=openHiringAccount;
}
$('hire-account').onclick=openHiringAccount;
$('hire-result').onclick=openDigiSelf;
