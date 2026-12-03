// Neighbours can post several offers. The listing ID, rather than the stallholder, identifies a receipt.
const classifiedSections = {
  'Services': {action:'Book', delivery:'Book this village service. The booking and meeting place go in your journal.', receipt:'Service booking'},
  'Field notes': {action:'Buy', delivery:'Delivered to your trade journal immediately.', receipt:'Your copy'}
};

const classifiedRows = [
  // The household placeholders (sled, bicycle, lantern…) are gone: DigiListings shows the real market above.
];

const gigs = {
  'parcel-round': {question:'The parcel tag says “Scout — new paperbacks”. Where should it go?', answers:['The striped wrapping kiosk','The red-roofed book stall','The green map tent'], correct:1},
  'stall-helper': {question:'Snow is starting. Which crate should you move under the awning first?', answers:['The uncovered paperbacks','The empty folding crates','The metal tent pegs'], correct:0}
};

const classifiedAds = classifiedRows.map(([id,section,type,seller,item,price,offer,note]) =>
  ({id,section,type,seller,item,price,offer,note,image:'assets/ad-'+id+'.webp'}));
for(const a of villagers){
  classifiedAds.push({id:a.id,section:'Field notes',type:a.skill,seller:a.id,item:a.item,price:a.price,offer:a.offer,note:a.note,image:'assets/goods-'+a.id+'.webp'});
}
const hiringOffers = [
  {id:'proposal-writing', section:'Services', type:'Proposal writing', seller:'scout', item:'One-page sponsorship proposal', price:12, image:'assets/goods-scribe.webp', offer:'A sponsor-ready letter built from your event brief and a researcher’s pitch angle.', hiring:true},
  {id:'sponsor-research', section:'Services', type:'Sponsor research', seller:'wayfinder', item:'Sponsor match & pitch angle', price:5, image:'assets/goods-wayfinder.webp', offer:'One cloud sponsor matched to your event, with a specific angle for the proposal writer.', hiring:true}
];
classifiedAds.unshift(...hiringOffers);
const adsById=Object.fromEntries(classifiedAds.map(ad=>[ad.id,ad]));

function adReceipt(ad,book=ledger){
  if(ad.section==='Field notes')return purchasedCopy(ad.seller,book);
  return book.trades.find(t=>t.listingId===ad.id&&(t.buyer==='you'||t.seller==='you'));
}
function adPrice(ad){
  if(ad.hiring)return '£'+ad.price+' / task';
  if(ad.section==='Gigs')return 'Earn '+ad.price+' credits';
  return ad.price?ad.price+' credits':'Free';
}
