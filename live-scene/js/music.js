/**
 * ALO Live Scene — procedural music (Web Audio).
 *
 * Three small step-sequencer presets (see core.js) are turned into sound here:
 * kick, clap, hat, tabla-style drums, bass, pad chords and a pluck lead.
 * No audio files are shipped, so the whole band costs a few kilobytes of code.
 */
import { MUSIC_PRESETS, beatInfo, midiToFreq, stepDuration, stepEvents } from './core.js';

export function createMusic(ctx, destination) {
  const bus = ctx.createGain();
  bus.gain.value = 0.85;
  const duckGain = ctx.createGain();
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -14;
  comp.knee.value = 18;
  comp.ratio.value = 4;
  comp.attack.value = 0.004;
  comp.release.value = 0.18;
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 128;
  analyser.smoothingTimeConstant = 0.72;
  bus.connect(duckGain);
  duckGain.connect(comp);
  comp.connect(destination);
  comp.connect(analyser);

  const noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  const noiseData = noise.getChannelData(0);
  for (let i = 0; i < noiseData.length; i += 1) noiseData[i] = Math.random() * 2 - 1;

  const delay = ctx.createDelay(1);
  delay.delayTime.value = 0.27;
  const feedback = ctx.createGain();
  feedback.gain.value = 0.3;
  const delayOut = ctx.createGain();
  delayOut.gain.value = 0.32;
  delay.connect(feedback);
  feedback.connect(delay);
  delay.connect(delayOut);
  delayOut.connect(bus);

  let preset = null;
  let timer = null;
  let nextStep = 0;
  let startTime = 0;
  let volume = 0.55;

  function envelope(gainNode, time, peak, attack, decay) {
    gainNode.gain.setValueAtTime(0.0001, time);
    gainNode.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), time + attack);
    gainNode.gain.exponentialRampToValueAtTime(0.0001, time + attack + decay);
  }

  function burst(time, { type, freq, q = 0.7, gain, dur }) {
    const src = ctx.createBufferSource();
    src.buffer = noise;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = q;
    const g = ctx.createGain();
    envelope(g, time, gain, 0.002, dur);
    src.connect(filter);
    filter.connect(g);
    g.connect(bus);
    src.start(time, Math.random() * 0.6, dur + 0.05);
  }

  function kick(time, vel) {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(150, time);
    osc.frequency.exponentialRampToValueAtTime(46, time + 0.12);
    envelope(g, time, 0.95 * vel, 0.004, 0.26);
    osc.connect(g);
    g.connect(bus);
    osc.start(time);
    osc.stop(time + 0.32);
  }

  function clap(time, vel) {
    [0, 0.011, 0.023].forEach((offset, i) => {
      burst(time + offset, {
        type: 'bandpass',
        freq: 1500,
        q: 0.9,
        gain: (i === 2 ? 0.5 : 0.3) * vel,
        dur: i === 2 ? 0.16 : 0.02,
      });
    });
  }

  function hat(time, vel) {
    burst(time, { type: 'highpass', freq: 7000, gain: 0.16 * vel, dur: 0.035 });
  }

  function tabla(time, drum, vel, step) {
    if (drum === 'bayan') {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(80, time);
      osc.frequency.exponentialRampToValueAtTime(135, time + 0.05);
      osc.frequency.exponentialRampToValueAtTime(92, time + 0.22);
      envelope(g, time, 0.6 * vel, 0.004, 0.24);
      osc.connect(g);
      g.connect(bus);
      osc.start(time);
      osc.stop(time + 0.3);
      burst(time, { type: 'lowpass', freq: 900, gain: 0.18 * vel, dur: 0.03 });
      return;
    }
    const offsets = [0, 0, 3, 0, 5, 0, 3, 0];
    const f = midiToFreq(preset.root + 12 + offsets[step % offsets.length]);
    [1, 2].forEach((harmonic, i) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = f * harmonic;
      envelope(g, time, (i === 0 ? 0.3 : 0.1) * vel, 0.002, 0.11);
      osc.connect(g);
      g.connect(bus);
      osc.start(time);
      osc.stop(time + 0.16);
    });
    burst(time, { type: 'bandpass', freq: 2500, q: 1.2, gain: 0.12 * vel, dur: 0.02 });
  }

  function bass(time, midi, dur) {
    const f = midiToFreq(midi);
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 520;
    const g = ctx.createGain();
    envelope(g, time, 0.5, 0.008, dur);
    ['triangle', 'sine'].forEach((type) => {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.value = f;
      osc.connect(filter);
      osc.start(time);
      osc.stop(time + dur + 0.08);
    });
    filter.connect(g);
    g.connect(bus);
  }

  function chord(time, midis, dur) {
    midis.forEach((midi) => {
      [-6, 6].forEach((cents) => {
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.value = midiToFreq(midi);
        osc.detune.value = cents;
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = 1100;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, time);
        g.gain.linearRampToValueAtTime(0.045, time + 0.09);
        g.gain.setValueAtTime(0.045, time + Math.max(0.1, dur - 0.12));
        g.gain.linearRampToValueAtTime(0.0001, time + dur + 0.1);
        osc.connect(filter);
        filter.connect(g);
        g.connect(bus);
        osc.start(time);
        osc.stop(time + dur + 0.15);
      });
    });
  }

  function lead(time, midi, dur) {
    const osc = ctx.createOscillator();
    osc.type = 'square';
    osc.frequency.value = midiToFreq(midi);
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(3200, time);
    filter.frequency.exponentialRampToValueAtTime(700, time + dur);
    const g = ctx.createGain();
    envelope(g, time, 0.13, 0.005, dur);
    osc.connect(filter);
    filter.connect(g);
    g.connect(bus);
    g.connect(delay);
    osc.start(time);
    osc.stop(time + dur + 0.06);
  }

  function play(event, time) {
    switch (event.type) {
      case 'kick':
        kick(time, event.vel);
        break;
      case 'clap':
        clap(time, event.vel);
        break;
      case 'hat':
        hat(time, event.vel);
        break;
      case 'tabla':
        tabla(time, event.drum, event.vel, event.step);
        break;
      case 'bass':
        bass(time, event.midi, event.dur);
        break;
      case 'chord':
        chord(time, event.midis, event.dur);
        break;
      case 'lead':
        lead(time, event.midi, event.dur);
        break;
      default:
        break;
    }
  }

  function schedule() {
    if (!preset) return;
    const unit = stepDuration(preset);
    if (startTime + nextStep * unit < ctx.currentTime - 0.05) {
      // The tab was throttled in the background: skip ahead instead of bursting.
      nextStep += Math.ceil((ctx.currentTime - startTime) / unit);
    }
    while (startTime + nextStep * unit < ctx.currentTime + 0.14) {
      const step = nextStep;
      const swing = step % 2 === 1 ? preset.swing * unit : 0;
      const time = startTime + step * unit + swing;
      const events = stepEvents(preset, step % preset.steps, Math.floor(step / preset.steps));
      for (const event of events) play(event, time);
      nextStep += 1;
    }
  }

  function stop() {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
    preset = null;
  }

  function start(id) {
    stop();
    const next = MUSIC_PRESETS[id];
    if (!next) return false;
    preset = next;
    startTime = ctx.currentTime + 0.06;
    nextStep = 0;
    schedule();
    timer = setInterval(schedule, 25);
    return true;
  }

  return {
    start,
    stop,
    setVolume(value) {
      volume = value;
      bus.gain.setTargetAtTime(0.85 * volume, ctx.currentTime, 0.03);
    },
    get volume() {
      return volume;
    },
    duck(amount) {
      duckGain.gain.setTargetAtTime(1 - amount, ctx.currentTime, 0.05);
    },
    unduck() {
      duckGain.gain.setTargetAtTime(1, ctx.currentTime, 0.25);
    },
    get analyser() {
      return analyser;
    },
    get preset() {
      return preset;
    },
    info() {
      return preset ? beatInfo(preset, ctx.currentTime - startTime) : null;
    },
  };
}
