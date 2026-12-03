// Neighbours can post several offers. The listing ID, rather than the stallholder, identifies a receipt.
const classifiedSections = {
  'For sale': {action:'Reserve', delivery:'Reserve this village item with demo credits. Your journal keeps its pickup slip.', receipt:'Pickup slip'},
  'Services': {action:'Book', delivery:'Book this village service. The booking and meeting place go in your journal.', receipt:'Service booking'},
  'Free': {action:'Claim', delivery:'Claim this free village item. Pickup details go in your journal.', receipt:'Pickup slip'},
  'Community': {action:'Join', delivery:'Save your place. The meeting point and event details go in your journal.', receipt:'Event pass'},
  'Gigs': {action:'Start gig', delivery:'Finish the stallholder’s short task to earn demo credits.', receipt:'Completed gig'},
  'Field notes': {action:'Buy', delivery:'Delivered to your trade journal immediately.', receipt:'Your copy'}
};

const classifiedRows = [
  ['runner-sled','For sale','Sporting goods','wayfinder','Wooden runner sled',8,'Child-size beech sled with a new pull rope. A few winters on the runners.','Reserved at the green tent. Look for the runner sled with the knotted red rope.'],
  ['step-through','For sale','Bicycles','scout','Green step-through bicycle',12,'Used town bike with a front basket. Bell works and the saddle is adjustable.','Reserved at the book stall. Scout has set aside the green bicycle and its basket.'],
  ['oil-lantern','For sale','Household','editor','Brass oil lantern',5,'A small brass lantern with a clear chimney and a spare wick.','Reserved beside the blue-roofed cottage. The spare wick is packed inside the box.'],
  ['kitchen-stool','For sale','Furniture','scribe','Bentwood kitchen stool',4,'One low kitchen stool. Solid legs, with a little wear on the seat.','Reserved at the striped kiosk. Ask Scribe for the stool with the round seat.'],
  ['red-mittens','For sale','Clothing','scribe','Hand-knit wool mittens',3,'Adult medium, cranberry red. Made from the last skein of winter wool.','Reserved at the striped kiosk. Your pair is wrapped in brown paper.'],
  ['moving-boxes','Free','Packing supplies','editor','Six moving boxes',0,'Clean, flattened boxes from the book delivery. Take the whole bundle.','Claimed at the blue-roofed cottage. Collect the bundle tied with twine.'],
  ['jam-jars','Free','Kitchenware','scribe','Jam jars with lids',0,'Four empty jars, washed and ready for the next batch of preserves.','Claimed at the striped kiosk. The four matching lids are in the same crate.'],
  ['spruce-start','Free','Garden','wayfinder','Little spruce sapling',0,'A potted spruce looking for a garden after the Christmas market.','Claimed at the green tent. Pick up the sapling with the green ribbon.'],
  ['bicycle-check','Services','Cycle repair','wayfinder','Bicycle tune-up',5,'A brake and gear check at the cartographer’s stand. One village bicycle per booking.','Booking confirmed at the green tent. Bring the bicycle and tell Wayfinder what feels loose.'],
  ['parcel-wrap','Services','Gift wrapping','scribe','Gift wrapping for two parcels',2,'Paper, ribbon and handwritten tags for two small Christmas gifts.','Booking confirmed at the striped kiosk. Bring two parcels and the names for their tags.'],
  ['mitten-mend','Services','Alterations','editor','Wool mitten mending',3,'A small hole or a loose cuff, darned with a close-match wool yarn.','Booking confirmed beside the cottage. Bring the pair so Editor can match the yarn.'],
  ['cottage-check','Services','House sitting','scout','Holiday cottage check-in',4,'One village cottage visit to check the plants, shutters and post.','Booking confirmed at the book stall. Meet Scout to go over the cottage checklist.'],
  ['carol-circle','Community','Music','editor','Lantern carol singalong',0,'Meet by the lit spruce at dusk. Song sheets provided and everyone can join in.','Your place is saved at the lit spruce. Editor will bring the song sheets and handbell.'],
  ['wreath-table','Community','Classes','scribe','Wreath-making circle',2,'A spot at the craft table, with spruce tips, twine and a length of ribbon.','Your place is saved at the striped kiosk. Materials are included. Meet Scribe at the craft table.'],
  ['parcel-round','Gigs','Delivery','wayfinder','Sort the delivery round',4,'Wayfinder needs help getting a parcel of new books to the right stall.','Sorted the book delivery for Scout’s red-roofed book stall.'],
  ['stall-helper','Gigs','Market help','scout','Help pack the book stall',3,'Sort one crate before the evening snow arrives. Scout pays on completion.','Packed the paperbacks under cover at Scout’s book stall.']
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
