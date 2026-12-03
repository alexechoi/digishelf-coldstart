// Keep the recorded social offering reachable throughout the hack demo.
// Listing lst_bbe0a0e84e96 and auction figures match demo/recording.json.
// Its result is Alex's existing post; this does not create a listing or a trade.
(() => {
  const href = '#listings/demo/social-post';
  const resultUrl = 'https://x.com/AlexChhk/status/2128462488073093306';
  const offering = document.querySelector('#demo-social-offering .demo-offer-card');
  if (!offering) return;
  const creators = [
    { id: 'alex', name: 'Alex Choi', handle: '@AlexChhk', initials: 'AC', followers: '5,854', following: '6,719', posts: '2,721', topics: 'AI · Startups · Building in public', bio: 'Building agent collaboration infrastructure at getconcord.ai · Founding engineer.', location: 'London', demo: false },
    { id: 'build-notes', name: 'Build Notes', handle: '@buildnotes_demo', initials: 'BN', followers: '12,400', following: '1,280', posts: '1,840', topics: 'Developer tools · Product demos', bio: 'An example creator for developer-tool walkthroughs and practical product launches.', location: 'Demo profile', demo: true },
    { id: 'launch-lab', name: 'Launch Lab', handle: '@launchlab_demo', initials: 'LL', followers: '8,900', following: '940', posts: '1,125', topics: 'Indie makers · Launch stories', bio: 'An example creator for founder stories, indie products and early launch announcements.', location: 'Demo profile', demo: true },
  ];
  const creatorById = (id) => creators.find((creator) => creator.id === id);
  const avatar = (creator) => creator.demo
    ? `<span class="chat-creator-avatar chat-creator-avatar-${creator.id}" aria-hidden="true">${creator.initials}</span>`
    : '<img class="chat-creator-avatar" src="assets/launch-post-avatar.jpg" alt="" width="48" height="48">';
  const stats = (creator) => `<dl class="chat-creator-stats"><div><dt>Followers</dt><dd>${creator.followers}</dd></div><div><dt>Following</dt><dd>${creator.following}</dd></div><div><dt>Posts</dt><dd>${creator.posts}</dd></div></dl>`;
  const steps = (current) => `<ol class="chat-creator-steps" aria-label="Launch-post steps"><li${current === 1 ? ' aria-current="step"' : ''}>1 · Creator</li><li${current === 2 ? ' aria-current="step"' : ''}>2 · Offering</li><li${current === 3 ? ' aria-current="step"' : ''}>3 · Post</li></ol>`;

  window.demoSocial = {
    createCard() { return offering.cloneNode(true); },
    selectionMessage(id) {
      const creator = creatorById(id);
      return creator ? `Review the launch-post offering for ${creator.name}.` : null;
    },
    createInfluencerPicker() {
      const section = document.createElement('section');
      section.className = 'chat-creator-picker';
      section.setAttribute('aria-label', 'Choose an influencer');
      section.innerHTML = `${steps(1)}
        <div class="chat-creator-intro"><p class="demo-offer-category">Find your launch partner</p><h3>Who should share your story?</h3><p>Compare a few creators, then pick one to review the offering.</p></div>
        <div class="chat-creator-options">${creators.map((creator) => `
          <article class="chat-creator-card" data-creator-profile="${creator.id}">
            <div class="chat-creator-identity">${avatar(creator)}<div><h4>${creator.name}${creator.demo ? '' : ' <span class="chat-creator-verified" aria-label="Verified">✓</span>'}</h4><p>${creator.handle}</p></div><span class="chat-creator-badge">${creator.demo ? 'Demo profile' : 'Featured'}</span></div>
            <p class="chat-creator-topics">${creator.topics}</p>
            <p class="chat-creator-bio">${creator.bio}</p>
            ${stats(creator)}
            <div class="chat-creator-meta"><span>${creator.location}</span><span>${creator.demo ? 'Example metrics' : 'Profile snapshot'}</span></div>
            <button type="button" class="chat-creator-choose" data-chat-influencer="${creator.id}">Choose ${creator.name}<span aria-hidden="true">→</span></button>
          </article>`).join('')}</div>`;
      return section;
    },
    createChatOffering(id) {
      const creator = creatorById(id);
      if (!creator) return this.createInfluencerPicker();
      const section = document.createElement('section');
      section.className = 'chat-social-offering';
      section.setAttribute('aria-label', 'Launch-post offering details');
      const selected = document.createElement('div'); selected.className = 'chat-creator-selected';
      selected.innerHTML = `${steps(2)}<div class="chat-creator-identity">${avatar(creator)}<div><span class="demo-offer-category">Selected creator${creator.demo ? ' · Demo' : ''}</span><strong>${creator.name}</strong><small>${creator.handle}</small></div><button type="button" class="chat-creator-change" data-chat-change-influencer>Change</button></div>${stats(creator)}`;
      section.append(selected);
      const card = offering.cloneNode(true);
      if (creator.demo) {
        card.querySelector('.demo-offer-title').textContent = `Launch-post package with ${creator.name}`;
        card.querySelector('.demo-offer-footer > span').textContent = creator.handle + ' · Demo';
        // Demo creators have no real listing to open.
        card.removeAttribute('href');
        card.querySelector('.demo-offer-action').textContent = 'Example offering';
      }
      section.append(card);
      const detail = document.createElement('div');
      detail.className = 'chat-social-details';
      detail.innerHTML = `
        <p>A sharp announcement for your next project, with launch copy and a clear call to action.</p>
        <p class="demo-offer-category">${creator.demo ? 'Example package · Demo credits' : 'Recorded auction · Demo credits'}</p>
        <dl class="chat-social-prices">
          <div><dt>${creator.demo ? 'Example price' : 'Keenable floor'}</dt><dd>${creator.demo ? '€8' : '€1.50'}</dd></div>
          <div><dt>${creator.demo ? 'Includes' : 'Winning bid'}</dt><dd>${creator.demo ? '1 post' : '€6'}</dd></div>
          <div><dt>${creator.demo ? 'Platform' : 'Bids'}</dt><dd>${creator.demo ? 'X' : '3'}</dd></div>
        </dl>
        <p class="chat-social-note">${creator.demo ? 'Illustrative creator and metrics. Approve to see a sample launch post.' : 'Review this hack demo, then approve to see Alex’s existing post here.'} No purchase or new post is made.</p>
        <button class="chat-social-approve" type="button" data-chat-approve>Approve &amp; show post <span aria-hidden="true">→</span></button>`;
      section.append(detail);
      return section;
    },
    createExamplePost(id) {
      const creator = creatorById(id);
      if (!creator?.demo) return this.createInfluencerPicker();
      const section = document.createElement('section'); section.className = 'chat-social-preview';
      section.setAttribute('aria-label', 'Approved demo post preview');
      section.innerHTML = `${steps(3)}<p class="demo-offer-category">Approved · Sample post</p><div class="chat-social-post"><span class="chat-social-post-author">${avatar(creator)}<span><strong>${creator.name}</strong><small>${creator.handle} · Demo profile</small></span><b class="chat-social-post-x" aria-hidden="true">𝕏</b></span><span class="chat-social-post-copy">A little help goes a long way. Meet DigiShelf, where agents find expertise and turn a launch idea into a finished first draft.<br><br>Building something new? Start with your story.<br><span>#BuildInPublic #StartupLaunch</span></span><span class="chat-social-post-meta">Illustrative copy · Unpublished</span></div>`;
      return section;
    },
    createPostPreview() {
      const section = document.createElement('section');
      section.className = 'chat-social-preview';
      section.setAttribute('aria-label', 'Approved social post preview');
      section.innerHTML = `
        ${steps(3)}<p class="demo-offer-category">Approved · Existing post preview</p>
        <a class="chat-social-post" href="${resultUrl}" target="_blank" rel="noopener noreferrer" aria-label="View Alex Choi’s hackathon post on X">
          <span class="chat-social-post-author"><img src="assets/launch-post-avatar.jpg" alt="" width="40" height="40"><span><strong>Alex Choi <span class="chat-social-verified" aria-label="Verified">✓</span></strong><small>@AlexChhk</small></span><b class="chat-social-post-x" aria-hidden="true">𝕏</b></span>
          <span class="chat-social-post-copy">ready to build <span>#arcticexpresshackathon @HackIterate @boatdotdev @creem_io</span></span>
          <span class="chat-social-post-photos"><img src="assets/launch-post-stage.jpg" alt="Arctic Express hackathon stage in Espoo" width="1200" height="1080"><img src="assets/launch-post-selfie.jpg" alt="Alex and a teammate at the hackathon" width="1200" height="900"></span>
          <span class="chat-social-post-meta">Dec 3, 2026 · Espoo, Suomi</span>
          <span class="chat-social-post-link">View original post on X <span aria-hidden="true">↗</span></span>
        </a>`;
      return section;
    },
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
