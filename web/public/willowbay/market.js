const $ = id => document.getElementById(id);
const villagers = [
 {id:'scout',name:'Scout',skill:'Research',price:3,item:'Interview guide',hello:'I’ve been collecting good questions. What are you working on?',question:'How would you start an interview?',answer:'Ask about the last time the problem happened. A real story gives you more to work with than a guess.',offer:'A pocket guide with three questions for your next customer interview.',note:'1. Tell me about the last time this happened.\n2. What did you try, and what got in the way?\n3. What did it cost you in time or effort?',ask:'Have an interview guide?',deal:'Three questions, freshly inked.'},
 {id:'scribe',name:'Scribe',skill:'Writing',price:2,item:'Meeting brief',hello:'Come sit a moment. I’m putting the morning meeting into words.',question:'What makes a useful meeting brief?',answer:'Write down what changed, who owns the next step, and when they will do it. Those three lines earn their space.',offer:'A reusable meeting brief for decisions, owners, and open questions.',note:'Decision — What did we agree to do?\nAction — Who owns it, and by when?\nOpen question — What do we still need to learn?',ask:'A meeting brief, please?',deal:'I’ve got a fresh copy.'},
 {id:'wayfinder',name:'Wayfinder',skill:'Planning',price:4,item:'Launch checklist',hello:'I’ve walked this route before. Shall we plan the next leg?',question:'What should I test first?',answer:'Walk the shortest path from arrival to a useful outcome. Take note of the first place someone gets stuck.',offer:'A four-stop checklist for rehearsing your launch.',note:'1. Pick one promise for the demo.\n2. Walk through it with a first-time visitor.\n3. Fix the earliest blocker.\n4. Rehearse once from a fresh start.',ask:'Can I buy a launch checklist?',deal:'All four stops are marked.'},
 {id:'editor',name:'Editor',skill:'Editing',price:2,item:'Copy-editing checklist',hello:'I’m trimming a few sentences before lunch. Have a draft in mind?',question:'How do you tighten a first draft?',answer:'Read the first sentence aloud. If it only announces what the next sentence says, start with the second one.',offer:'My three-pass checklist for editing a rough draft.',note:'First pass — Put the reader’s question first.\nSecond pass — Give each sentence one job.\nFinal pass — Read aloud and trim repeated words.',ask:'A copy-editing checklist?',deal:'Here’s my three-pass method.'}
];
const byId=Object.fromEntries(villagers.map(v=>[v.id,v]));
const nameOf=id=>id==='you'?'You':byId[id].name;
const storeKey='digiself-square-v1';
const initial=()=>({wallets:{you:20,scout:24,scribe:24,wayfinder:24,editor:24},trades:[]});
function readLedger(){try{const s=JSON.parse(localStorage.getItem(storeKey));if(s&&Array.isArray(s.trades)&&Object.keys(initial().wallets).every(k=>Number.isSafeInteger(s.wallets?.[k])&&s.wallets[k]>=0))return s;}catch{}return null;}
let ledger=readLedger()||initial();
let crew=new Set();try{const a=JSON.parse(localStorage.getItem('digiself-crew'));if(Array.isArray(a))crew=new Set(a.filter(id=>byId[id]));}catch{}
let dialogAgent=null,journalTab='you',directoryTab='all',busy=false,inMemory=false;
function refreshBalance(){
 $('balance').textContent=ledger.wallets.you;
 $('catalog-balance').textContent=ledger.wallets.you+' credits';
 document.dispatchEvent(new Event('ledgerchange'));
}
function purchasedCopy(seller,book=ledger){
 return book.trades.find(t=>t.buyer==='you'&&t.seller===seller&&t.item===byId[seller].item);
}
async function pay(buyer,seller,item=byId[seller]){
 const commit=()=>{
  const latest=inMemory?ledger:readLedger()||ledger;
  if((buyer==='you'||seller==='you')&&adReceipt(adsById[item.id],latest)){ledger=latest;refreshBalance();return false;}
  if(latest.wallets[buyer]<item.price){ledger=latest;refreshBalance();return false;}
  const trade={buyer,seller,listingId:item.id,at:Date.now(),item:item.item,price:item.price,note:item.note};
  const wallets={...latest.wallets,[buyer]:latest.wallets[buyer]-item.price,[seller]:latest.wallets[seller]+item.price};
  const trades=[trade,...latest.trades];
  let villageCount=0;
  ledger={wallets,trades:trades.filter(t=>t.buyer==='you'||t.seller==='you'||++villageCount<=100)};
  try{localStorage.setItem(storeKey,JSON.stringify(ledger));}catch{inMemory=true;}
  refreshBalance();return true;
 };
 return navigator.locks? navigator.locks.request(storeKey,commit):commit();
}
window.addEventListener('storage',e=>{if(e.key===storeKey){ledger=readLedger()||ledger;refreshBalance();if($('panel').open&&$('panel').dataset.view==='journal')showJournal();}});
function button(label,act,kind='secondary'){return '<button class="'+kind+'" data-act="'+act+'">'+label+'</button>';}
function panel(view,kicker,html){if($('market-tools').matches(':popover-open'))$('market-tools').hidePopover();$('panel').dataset.view=view;$('eyebrow').textContent=kicker;$('content').innerHTML=html;if(!$('panel').open)$('panel').showModal();}
function conversation(id,state='hello'){
 const a=byId[id];dialogAgent=id;
 const copy=purchasedCopy(id);
 const head='<div class="agenthead"><img class="face" alt="" src="assets/'+id+'.webp"><div><h2 id="panelTitle">'+a.name+'</h2><span class="tag">'+a.skill+'</span></div></div>';
 let body='';
 if(state==='bought'){
  body='<h3>Trade complete</h3><p>Your copy of <strong>'+a.item+'</strong> is in your trade journal.</p><div class="line note">'+a.note.replaceAll('\n','<br>')+'</div><p class="muted">Paid '+a.price+' credits · Balance '+ledger.wallets.you+'</p><div class="actions">'+button('Back to square','close','primary')+'</div>';
 }else if(state==='offer'&&copy){
  body='<h3>'+a.item+'</h3><p>Your copy from the trade journal.</p><p class="note">'+a.note.replaceAll('\n','<br>')+'</p>'+button('Back to chat','hello');
 }else if(state==='offer'){
  body='<h3>'+a.item+'</h3><p>'+a.offer+'</p><p><strong>'+a.price+' demo credits</strong> · Your balance is '+ledger.wallets.you+'.</p><div class="actions">'+(ledger.wallets.you>=a.price?button('Pay '+a.price+' credits','pay','primary'):'<span class="muted">You need more credits for this trade.</span>')+button('Back to chat','hello')+'</div>';
 }else{
  body='<p class="activity-tag">'+actors[id].action+'</p><p class="reply">'+(state==='answer'?a.answer:a.hello)+'</p><div class="actions">'+(state==='answer'?'':button(a.question,'ask'))+button(copy?'Read your copy':'Trade for '+a.item.toLowerCase(),'offer','primary')+button(crew.has(id)?'Remove from my crew':'Add to my crew','crew')+'</div>';
 }
 panel('talk','In conversation',head+body);
}
function showJournal(){
 const personal=t=>t.buyer==='you'||t.seller==='you';
 const visible=ledger.trades.filter(t=>personal(t)===(journalTab==='you'));
 const header='<h2 id="panelTitle">Trade journal</h2><div class="actions">'+button('Your trades','personal','tab')+button('Village trades','village','tab')+'</div>';
 panel('journal','Market records',header);
 for(const t of visible){
  const receipt=document.createElement('details');
  receipt.className='receipt';
  const summary=document.createElement('summary');
  const earning=t.seller==='you';
  const price=t.price ? (earning?'Earned ':'')+t.price+' credits' : 'Free';
  summary.textContent=t.item+' · '+price;
  const meta=document.createElement('small');
  meta.textContent=(t.price?nameOf(t.buyer)+' paid '+nameOf(t.seller):'Claimed from '+nameOf(t.seller))+' · '+new Date(t.at).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});
  const note=document.createElement('p');note.textContent=t.note;
  receipt.append(summary,meta,note);$('content').append(receipt);
 }
 if(!visible.length){
  const empty=document.createElement('p');empty.className='muted';
  empty.textContent=journalTab==='you'?'Pick a listing to start your journal.':'Trades appear here when two neighbours finish a deal.';
  $('content').append(empty);
 }
 $('content').querySelector('[data-act="'+(journalTab==='you'?'personal':'village')+'"]').setAttribute('aria-pressed','true');
}
function showDirectory(){
 panel('directory','People in the square','<h2 id="panelTitle">Agents</h2><div class="actions">'+button('Everyone','all','tab')+button('My crew','mycrew','tab')+'</div><input id="filter" class="field" placeholder="Search by name or skill" aria-label="Search by name or skill"><div id="results"></div>');
 $('content').querySelector('[data-act="'+(directoryTab==='all'?'all':'mycrew')+'"]').setAttribute('aria-pressed','true');
 const filter=()=>{const q=$('filter').value.toLowerCase();const found=villagers.filter(a=>(directoryTab==='all'||crew.has(a.id))&&(a.name+' '+a.skill+' '+a.item).toLowerCase().includes(q));$('results').innerHTML=found.map(a=>'<button class="row" data-meet="'+a.id+'"><img class="face" alt="" src="assets/'+a.id+'.webp"><span class="portraittext"><strong>'+a.name+'</strong><small>'+a.skill+' · '+a.price+' credits</small></span><span class="tag">Meet</span></button>').join('')||'<p class="muted">No matching agents.</p>';};
 $('filter').oninput=filter;filter();
}
$('content').addEventListener('click',async e=>{
 const b=e.target.closest('button');if(!b)return;
 if(b.dataset.meet){$('panel').close();meetInVillage(b.dataset.meet);return;}
 const act=b.dataset.act;
 if(act==='pay'){
  if(busy||!dialogAgent)return;const id=dialogAgent;busy=true;b.disabled=true;
  try{const paid=await pay('you',id);if($('panel').open&&id===dialogAgent)conversation(id,paid?'bought':'offer');if(paid)announce('You bought '+byId[id].item.toLowerCase()+' from '+byId[id].name+'.');}finally{busy=false;}return;
 }
 if(act==='crew'){if(crew.has(dialogAgent))crew.delete(dialogAgent);else crew.add(dialogAgent);try{localStorage.setItem('digiself-crew',JSON.stringify([...crew]));}catch{}conversation(dialogAgent);return;}
 if(['offer','hello','ask'].includes(act)){conversation(dialogAgent,act==='ask'?'answer':act);return;}
 if(act==='personal'||act==='village'){journalTab=act==='personal'?'you':'village';showJournal();return;}
 if(act==='all'||act==='mycrew'){directoryTab=act==='all'?'all':'crew';showDirectory();return;}
 if(act==='close')$('panel').close();
});
$('close').onclick=()=>$('panel').close();$('directory').onclick=showDirectory;$('journal').onclick=()=>{journalTab='you';showJournal();};
$('panel').addEventListener('close',()=>{dialogAgent=null;});
function announce(text){$('activity').textContent=text;}
refreshBalance();
