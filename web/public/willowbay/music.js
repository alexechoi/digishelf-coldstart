(() => {
  const music = document.getElementById("village-music");
  const toggle = document.getElementById("music-toggle");
  const storageKey = "willowbay-background-music";
  music.volume = .35;

  function showState() {
    const label = music.paused ? "Unmute music" : "Mute music";
    toggle.dataset.muted = String(music.paused);
    toggle.setAttribute("aria-label", label);
    toggle.title = label;
  }

  function playMusic() {
    music.play().catch(showState);
  }

  music.addEventListener("play", showState);
  music.addEventListener("pause", showState);
  toggle.addEventListener("click", () => {
    const play = music.paused;
    try {
      localStorage.setItem(storageKey, play ? "on" : "off");
    } catch {
      // The control still works if browser storage is disabled.
    }
    if (play) playMusic();
    else music.pause();
    showState();
  });
  showState();
  toggle.hidden = false;
  try {
    if (localStorage.getItem(storageKey) === "on") playMusic();
  } catch {
    // Audio waits for the button if stored preferences are unavailable.
  }
})();
