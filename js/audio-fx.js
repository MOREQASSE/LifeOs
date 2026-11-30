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
export function blackholeEffect({ labels = [], onPeak } = {}) {
  const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));

  return new Promise((resolve) => {
    if (reducedMotion) {
      setTimeout(() => { if (typeof onPeak === 'function') onPeak(); resolve(); }, 120);
      return;
    }
    playBlackhole();
    const overlay = document.createElement('div');
    overlay.className = 'blackhole-overlay';

    const source = labels.length ? labels : ['EVERYTHING'];
    const kinds = ['task', 'workout', 'book', 'roadmap'];
    let items = '';
    let streaks = '';
    for (let index = 0; index < 46; index += 1) {
      const x = Math.round(Math.random() * window.innerWidth);
      const y = Math.round(Math.random() * window.innerHeight);
      const dx = Math.round(window.innerWidth / 2 - x);
      const dy = Math.round(window.innerHeight / 2 - y);
      const delay = (Math.random() * 0.9).toFixed(2);
      const duration = (1.2 + Math.random() * 1.1).toFixed(2);
      const spin = Math.round(360 + Math.random() * 1080);
      const angle = Math.round(Math.random() * 180);
      const label = source[index % source.length];
      const kind = kinds[index % kinds.length];
      items += `<div class="bh-item bh-item--${kind}" style="--x:${x}px;--y:${y}px;--dx:${dx}px;--dy:${dy}px;--delay:${delay}s;--dur:${duration}s;--spin:${spin}deg">${escape(label)}</div>`;
      if (index % 2 === 0) {
        streaks += `<div class="bh-streak" style="--x:${x}px;--y:${y}px;--angle:${angle}deg;--delay:${delay}s;--dur:${duration}s"></div>`;
      }
    }

    overlay.innerHTML = `
      <div class="bh-grid"></div>
      <div class="bh-starfield"></div>
      <div class="bh-ring bh-ring--outer"></div>
      <div class="bh-ring"></div>
      <div class="bh-ring bh-ring--inner"></div>
      <div class="bh-lens"></div>
      ${streaks}
      ${items}
      <div class="bh-core"></div>
      <div class="bh-flash"></div>
      <div class="bh-caption">GONE. ALL OF IT. EVEN THE EMBARRASSING PART.</div>`;
    document.body.appendChild(overlay);

    let peaked = false;
    const peak = () => { if (!peaked) { peaked = true; if (typeof onPeak === 'function') onPeak(); } };
    const peakTimer = setTimeout(peak, 1200);
    setTimeout(peak, 2600);
    setTimeout(() => {
      clearTimeout(peakTimer);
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
    'One block down. Your future self is briefly considering a thank-you card.',
    'Look at you, actually doing the thing. Terrifying.',
    'Task closed. Procrastination has been placed on unpaid leave.',
    'A tiny win. Don\'t let it go to your head — we\'re still deep in the trench.',
    'Completed. The voices in your head are unimpressed but noticeably quieter.'
  ],
  recovery: [
    'Recovery logged. You can go back to being mildly functional.',
    'Debt paid in sweat. Almost heroic. Almost.',
    'The recovery protocol worked. Your therapist would be proud. Or just relieved.',
    'You cleaned up your own mess. Character development, apparently.'
  ],
  miss: [
    'Well, that block is dead. Bold of you to kill your own momentum.',
    'Missed. The streak is now a rumor with no reliable witnesses.',
    'The ledger remembers. It has a deeply petty memory.',
    'Noted: you and that deadline are no longer on speaking terms.',
    'That task has left the building. It did not leave a forwarding address.'
  ],
  locked: [
    'Leisure locked. Enjoy the bitter aftertaste of your own choices.',
    'No fun for you. Consequences are just plans with better PR.',
    'The fun button has been removed. You\'ll learn to love spreadsheets.',
    'Lockdown engaged. Your couch will survive without you, probably.',
    'Reward access denied. The universe is being extremely extra today.'
  ],
  unlock: [
    'Debt cleared. Leisure unlocked — try not to squander it like last time.',
    'You bought back your fun. Congratulations on basic arithmetic.',
    'Leisure is free again. Try to make it weird.',
    'The couch accepts you back. It has been waiting. Judging. But waiting.',
    'Unlocked. You may now be a normal person for approximately one evening.'
  ],
  reroute: [
    'Schedule rearranged. Reality remains unimpressed.',
    'Rerouted. Some tasks got yeeted to tomorrow. They\'ll be waiting. They always wait.',
    'Day compressed like an overpacked suitcase. Welcome to the sequel.',
    'Priorities re-sorted. Your excuses were not invited to this meeting.',
    'Reroute complete. Tomorrow just received a gift basket of problems.'
  ],
  defer: [
    'Block deferred. Future you just got a gift basket of problems.',
    'Pushed to tomorrow. Future you is already filing a complaint.',
    'Deferred. Bold strategy: let tomorrow handle it. Tomorrow is not thrilled.',
    'That task is now a tomorrow problem. You are remarkably generous with other people\'s time.'
  ],
  add: [
    'Block injected. The noose is now nicely accessorized.',
    'New task added. Your day just got a plot twist.',
    'Another block. Because apparently sleep was optional.',
    'Logged into the matrix of doom. Nice.'
  ],
  delete: [
    'Block deleted. That\'s one Problem™ successfully ghosted.',
    'Gone. Poof. The void accepts your offering.',
    'Deleted. Deleted from existence, unlike your habits.',
    'Removed. The task is now someone else\'s emotional support issue.'
  ],
  streak: [
    'Clean day. Streak alive. Don\'t get cocky.',
    'Full house of completed blocks. Suspiciously responsible of you.',
    'Streak survives another sunrise. Miracles are technically possible.'
  ],
  link: [
    'Block linked to a path. Now it has a purpose and a deadline. How exotic.',
    'Tethered to the roadmap. No longer just floating aimlessly like your motivation.'
  ],
  update: [
    'Updated. The plan changes, the chaos stays.',
    'Saved. Reality will be informed shortly.',
    'Change logged. Your future self has been notified and is already sighing.'
  ],
  set: [
    'Set logged. Iron was mildly offended.',
    'Weights moved. Gravity remains undefeated.',
    'Another set in the bank. Your muscles will file a formal complaint tomorrow.'
  ],
  book: [
    'Book queued. Your "to-read" pile has achieved sentience.',
    'Added to the reading list. That list is now a hoarding situation.',
    'Another book. Because one unread pile was clearly not enough.'
  ],
  bookDone: [
    'Book finished. You read a whole thing. We\'re all shocked.',
    'Another book in the coffin of your TBR pile. Respect.',
    'Finished. Your bookmark has been freed from its digital purgatory.'
  ],
  milestone: [
    'Milestone done. Your roadmap is now slightly less of a drawing.',
    'A tree in the path got trimmed. Progress, allegedly.',
    'Milestone closed. The big plan inches closer to being real.'
  ],
  undo: [
    'Rewound. Time travel is ethically dubious but emotionally satisfying.',
    'Undo engaged. You have been granted a tiny, shameful second chance.'
  ],
  clear: [
    'Chat cleared. The coach remembers everything anyway.',
    'Wiped the slate. The sarcasm is reloading.'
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

export function toast(message, kind = '') {
  const region = document.getElementById('toast-region');
  if (!region) return;
  const node = document.createElement('div');
  node.className = `toast ${kind ? `toast--${kind}` : ''}`.trim();
  node.textContent = message;
  region.appendChild(node);
  const ttl = kind === 'bad' ? 4200 : 2600;
  setTimeout(() => node.remove(), ttl);
}

export function isReducedMotion() { return reducedMotion; }
