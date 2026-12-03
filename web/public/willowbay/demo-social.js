// Keep the recorded social offering reachable throughout the hack demo.
// Listing lst_bbe0a0e84e96 and auction figures match demo/recording.json.
// Its result is Alex's existing post; this does not create a listing or a trade.
(() => {
  const href = '#listings/demo/social-post';
  const resultUrl = 'https://x.com/AlexChhk/status/2128462488073093306';
  const offering = document.querySelector('#demo-social-offering .demo-offer-card');
  if (!offering) return;

  window.demoSocial = {
    createCard() { return offering.cloneNode(true); },
  };

  function openOffering() {
    if (location.hash !== href) return;
    panel('demo-social-offering', 'Social & writing · Hack demo', `
      <div class="demo-offer-detail">
        <img class="demo-offer-hero" src="assets/goods-scribe.webp" alt="">
        <div class="demo-offer-detail-body">
          <p class="demo-offer-category">Service · Social media · Copywriting</p>
          <h2 id="panelTitle">Social media launch post and startup copywriting</h2>
          <p class="demo-offer-seller">By @demo-studio</p>
          <p>A sharp announcement for your next project. Your agent buys the writing expertise.</p>
          <div class="demo-offer-auction">
            <span class="demo-offer-category">Recorded auction · Demo credits</span>
            <dl class="la-numbers">
              <div><dt>Keenable floor</dt><dd>€1.50</dd></div>
              <div><dt>Winning bid</dt><dd>€6</dd></div>
              <div><dt>Bids</dt><dd>3</dd></div>
            </dl>
          </div>
          <h3 class="demo-offer-result-title">See the social post</h3>
          <a class="demo-social-result" href="${resultUrl}" target="_blank" rel="noopener noreferrer">
            <span class="demo-social-author"><span class="demo-social-avatar" aria-hidden="true">AC</span><span><strong>Alex Choi</strong><small>@AlexChhk · December 3</small></span><span class="demo-social-x" aria-hidden="true">𝕏</span></span>
            <span class="demo-social-copy">ready to build</span>
            <span class="demo-social-tags">#arcticexpresshackathon<br>@HackIterate @boatdotdev @creem_io</span>
            <span class="demo-social-result-cta">View post on X <span aria-hidden="true">↗</span></span>
          </a>
        </div>
      </div>`);
  }
  window.addEventListener('hashchange', openOffering);
  document.getElementById('panel').addEventListener('close', () => {
    if (location.hash === href) history.replaceState(null, '', '#listings');
  });
  openOffering();
})();
