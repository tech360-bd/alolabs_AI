/**
 * ALO Live Scene — core logic.
 *
 * Pure functions with no DOM or Web Audio dependency, unit-tested by tests/core.test.mjs.
 *
 * The RMS / mouth-state / energy-smoother helpers follow the Light2D client renderer of
 * datascale-ai/opentalking (apps/web/src/light2d/audio.ts, Apache-2.0). See NOTICE.md.
 */

export const MOUTH_STATES = Object.freeze(['closed', 'small', 'medium', 'large']);

export const DEFAULT_AUDIO = Object.freeze({
  silence_gate: 0.012,
  small_threshold: 0.035,
  medium_threshold: 0.075,
  attack_ms: 45,
  release_ms: 120,
  crossfade_ms: 90,
});

export const clamp = (value, min, max) => (value < min ? min : value > max ? max : value);
export const lerp = (a, b, t) => a + (b - a) * t;

/** Root-mean-square of a block of mono samples (0 when empty). */
export function computeRms(samples) {
  if (!samples || samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}

/** Discrete mouth shape for a smoothed energy value. */
export function mouthStateForEnergy(energy, thresholds = DEFAULT_AUDIO) {
  if (!(energy >= thresholds.silence_gate)) return 'closed';
  if (energy < thresholds.small_threshold) return 'small';
  if (energy < thresholds.medium_threshold) return 'medium';
  return 'large';
}

/** One-pole smoother with separate attack and release times (milliseconds). */
export function createEnergySmoother(timing = DEFAULT_AUDIO) {
  let value = 0;
  return {
    update(target, deltaMs) {
      const duration = target > value ? timing.attack_ms : timing.release_ms;
      const alpha = 1 - Math.exp(-Math.max(0, deltaMs) / Math.max(1, duration));
      value += (Math.max(0, target) - value) * alpha;
      return value;
    },
    reset() {
      value = 0;
    },
    get value() {
      return value;
    },
  };
}

/** Continuous mouth openness (0..1) for a smoothed energy value. */
export function energyToOpenness(energy, thresholds = DEFAULT_AUDIO) {
  if (!(energy >= thresholds.silence_gate)) return 0;
  const span = thresholds.medium_threshold * 1.6 - thresholds.silence_gate;
  return clamp((energy - thresholds.silence_gate) / span, 0, 1);
}

/**
 * Pseudo mouth movement for speech that cannot be routed into Web Audio
 * (the device's own speech synthesis). `wordPulse` is 1 right after a word
 * boundary and decays to 0, so the mouth rests between words.
 */
export function syntheticOpenness(timeSec, wordPulse) {
  const syllable = 0.5 + 0.5 * Math.sin(timeSec * Math.PI * 2 * 5.2);
  const slow = 0.6 + 0.4 * Math.sin(timeSec * Math.PI * 2 * 1.3 + 1.1);
  const pulse = clamp(wordPulse, 0, 1);
  return clamp((0.18 + 0.62 * syllable * slow) * (0.35 + 0.65 * pulse), 0, 1);
}

/** Blend a #rrggbb colour towards black (amount < 0) or white (amount > 0). */
export function shade(hex, amount) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(hex));
  if (!match) return String(hex);
  const n = Number.parseInt(match[1], 16);
  const target = amount < 0 ? 0 : 255;
  const p = Math.min(1, Math.abs(amount));
  const mix = (channel) => Math.round(channel + (target - channel) * p);
  const r = mix((n >> 16) & 255);
  const g = mix((n >> 8) & 255);
  const b = mix(n & 255);
  return `rgb(${r}, ${g}, ${b})`;
}

export function midiToFreq(midi) {
  return 440 * 2 ** ((midi - 69) / 12);
}

/** Emotion presets. browAngle > 0 lowers the inner brow ends (serious). */
export const EMOTIONS = Object.freeze({
  neutral: { browAngle: 0, browLift: 0, eyeSmile: 0.15, mouthCurve: 0.35, blush: 0.25, bounce: 0.35, sway: 1 },
  happy: { browAngle: -4, browLift: 6, eyeSmile: 0.7, mouthCurve: 0.9, blush: 0.55, bounce: 0.6, sway: 1.15 },
  excited: { browAngle: -8, browLift: 14, eyeSmile: 1, mouthCurve: 1, blush: 0.7, bounce: 1, sway: 1.4 },
  serious: { browAngle: 9, browLift: -3, eyeSmile: 0, mouthCurve: -0.05, blush: 0.1, bounce: 0.15, sway: 0.6 },
  caring: { browAngle: -10, browLift: 4, eyeSmile: 0.45, mouthCurve: 0.6, blush: 0.45, bounce: 0.3, sway: 0.9 },
});

/** Character presets. Outfit colours follow the brand colour chosen in the UI. */
export const CHARACTERS = Object.freeze([
  {
    id: 'alo',
    name: { bn: 'আলো', en: 'Alo' },
    role: { bn: 'হোস্ট', en: 'Host' },
    skin: '#e9b48f',
    hair: '#2a1b1a',
    hairStyle: 'long',
    outfitStyle: 'blazer',
    accent: '#f59e0b',
    lips: '#b94a5a',
    eyes: '#3b2a20',
  },
  {
    id: 'rafi',
    name: { bn: 'রাফি', en: 'Rafi' },
    role: { bn: 'প্রেজেন্টার', en: 'Presenter' },
    skin: '#c98f66',
    hair: '#17110f',
    hairStyle: 'short',
    outfitStyle: 'shirt',
    accent: '#38bdf8',
    lips: '#8a4b3f',
    eyes: '#2b1d14',
    glasses: true,
  },
  {
    id: 'nadia',
    name: { bn: 'নাদিয়া', en: 'Nadia' },
    role: { bn: 'ব্র্যান্ড অ্যাম্বাসেডর', en: 'Brand ambassador' },
    skin: '#e2a983',
    hair: '#1f1412',
    hairStyle: 'scarf',
    outfitStyle: 'kurta',
    accent: '#fde047',
    lips: '#a8434f',
    eyes: '#3a2618',
  },
  {
    id: 'bot',
    name: { bn: 'বট', en: 'Bot' },
    role: { bn: 'এআই সহকারী', en: 'AI assistant' },
    skin: '#e5e7eb',
    hair: '#94a3b8',
    hairStyle: 'robot',
    outfitStyle: 'robot',
    body: '#e5e7eb',
    accent: '#22d3ee',
    lips: '#22d3ee',
    eyes: '#22d3ee',
  },
]);

export function characterById(id) {
  return CHARACTERS.find((character) => character.id === id) || CHARACTERS[0];
}

export function emotionById(id) {
  return EMOTIONS[id] || EMOTIONS.neutral;
}

/** Pre-generated neural voice clips shipped with the scene. */
export const VOICE_CLIPS = Object.freeze([
  {
    id: 'bn-01',
    lang: 'bn-BD',
    file: 'assets/voice/bn-01.mp3',
    emotion: 'happy',
    text: {
      bn: 'আসসালামু আলাইকুম! আলো ল্যাবসে আপনাকে স্বাগতম। আমাদের নতুন পণ্য এখন সবার জন্য উপলব্ধ।',
      en: 'Peace be upon you! Welcome to ALO Labs. Our new product is now available for everyone.',
    },
  },
  {
    id: 'bn-02',
    lang: 'bn-BD',
    file: 'assets/voice/bn-02.mp3',
    emotion: 'excited',
    text: {
      bn: 'আজই অর্ডার করুন এবং বিশেষ ছাড় পান। সীমিত সময়ের অফার, দেরি করবেন না।',
      en: 'Order today and get a special discount. This is a limited-time offer.',
    },
  },
  {
    id: 'bn-03',
    lang: 'bn-BD',
    file: 'assets/voice/bn-03.mp3',
    emotion: 'caring',
    text: {
      bn: 'আপনার ব্যবসার প্রচার এখন আরও সহজ। রিয়েল টাইম ভিডিও, ভয়েস এবং মিউজিক, সব এক জায়গায়।',
      en: 'Promoting your business is now easier. Real-time video, voice and music, all in one place.',
    },
  },
  {
    id: 'bn-04',
    lang: 'bn-BD',
    file: 'assets/voice/bn-04.mp3',
    emotion: 'happy',
    text: {
      bn: 'আলো ল্যাবস। আপনার ব্র্যান্ড, আপনার কণ্ঠ।',
      en: 'ALO Labs. Your brand, your voice.',
    },
  },
  {
    id: 'en-01',
    lang: 'en',
    file: 'assets/voice/en-01.mp3',
    emotion: 'happy',
    text: {
      bn: 'আলো ল্যাবসে স্বাগতম। আমাদের নতুন পণ্য এখন সবার জন্য উপলব্ধ।',
      en: 'Welcome to ALO Labs. Our new product is now available for everyone.',
    },
  },
  {
    id: 'en-02',
    lang: 'en',
    file: 'assets/voice/en-02.mp3',
    emotion: 'excited',
    text: {
      bn: 'আজই অর্ডার করুন এবং বিশেষ ছাড় পান। এটি সীমিত সময়ের অফার।',
      en: 'Order today and get a special discount. This is a limited-time offer.',
    },
  },
  {
    id: 'en-03',
    lang: 'en',
    file: 'assets/voice/en-03.mp3',
    emotion: 'caring',
    text: {
      bn: 'ভিডিও, ভয়েস এবং মিউজিক দিয়ে রিয়েল টাইমে আপনার ব্যবসার প্রচার করুন, সব এক জায়গায়।',
      en: 'Promote your business in real time with video, voice and music, all in one place.',
    },
  },
  {
    id: 'en-04',
    lang: 'en',
    file: 'assets/voice/en-04.mp3',
    emotion: 'happy',
    text: {
      bn: 'আলো ল্যাবস। আপনার ব্র্যান্ড, আপনার কণ্ঠ।',
      en: 'ALO Labs. Your brand, your voice.',
    },
  },
]);

const PAUSE_CHARS = '।,.!?;:—–…';

/** Rough spoken length of a word: letters and vowel signs count, combining marks do not. */
function spokenUnits(word) {
  let units = 0;
  for (const ch of word) {
    const cp = ch.codePointAt(0);
    if (cp >= 0x0980 && cp <= 0x09ff) {
      // Bengali block: virama, nukta, chandrabindu, anusvara, visarga are marks.
      if (cp === 0x0981 || cp === 0x0982 || cp === 0x0983 || cp === 0x09bc || cp === 0x09cd) continue;
      units += 1;
    } else if (/\p{L}|\p{N}/u.test(ch)) {
      units += 1;
    }
  }
  return Math.max(1, units);
}

/**
 * Word timings for a clip of known duration. This is a proportional estimate
 * (no forced alignment), with extra weight for punctuation pauses.
 */
export function buildCaptionTimeline(text, durationSec) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0 || !(durationSec > 0)) return [];
  const weights = words.map((word) => {
    let pause = 0;
    for (const ch of word) if (PAUSE_CHARS.includes(ch)) pause += 1.2;
    return { units: spokenUnits(word), pause };
  });
  const total = weights.reduce((sum, w) => sum + w.units + w.pause, 0);
  let cursor = 0;
  const timeline = words.map((word, index) => {
    const { units, pause } = weights[index];
    const start = (cursor / total) * durationSec;
    cursor += units;
    const end = (cursor / total) * durationSec;
    cursor += pause;
    return { word, index, start, end };
  });
  // The pause after the last word belongs to that word, so the timeline ends with the clip.
  timeline[timeline.length - 1].end = durationSec;
  return timeline;
}

/** Index of the word spoken at `timeSec`, or -1 before the first word. */
export function timelineIndexAt(timeline, timeSec) {
  let active = -1;
  for (let i = 0; i < timeline.length; i += 1) {
    if (timeline[i].start <= timeSec) active = i;
    else break;
  }
  return active;
}

/** Index of the word that starts at (or contains) character offset `charIndex`. */
export function wordIndexAtChar(text, charIndex) {
  const prefix = String(text || '').slice(0, Math.max(0, charIndex) + 1);
  const gaps = prefix.match(/\s+/g);
  return gaps ? gaps.length : 0;
}

// ---------------------------------------------------------------------------
// Music: step-sequencer data and pure helpers. music.js turns events into sound.
// ---------------------------------------------------------------------------

const _ = null;

export const MUSIC_PRESETS = Object.freeze({
  adhunik: {
    id: 'adhunik',
    bpm: 96,
    swing: 0,
    steps: 16,
    bars: 4,
    root: 62, // D4
    chords: [[62, 65, 69], [58, 62, 65], [60, 64, 67], [57, 60, 64]],
    kick: 'x...x..x..x.x...',
    clap: '....x.......x...',
    hat: 'x.o.x.o.x.o.x.o.',
    tablaDayan: 'x..x..x.x..x..x.',
    tablaBayan: 'x...x...x...x.o.',
    bass: [0, _, _, 0, _, _, 12, _, 0, _, _, 0, _, 7, _, 12],
    leadMode: 'scale',
    lead: [
      [7, _, 5, 3, _, _, 5, _, 7, _, 10, _, 12, _, 10, _],
      [12, _, 10, 7, _, 5, _, _, 7, _, _, 3, 5, _, 3, _],
      [7, _, 5, 3, _, _, 5, _, 7, _, 10, _, 12, _, 15, _],
      [14, _, 12, 10, _, 7, _, _, 5, _, _, 3, 0, _, _, _],
    ],
  },
  corporate: {
    id: 'corporate',
    bpm: 112,
    swing: 0,
    steps: 16,
    bars: 4,
    root: 60, // C4
    chords: [[60, 64, 67], [59, 62, 67], [57, 60, 64], [57, 60, 65]],
    kick: 'x...x...x...x...',
    clap: '....x.......x...',
    hat: '..x...x...x...x.',
    tablaDayan: null,
    tablaBayan: null,
    bass: [0, _, _, _, _, _, 0, _, 0, _, _, _, 12, _, 0, _],
    leadMode: 'chord',
    lead: [[0, _, 1, _, 2, _, 1, _, 0, _, 1, _, 2, _, 1, 2]],
  },
  lofi: {
    id: 'lofi',
    bpm: 78,
    swing: 0.16,
    steps: 16,
    bars: 4,
    root: 53, // F3
    chords: [[53, 57, 60, 64], [52, 55, 59, 62], [50, 53, 57, 60], [48, 52, 55, 59]],
    kick: 'x.....x...x.....',
    clap: '....x.......x...',
    hat: 'x.x.x.x.x.x.x.x.',
    tablaDayan: null,
    tablaBayan: null,
    bass: [0, _, _, _, _, _, _, 0, _, _, 0, _, _, _, _, _],
    leadMode: 'chord',
    lead: [[_, _, 2, _, _, _, 1, _, _, _, 3, _, _, 2, _, _]],
  },
});

export const MUSIC_IDS = Object.freeze(['none', ...Object.keys(MUSIC_PRESETS)]);

export function stepDuration(preset) {
  return 60 / preset.bpm / 4;
}

function patternHit(pattern, step) {
  if (!pattern) return '.';
  return pattern[step % pattern.length] || '.';
}

/** Events for one 16th-note step of one bar. */
export function stepEvents(preset, step, bar) {
  const events = [];
  const s = ((step % preset.steps) + preset.steps) % preset.steps;
  const b = ((bar % preset.bars) + preset.bars) % preset.bars;
  const unit = stepDuration(preset);
  const chord = preset.chords[b];

  const kick = patternHit(preset.kick, s);
  if (kick === 'x') events.push({ type: 'kick', vel: 1 });
  else if (kick === 'o') events.push({ type: 'kick', vel: 0.6 });

  if (patternHit(preset.clap, s) === 'x') events.push({ type: 'clap', vel: 1 });
  if (patternHit(preset.hat, s) === 'x') events.push({ type: 'hat', vel: 0.8, open: false });
  else if (patternHit(preset.hat, s) === 'o') events.push({ type: 'hat', vel: 0.45, open: false });
  if (patternHit(preset.tablaDayan, s) === 'x') events.push({ type: 'tabla', drum: 'dayan', vel: 0.8, step: s });
  if (patternHit(preset.tablaBayan, s) === 'x') events.push({ type: 'tabla', drum: 'bayan', vel: 1, step: s });

  if (s === 0) events.push({ type: 'chord', midis: chord.slice(), dur: unit * preset.steps });

  const bassOffset = preset.bass[s];
  if (bassOffset !== null && bassOffset !== undefined) {
    events.push({ type: 'bass', midi: chord[0] - 24 + bassOffset, dur: unit * 1.8 });
  }

  const leadRow = preset.lead[b % preset.lead.length];
  const leadValue = leadRow[s];
  if (leadValue !== null && leadValue !== undefined) {
    const midi = preset.leadMode === 'chord' ? chord[leadValue % chord.length] + 12 : preset.root + leadValue;
    events.push({ type: 'lead', midi, dur: unit * 1.6 });
  }
  return events;
}

/** Beat position for an elapsed time, used to drive the visuals. */
export function beatInfo(preset, elapsedSec) {
  const beatDur = 60 / preset.bpm;
  const beats = Math.max(0, elapsedSec) / beatDur;
  const beatIndex = Math.floor(beats);
  return {
    beats,
    beatIndex,
    phase: beats - beatIndex,
    bar: Math.floor(beatIndex / 4),
    barPhase: (beats / 4) % 1,
  };
}

/** Decaying pulse that is 1 on the beat and falls towards 0. */
export function pulseFromPhase(phase, sharpness = 5) {
  return Math.exp(-clamp(phase, 0, 1) * sharpness);
}

export function formatTime(seconds) {
  const total = Math.max(0, Math.floor(seconds));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
