/**
 * audio-fx.js — synthesized audio cues, GSAP motion choreography and confetti.
 * No external audio assets. All sound is generated with the Web Audio API.
 */

let audioEnabled = true;
let reducedMotion = false;
let audioContext = null;

export function configureFx(settings = {}) {
  if (typeof settings.soundEnabled === 'boolean') audioEnabled = settings.soundEnabled;
  if (typeof settings.reducedMotion === 'boolean') reducedMotion = settings.reducedMotion;
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('reduced-motion', reducedMotion);
  }
}

function getContext() {
  if (!audioEnabled) return null;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (!audioContext) audioContext = new Ctx();
    return audioContext;
  } catch (_) {
    return null;
  }
}

function tone({ frequency = 440, type = 'square', duration = 0.06, gain = 0.12, delay = 0 }) {
  const ctx = getContext();
  if (!ctx) return;
  const schedule = () => {
    const start = ctx.currentTime + delay + 0.01;
    const osc = ctx.createOscillator();
    const vol = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(frequency, start);
    vol.gain.setValueAtTime(0.0001, start);
    vol.gain.exponentialRampToValueAtTime(gain, start + 0.006);
    vol.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    osc.connect(vol).connect(ctx.destination);
    osc.start(start);
    osc.stop(start + duration + 0.02);
  };
  // AudioContext starts suspended until a user gesture. Schedule AFTER the
  // resume promise settles, otherwise the first cue is silently dropped.
  if (ctx.state === 'suspended') ctx.resume().then(schedule).catch(() => {});
  else schedule();
}

/** Short tactile mechanical click on task completion. */
export function playClick() {
  tone({ frequency: 660, type: 'square', duration: 0.055, gain: 0.14 });
  tone({ frequency: 990, type: 'triangle', duration: 0.05, gain: 0.1, delay: 0.04 });
}

/** Low-frequency double pulse for discipline penalties / lockout. */
export function playBuzz() {
  tone({ frequency: 110, type: 'sawtooth', duration: 0.22, gain: 0.18 });
  tone({ frequency: 98, type: 'sawtooth', duration: 0.26, gain: 0.16, delay: 0.24 });
  tone({ frequency: 70, type: 'square', duration: 0.3, gain: 0.1, delay: 0.26 });
}

/** Ascending C5–E5–G5 arpeggio for milestones / streak rewards. */
export function playChord() {
  [523.25, 659.25, 783.99, 1046.5].forEach((frequency, index) => {
    tone({ frequency, type: 'triangle', duration: 0.3, gain: 0.13, delay: index * 0.1 });
  });
}

export function playUiTick() {
  tone({ frequency: 380, type: 'square', duration: 0.035, gain: 0.08 });
}

export function confettiBurst(options = {}) {
  if (reducedMotion || typeof window === 'undefined' || !window.confetti) return;
  window.confetti({
    particleCount: options.particleCount || 90,
    spread: options.spread || 70,
    origin: { y: options.y || 0.62, x: options.x || 0.5 },
    colors: ['#0D0D0D', '#D8FF3E', '#FF4D4D', '#5BC8FF', '#B48CFF', '#FFB020'],
    ticks: 140,
    scalar: 0.9,
    disableForReducedMotion: true
  });
}

/** Deep descending rumble + filtered noise for the annihilation sequence. */
export function playBlackhole() {
  if (!audioEnabled) return;
  const ctx = getContext();
  if (!ctx) return;
  const schedule = () => {
    const now = ctx.currentTime + 0.01;
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const vol = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(220, now);
    osc.frequency.exponentialRampToValueAtTime(22, now + 2.4);
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1800, now);
    filter.frequency.exponentialRampToValueAtTime(90, now + 2.4);
    vol.gain.setValueAtTime(0.0001, now);
    vol.gain.exponentialRampToValueAtTime(0.2, now + 0.28);
    vol.gain.exponentialRampToValueAtTime(0.0001, now + 2.6);
    osc.connect(filter).connect(vol).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 2.7);

    const buffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 2.6), ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i += 1) data[i] = (Math.random() * 2 - 1) * 0.35;
    const noise = ctx.createBufferSource();
    noise.buffer = buffer;
    const noiseFilter = ctx.createBiquadFilter();
    noiseFilter.type = 'lowpass';
    noiseFilter.frequency.setValueAtTime(900, now);
    noiseFilter.frequency.exponentialRampToValueAtTime(60, now + 2.6);
    const noiseVol = ctx.createGain();
    noiseVol.gain.setValueAtTime(0.0001, now);
    noiseVol.gain.exponentialRampToValueAtTime(0.12, now + 0.35);
    noiseVol.gain.exponentialRampToValueAtTime(0.0001, now + 2.6);
    noise.connect(noiseFilter).connect(noiseVol).connect(ctx.destination);
    noise.start(now);
    noise.stop(now + 2.7);
  };
  if (ctx.state === 'suspended') ctx.resume().then(schedule).catch(() => {});
  else schedule();
}

/** Full-screen gravitational-collapse sequence. Resolves when the void clears. */
export function blackholeEffect({ onPeak } = {}) {
  return new Promise((resolve) => {
    if (reducedMotion) {
      setTimeout(() => { if (typeof onPeak === 'function') onPeak(); resolve(); }, 120);
      return;
    }
    playBlackhole();
    const overlay = document.createElement('div');
    overlay.className = 'blackhole-overlay';

    // Pluck the REAL cards out of their real positions — no fake cutscene props.
    const selectors = [
      '.block-card', '.m-block', '.workout-card', '.exercise-m',
      '.book-card', '.book-m', '.roadmap-card', '.roadmap-m',
      '.mission', '.hero-mission'
    ];
    const sources = [];
    for (const selector of selectors) {
      document.querySelectorAll(selector).forEach((node) => {
        if (sources.length >= 40) return;
        const rect = node.getBoundingClientRect();
        if (rect.width < 24 || rect.height < 24) return;
        sources.push({ node, rect });
      });
    }

    const centerX = window.innerWidth / 2;
    const centerY = window.innerHeight / 2;
    const ghosts = [];
    let streaks = '';

    sources.forEach(({ node, rect }, index) => {
      const ghost = node.cloneNode(true);
      ghost.classList.add('bh-ghost');
      ghost.removeAttribute('id');
      ghost.querySelectorAll('[id]').forEach((child) => child.removeAttribute('id'));
      const dx = Math.round(centerX - (rect.left + rect.width / 2));
      const dy = Math.round(centerY - (rect.top + rect.height / 2));
      const delay = (index * 0.035 + Math.random() * 0.12).toFixed(2);
      const duration = (1.45 + Math.random() * 0.85).toFixed(2);
      const spin = Math.round(360 + Math.random() * 900);
      ghost.style.cssText = `position:fixed;left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px;margin:0;` +
        `--dx:${dx}px;--dy:${dy}px;--delay:${delay}s;--dur:${duration}s;` +
        `--spin:${spin}deg;--spin1:${Math.round(spin * 0.18)}deg;--spin2:${Math.round(spin * 0.62)}deg;`;

      const x = Math.round(rect.left + rect.width / 2);
      const y = Math.round(rect.top + rect.height / 2);
      const angle = Math.round(Math.atan2(dy, dx) * 180 / Math.PI);
      streaks += `<div class="bh-streak" style="--x:${x}px;--y:${y}px;--angle:${angle}deg;--delay:${delay}s;--dur:${duration}s"></div>`;

      ghosts.push({ ghost, node });
      node.style.visibility = 'hidden';
    });

    overlay.innerHTML = `
      <div class="bh-vignette"></div>
      <div class="bh-grid"></div>
      <div class="bh-starfield"></div>
      <div class="bh-ring bh-ring--outer"></div>
      <div class="bh-ring"></div>
      <div class="bh-ring bh-ring--inner"></div>
      <div class="bh-lens"></div>
      ${streaks}
      <div class="bh-core"></div>
      <div class="bh-flash"></div>
      <div class="bh-caption">GONE. ALL OF IT. EVEN THE EMBARRASSING PART.</div>`;
    ghosts.forEach(({ ghost }) => overlay.appendChild(ghost));
    document.body.appendChild(overlay);

    let peaked = false;
    const peak = () => { if (!peaked) { peaked = true; if (typeof onPeak === 'function') onPeak(); } };
    const peakTimer = setTimeout(peak, 1200);
    setTimeout(peak, 2600);
    setTimeout(() => {
      clearTimeout(peakTimer);
      ghosts.forEach(({ node }) => { if (node.isConnected) node.style.visibility = ''; });
      overlay.remove();
      resolve();
    }, 2850);
  });
}

export function staggerIn(root, selector = '[data-reveal]') {
  if (!root || reducedMotion) return;
  const nodes = Array.from(root.querySelectorAll(selector));
  if (!nodes.length) return;
  if (window.gsap) {
    window.gsap.fromTo(nodes,
      { y: 14, opacity: 0 },
      { y: 0, opacity: 1, duration: 0.28, ease: 'power3.out', stagger: 0.035, overwrite: true }
    );
  } else {
    nodes.forEach((node, index) => {
      node.animate(
        [{ transform: 'translateY(14px)', opacity: 0 }, { transform: 'translateY(0)', opacity: 1 }],
        { duration: 280, delay: index * 35, easing: 'cubic-bezier(.22,.61,.36,1)' }
      );
    });
  }
}

export function lockoutSlam(element) {
  if (!element || reducedMotion) return;
  element.classList.remove('fx-shake', 'fx-stamp');
  void element.offsetWidth;
  element.classList.add('fx-shake', 'fx-stamp');
  if (window.gsap) {
    window.gsap.fromTo(element,
      { scale: 1.08, rotate: -2 },
      { scale: 1, rotate: 0, duration: 0.32, ease: 'steps(4)', overwrite: true }
    );
  }
}

export function slideUp(element) {
  if (!element) return;
  if (reducedMotion) { element.style.transition = 'none'; return; }
  if (window.gsap) {
    window.gsap.fromTo(element, { yPercent: 100, opacity: 0 }, { yPercent: 0, opacity: 1, duration: 0.3, ease: 'power3.out' });
  }
}

/* --------------------------- rotating coach copy -------------------------- */

const QUIPS = {
  complete: [
    'Done. Even a broken clock gets lucky.',
    'Wow, you did a thing. Want a medal or a nap?',
    'Task dead. Your laziness filed a restraining order.',
    'Tiny win. Put the confetti down, loser.',
    'Finished. Your inner critic is out of breath and furious.'
  ],
  recovery: [
    'Debt paid. Cleaning your own mess is not a personality.',
    'Recovered. Look at you, fixing what you broke.',
    'Back on track. Barely. Don\'t make it weird.',
    'Recovery done. Adulthood called, you sent it to voicemail.'
  ],
  miss: [
    'Missed. Your potential just filed for divorce.',
    'Dead block. Cause of death: you.',
    'Streak gone. Hope you at least enjoyed the nothing.',
    'Failed. Spectacularly mediocre, as scheduled.',
    'You flaked. The deadline is telling everyone.'
  ],
  locked: [
    'Fun locked. Cry about it in a spreadsheet.',
    'Leisure denied. Earn it, you gremlin.',
    'No fun for you. Go think about what you did.',
    'Locked. Your couch has moved on.',
    'Access denied. Even your hobbies are disappointed.'
  ],
  unlock: [
    'Fun unlocked. Try not to waste it, again.',
    'Debt cleared. You may now be useless in peace.',
    'Leisure\'s back. Wow, a reward for basic effort.',
    'Couch open. It lowered its standards for you.',
    'Unlocked. Go rot responsibly.'
  ],
  reroute: [
    'Rearranged. Same chaos, new outfit.',
    'Rerouted. Tomorrow-you says thanks for nothing.',
    'Day reshuffled. The mess is now mobile.',
    'Priorities sorted. Your excuses got blocked.',
    'Reroute done. You\'re just moving the corpses around.'
  ],
  defer: [
    'Deferred. Tomorrow-you is sharpening a knife.',
    'Pushed back. Cowardice, now with a calendar.',
    'Later. Your favorite lie, again.',
    'Kicked to tomorrow. Future you hates your guts.'
  ],
  add: [
    'Added. Your doom has a new roommate.',
    'New block. Sleep was overrated anyway.',
    'Another task. Bold, for someone who ghosts them.',
    'Logged. You\'re not busy, you\'re just cooked.'
  ],
  delete: [
    'Deleted. Problem solved by pretending it never existed.',
    'Gone. Like your self-discipline.',
    'Wiped. Somebody else\'s problem now, congrats.',
    'Removed. Denial is a valid strategy, apparently.'
  ],
  streak: [
    'Streak alive. Don\'t get cocky, champ.',
    'Clean day. Suspicious. Who are you?',
    'Streak lives. A miracle, and a clerical error.'
  ],
  link: [
    'Linked. Now your failure has a roadmap.',
    'Tethered to the plan. Escape is no longer an option.'
  ],
  update: [
    'Updated. Still a mess, now with receipts.',
    'Saved. Nobody asked, but sure.',
    'Changed. Future you is already rolling their eyes.'
  ],
  late: [
    'Late pass granted. Momentum collected at discount, like everything else about this.',
    'You did it. Eventually. The streak noticed and looked away.',
    'Better late than never. Your ledger disagrees but signs the receipt.'
  ],
  training: [
    'Training skipped. The weights are now emotionally unavailable.',
    'You missed the gym. The dumbbells are taking it personally.',
    'Zero sets logged. Congratulations on your rest day, apparently.',
    'Your split just became a suggestion. Bold. Reckless. Familiar.',
    'Muscles left waiting. They have started charging interest.'
  ],
  set: [
    'Set logged. Your gains are still fictional.',
    'Lifted something. The iron is unimpressed.',
    'Another set. Your muscles are writing hate mail.'
  ],
  book: [
    'Book added. Your reading list is a graveyard.',
    'Queued. You\'ll read it right after you die.',
    'Another book. Buying is not reading, genius.'
  ],
  bookDone: [
    'Finished a book. Stop, you\'ll hurt yourself.',
    'Book done. Your bookmark finally got parole.',
    'Read the whole thing. Call a doctor, something\'s off.'
  ],
  milestone: [
    'Milestone hit. The roadmap is now 2% less fiction.',
    'Progress, allegedly. Don\'t frame it.',
    'Closed. One lie fewer on the plan.'
  ],
  undo: [
    'Undone. Pretending it never happened, classic.',
    'Rewound. Second chances for the unremarkable.'
  ],
  clear: [
    'Chat wiped. I still remember everything, creep.',
    'Slate cleaned. Your shame is backed up.'
  ]
};

const quipIndex = {};
export function quip(key, fallback = '') {
  const pool = QUIPS[key];
  if (!pool || !pool.length) return fallback;
  const index = quipIndex[key] || 0;
  quipIndex[key] = index + 1;
  return pool[index % pool.length];
}

export function toastQuip(key, kind = '', fallback = '') {
  toast(quip(key, fallback), kind);
}

function ensureCoachRegion() {
  let region = document.getElementById('coach-region');
  if (region) return region;
  region = document.createElement('div');
  region.id = 'coach-region';
  region.setAttribute('aria-live', 'polite');
  // Critical layout inline so the notices survive cosmetic-filter tampering
  // and stale stylesheets in privacy-hardened browsers (e.g. Brave Shields).
  region.style.cssText = 'position:fixed;bottom:18px;left:50%;transform:translateX(-50%);z-index:10000;display:flex;flex-direction:column;gap:8px;align-items:center;pointer-events:none;';
  document.body.appendChild(region);
  return region;
}

export function toast(message, kind = '') {
  const region = ensureCoachRegion();
  const node = document.createElement('div');
  node.className = `coach-notice ${kind ? `coach-notice--${kind}` : ''}`.trim();
  node.textContent = message;
  node.style.cssText = 'opacity:1;visibility:visible;';
  region.appendChild(node);
  while (region.children.length > 3) region.firstElementChild?.remove();
  const ttl = kind === 'bad' ? 6000 : 4000;
  setTimeout(() => node.remove(), ttl);
}

export function isReducedMotion() { return reducedMotion; }
