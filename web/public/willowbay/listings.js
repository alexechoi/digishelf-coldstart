const listingsView = $('listings-view');
const catalogGrid = $('listing-grid');
const categories = ['All', ...Object.keys(classifiedSections)];
let category = 'All';
let selectedOffer = null;
let paying = false;
let currentAd = null;
let catalogScroll = 0;

function switchView() {
  const previous = currentAd;
  const browsing = location.hash.split('/')[0] === '#listings';
  const id = location.hash.slice('#listings/'.length);
  currentAd = browsing && Object.hasOwn(adsById, id) ? adsById[id] : null;
  if (!listingsView.hidden && !$('catalog').hidden) catalogScroll = listingsView.scrollTop;
  if ($('panel').open) $('panel').close();
  if ($('market-tools').matches(':popover-open')) $('market-tools').hidePopover();
  keys.clear();
  pending = null;
  if (!hireIsPlaying()) halt(actors.you);
  $('target').hidden = true;
  $('camera').inert = browsing;
  $('camera').setAttribute('aria-hidden', String(browsing));
  listingsView.hidden = !browsing;
  for (const [id, current] of [['village-link', !browsing], ['listings-link', browsing]]) {
    if (current) $(id).setAttribute('aria-current', 'page');
    else $(id).removeAttribute('aria-current');
  }
  $('hire-live').hidden=browsing || !latestHire();
  $('catalog').hidden = Boolean(currentAd);
  $('stall').hidden = !currentAd;
  listingsView.setAttribute('aria-labelledby', currentAd ? 'stall-title' : 'listings-title');
  if (currentAd) {
    renderStall(currentAd);
    listingsView.scrollTop = 0;
    $('stall-title').focus({preventScroll:true});
  } else if (browsing) {
    renderCatalog();
    listingsView.scrollTop = catalogScroll;
    if (previous) {
      const source = catalogGrid.querySelector('[data-offer="'+previous.id+'"]');
      const stallList = source?.closest('details');
      const fallback = $('digilist-directory').querySelector('[data-stall-agent="'+previous.seller+'"]');
      (stallList?.open ? source : fallback)?.focus({preventScroll:true});
    }
  }
  document.dispatchEvent(new Event('willowbayviewchange'));
}

function meetInVillage(id) {
  if (!listingsView.hidden) {
    // Change the view synchronously so walking begins after navigation has settled.
    history.pushState(null, '', '#village');
    switchView();
  }
  approach(id);
}

function updateTypes() {
  const relevant=classifiedAds.filter(ad=>category==='All'||ad.section===category);
  const types=[...new Set(relevant.map(ad=>ad.type))].sort();
  const select=$('ad-type');
  select.replaceChildren(new Option('All categories',''),...types.map(t=>new Option(t,t)));
}

function renderCatalog() {
  const terms=$('listing-search').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const type=$('ad-type').value;
  const matches=classifiedAds.filter(ad=>{
    // The live village removes sample sellers; their hidden catalogue must not break navigation.
    if(!byId[ad.seller])return false;
    if(category!=='All'&&category!==ad.section||type&&type!==ad.type)return false;
    const searchable=[ad.item,ad.type,ad.section,ad.seller,ad.offer].join(' ').toLowerCase();
    return terms.every(t=>searchable.includes(t));
  });
  $('result-count').textContent=matches.length+' '+(matches.length===1?'listing':'listings');
  function listingCard(ad) {
    const person=byId[ad.seller], owned=adReceipt(ad);
    return '<article class="listing"><a class="listing-open" href="#listings/'+ad.id+'" data-offer="'+ad.id+'" aria-label="View '+ad.item+' by '+person.name+'">'+
      '<img class="listing-art" loading="lazy" src="'+ad.image+'" alt="">'+
      '<span class="listing-body"><span class="listing-meta">'+ad.section+' · '+ad.type+'</span>'+
      '<strong class="listing-title">'+ad.item+'</strong><span class="listing-desc">'+ad.offer+'</span>'+
      '<span class="listing-footer"><span class="listing-seller"><img src="assets/'+person.id+'.webp" alt="">'+person.name+'</span>'+
      '<span class="listing-price">'+(owned?'In your journal':adPrice(ad))+'</span></span></span></a></article>';
  }
  catalogGrid.innerHTML=Object.keys(classifiedSections).map(section=>{
    const group=matches.filter(ad=>ad.section===section);
    if(!group.length)return '';
    const heading=category==='All'?'<h2 class="catalog-section">'+section+'</h2>':'';
    return heading+group.map(listingCard).join('');
  }).join('') || '<div class="catalog-empty"><h2>No matching listings</h2><p>Try another item, category or neighbour.</p><button id="clear-listings">Clear search and filters</button></div>';
  refreshHireListings();
  for(const b of $('categories').children)b.setAttribute('aria-pressed',String(b.textContent===category));
}

function showListing(id,stage='offer') {
  const ad=adsById[id], person=byId[ad.seller], copy=adReceipt(ad);
  const section=classifiedSections[ad.section];
  const gig=gigs[id];
  const title='<h2 id="panelTitle">'+ad.item+'</h2>';
  const seller='<div class="offer-by"><img src="assets/'+person.id+'.webp" alt=""><span>'+person.name+' · '+ad.type+'</span></div>';
  let details, trade='';
  if(copy){
    details='<h3>'+section.receipt+'</h3><p class="copy-text"></p>';
  }else if(gig&&stage==='task'){
    details='<p>'+gig.question+'</p><div class="gig-answers">'+gig.answers.map((answer,i)=>'<button class="secondary" data-answer="'+i+'">'+answer+'</button>').join('')+'</div><p class="gig-feedback" role="status"></p>';
  }else{
    const balance=ledger.wallets.you;
    const remaining=gig?balance+ad.price:balance-ad.price;
    const total=gig?'Payout': 'Order total';
    details='<p class="muted">'+section.delivery+'</p><dl class="checkout-totals">'+
      '<div><dt>'+total+'</dt><dd>'+ad.price+' demo credits</dd></div>'+
      '<div><dt>Your balance</dt><dd>'+balance+' credits</dd></div>'+
      (remaining>=0?'<div><dt>After '+(gig?'completion':'checkout')+'</dt><dd>'+remaining+' credits</dd></div>':'')+'</dl>';
    const funded=ledger.wallets[gig?ad.seller:'you']>=ad.price;
    const action=section.action+(ad.price&&!gig?' for '+ad.price+' credits':'');
    trade=funded?'<button class="primary" data-listing-action="'+(gig?'start':'pay')+'">'+action+'</button>':
      '<p class="muted">'+(gig?'This stallholder is currently short of credits.':'You need '+(ad.price-ledger.wallets.you)+' more credits to check out.')+'</p>';
  }
  selectedOffer=id;
  panel('listing',copy?'Trade journal':gig?'Village gig':'Checkout',title+seller+details+
    '<div class="offer-actions">'+trade+'<button class="secondary" data-act="close">Back to stall</button></div>');
  if(copy)$('content').querySelector('.copy-text').textContent=copy.note;
}

$('categories').innerHTML=categories.map(t=>'<button type="button">'+t+'</button>').join('');
$('categories').onclick=e=>{
  const b=e.target.closest('button');
  if(b){category=b.textContent;updateTypes();renderCatalog();}
};
updateTypes();
$('ad-type').onchange=renderCatalog;
$('listing-search').oninput=renderCatalog;
$('catalog-journal').onclick=()=>{journalTab='you';showJournal();};
catalogGrid.onclick=e=>{
  if (!e.target.closest('#clear-listings')) return;
  category='All';
  $('listing-search').value='';
  updateTypes();
  renderCatalog();
  $('listing-search').focus();
};
$('content').addEventListener('click',async e=>{
  const b=e.target.closest('[data-listing-action],[data-answer]');
  if(!b||!selectedOffer)return;
  const id=selectedOffer, ad=adsById[id], action=b.dataset.listingAction;

  if(action==='start'){showListing(id,'task');return;}
  const gig=gigs[id];
  if(gig&&Number(b.dataset.answer)!==gig.correct){
    $('content').querySelector('.gig-feedback').textContent='Take another look at the task and try again.';
    return;
  }
  if(paying)return;
  paying=true;b.disabled=true;
  try {
    await pay(gig?ad.seller:'you',gig?'you':ad.seller,ad);
    if($('panel').open&&$('panel').dataset.view==='listing'&&selectedOffer===id)showListing(id);
  } finally {paying=false;}
});
document.addEventListener('ledgerchange',()=>{
  if (currentAd) {
    updateStallAction(currentAd);
  } else if (!listingsView.hidden) {
    // Preserve keyboard focus when an unrelated village trade updates the ledger.
    const ownedIds=classifiedAds.filter(ad=>adReceipt(ad)).map(ad=>ad.id).join(',');
    if(catalogGrid.dataset.owned!==ownedIds){catalogGrid.dataset.owned=ownedIds;renderCatalog();}
  }
});
$('panel').addEventListener('close',()=>{selectedOffer=null;});
window.addEventListener('hashchange',switchView);
switchView();
