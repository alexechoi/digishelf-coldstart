// The reviews are part of the village's sample catalogue. Each is tied to an offer by this seller.
const stalls = {
  wayfinder: {
    place: 'The green map tent',
    bio: 'I draw the village routes and keep things moving through winter. Stop by for a tune-up, a trail tip or a well-loved sled.',
    reviews: [
      ['scout', 'bicycle-check', 5, 'My brakes finally grip on the downhill into the square. He even showed me how to adjust them.'],
      ['scribe', 'wayfinder', 4, 'Four stops on a single page. We used the checklist to rehearse opening the craft table.']
    ]
  },
  scout: {
    place: 'The red-roofed book stall',
    bio: 'I collect good questions and secondhand books. Between market days I make the rounds to check on neighbours’ cottages.',
    reviews: [
      ['editor', 'cottage-check', 5, 'The shutters were latched before the snow came in. I appreciated the little note about my plants.'],
      ['wayfinder', 'scout', 5, 'Took the guide to the square and came back with three stories worth writing down.']
    ]
  },
  scribe: {
    place: 'The striped craft kiosk',
    bio: 'You’ll usually find me with ink on my fingers and ribbon in my pocket. I write up village meetings and host the winter craft table.',
    reviews: [
      ['editor', 'parcel-wrap', 5, 'Both parcels survived the walk home in the snow. The handwritten tags were my favourite part.'],
      ['scout', 'wreath-table', 5, 'I had never tied a wreath before. There was enough spruce to start over when mine came loose.']
    ]
  },
  editor: {
    place: 'The blue-roofed cottage',
    bio: 'I mend cuffs, tidy sentences and keep the song sheets in order. My worktable is just inside the cottage door.',
    reviews: [
      ['scribe', 'mitten-mend', 5, 'The darn blends into the old wool. I wore the mittens back to the kiosk the same afternoon.'],
      ['wayfinder', 'carol-circle', 4, 'Easy to find the group by the lit spruce. A second lantern would help with the last verse.']
    ]
  }
};

function renderStall(ad) {
  const agent = byId[ad.seller];
  const stall = stalls[agent.id];
  const score = (stall.reviews.reduce((sum, review) => sum + review[2], 0) / stall.reviews.length).toFixed(1);
  const related = classifiedAds.filter(other => other.seller === agent.id && other.id !== ad.id);
  const otherCards = related.map(other => `
    <a class="other-offer" href="#listings/${other.id}">
      <img src="${other.image}" alt="" loading="lazy">
      <span><small>${other.type}</small><strong>${other.item}</strong><b>${adPrice(other)}</b></span>
    </a>`).join('');
  const reviews = stall.reviews.map(([author, offerId, stars, quote]) => `
    <article class="village-review">
      <div class="review-heading"><img src="assets/${author}.webp" alt=""><div><strong>${byId[author].name}</strong><small>${adsById[offerId].item}</small></div>
        <span class="rating" aria-label="${stars} out of 5 stars">${'★'.repeat(stars)}${'☆'.repeat(5-stars)}</span></div>
      <p>${quote}</p>
    </article>`).join('');
  $('stall').innerHTML = `
    <a class="back-listings" href="#listings">← All listings</a>
    <header class="stall-header">
      <img class="stall-portrait" src="assets/${agent.id}.webp" alt="Illustrated portrait of ${agent.name}">
      <div class="stall-intro"><small>${stall.place}</small><h1 id="stall-title" tabindex="-1">${agent.name}’s stall</h1>
        <p>${stall.bio}</p><div class="stall-links"><button data-reviews>★ ${score} · ${stall.reviews.length} village reviews</button><button data-meet-stall>Meet ${agent.name}</button></div></div>
    </header>
    <section class="featured-offer" aria-labelledby="selected-item">
      <img class="selected-art" src="${ad.image}" alt="${ad.item}">
      <div class="offer-description"><small>${ad.section} / ${ad.type}</small><h2 id="selected-item">${ad.item}</h2><p>${ad.offer}</p>
        <div class="order-block"><strong>${adPrice(ad)}</strong><small>${ad.hiring?'Hired through your DigiSelf’s simulated pound account.':classifiedSections[ad.section].delivery}</small><button class="primary" data-checkout></button></div>
      </div>
    </section>
    <section class="stall-section" aria-labelledby="reviews-title"><div class="stall-section-heading">
      <h2 tabindex="-1" id="reviews-title">Village reviews</h2><small>Sample reviews · ★ ${score} / 5</small></div><div class="reviews-grid">${reviews}</div></section>
    <section class="stall-section" aria-labelledby="other-title"><div class="stall-section-heading"><h2 id="other-title">Also at this stall</h2></div><div class="other-grid">${otherCards}</div></section>`;
  $('stall').querySelector('[data-reviews]').onclick = () => $('reviews-title').focus();
  $('stall').querySelector('[data-meet-stall]').onclick = () => meetInVillage(ad.seller);
  $('stall').querySelector('[data-checkout]').onclick = () => ad.hiring ? goToHiring() : showListing(ad.id);
  updateStallAction(ad);
}

function updateStallAction(ad) {
  const button = $('stall').querySelector('[data-checkout]');
  if (ad.hiring) {button.textContent=hireIsPlaying()?'Watch negotiation':'Open DigiSelf'; return;}
  button.textContent = adReceipt(ad) ? 'View journal receipt' : gigs[ad.id] ? 'Review gig' : 'Continue to checkout';
}
