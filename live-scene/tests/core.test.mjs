import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CHARACTERS,
  DEFAULT_AUDIO,
  EMOTIONS,
  MUSIC_IDS,
  MUSIC_PRESETS,
  VOICE_CLIPS,
  beatInfo,
  buildCaptionTimeline,
  characterById,
  computeRms,
  createEnergySmoother,
  emotionById,
  energyToOpenness,
  formatBytes,
  formatTime,
  midiToFreq,
  mouthStateForEnergy,
  pulseFromPhase,
  shade,
  stepDuration,
  stepEvents,
  syntheticOpenness,
  timelineIndexAt,
  wordIndexAtChar,
} from '../js/core.js';

test('computeRms returns 0 for empty input and the root mean square otherwise', () => {
  assert.equal(computeRms(new Float32Array(0)), 0);
  assert.equal(computeRms(null), 0);
  assert.ok(Math.abs(computeRms(new Float32Array([1, -1, 1, -1])) - 1) < 1e-9);
  assert.ok(Math.abs(computeRms(new Float32Array([0.5, 0.5])) - 0.5) < 1e-9);
});

test('mouthStateForEnergy maps energy to the four mouth states', () => {
  assert.equal(mouthStateForEnergy(0), 'closed');
  assert.equal(mouthStateForEnergy(DEFAULT_AUDIO.silence_gate - 0.001), 'closed');
  assert.equal(mouthStateForEnergy(DEFAULT_AUDIO.silence_gate), 'small');
  assert.equal(mouthStateForEnergy(DEFAULT_AUDIO.small_threshold), 'medium');
  assert.equal(mouthStateForEnergy(DEFAULT_AUDIO.medium_threshold), 'large');
  assert.equal(mouthStateForEnergy(NaN), 'closed');
});

test('energy smoother converges up and down without overshooting', () => {
  const smoother = createEnergySmoother();
  let value = 0;
  for (let i = 0; i < 60; i += 1) {
    const next = smoother.update(0.1, 16);
    assert.ok(next >= value, 'attack is monotonic');
    value = next;
  }
  assert.ok(value <= 0.1 && value > 0.09);
  for (let i = 0; i < 200; i += 1) value = smoother.update(0, 16);
  assert.ok(value < 0.001);
  smoother.reset();
  assert.equal(smoother.value, 0);
});

test('energyToOpenness stays within 0..1', () => {
  assert.equal(energyToOpenness(0), 0);
  assert.equal(energyToOpenness(0.01), 0);
  assert.ok(energyToOpenness(0.05) > 0 && energyToOpenness(0.05) < 1);
  assert.equal(energyToOpenness(5), 1);
});

test('syntheticOpenness stays within 0..1 and rests without a word pulse', () => {
  for (let t = 0; t < 5; t += 0.05) {
    const open = syntheticOpenness(t, 1);
    assert.ok(open >= 0 && open <= 1);
    assert.ok(syntheticOpenness(t, 0) <= open);
  }
});

test('shade darkens and lightens hex colours', () => {
  assert.equal(shade('#000000', 0.5), 'rgb(128, 128, 128)');
  assert.equal(shade('#ffffff', -0.5), 'rgb(128, 128, 128)');
  assert.equal(shade('#0f766e', 0), 'rgb(15, 118, 110)');
  assert.equal(shade('not-a-colour', 0.5), 'not-a-colour');
});

test('caption timeline covers the clip, is ordered and pauses at punctuation', () => {
  const timeline = buildCaptionTimeline('আজই অর্ডার করুন, তারপর দেখুন।', 4);
  assert.equal(timeline.length, 5);
  assert.equal(timeline[0].start, 0);
  assert.ok(Math.abs(timeline[4].end - 4) < 1e-9);
  for (let i = 1; i < timeline.length; i += 1) {
    assert.ok(timeline[i].start >= timeline[i - 1].end);
  }
  const noPause = buildCaptionTimeline('আজই অর্ডার করুন তারপর দেখুন', 4);
  const gap = timeline[3].start - timeline[2].end;
  const plainGap = noPause[3].start - noPause[2].end;
  assert.ok(gap > plainGap + 0.1, 'the comma leaves a pause before the next word');
  assert.deepEqual(buildCaptionTimeline('', 4), []);
  assert.deepEqual(buildCaptionTimeline('hello', 0), []);
});

test('timelineIndexAt follows the word boundaries', () => {
  const timeline = buildCaptionTimeline('one two three', 3);
  assert.equal(timelineIndexAt(timeline, -1), -1);
  assert.equal(timelineIndexAt(timeline, 0), 0);
  assert.equal(timelineIndexAt(timeline, timeline[1].start + 0.01), 1);
  assert.equal(timelineIndexAt(timeline, 3), 2);
});

test('wordIndexAtChar counts words before a character offset', () => {
  const text = 'আলো ল্যাবস। আপনার কণ্ঠ';
  assert.equal(wordIndexAtChar(text, 0), 0);
  assert.equal(wordIndexAtChar(text, 2), 0);
  assert.equal(wordIndexAtChar(text, 3), 1);
  assert.equal(wordIndexAtChar(text, 4), 1);
  assert.equal(wordIndexAtChar(text, text.length), 3);
});

test('characters and emotions are unique and resolvable', () => {
  const ids = CHARACTERS.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(characterById('missing').id, CHARACTERS[0].id);
  for (const key of Object.keys(EMOTIONS)) assert.equal(emotionById(key), EMOTIONS[key]);
  assert.equal(emotionById('missing'), EMOTIONS.neutral);
});

test('every voice clip has both translations and a file', () => {
  for (const clip of VOICE_CLIPS) {
    assert.ok(clip.text.bn.length > 0 && clip.text.en.length > 0, clip.id);
    assert.match(clip.file, /^assets\/voice\/[a-z]{2}-\d\d\.mp3$/);
    assert.ok(clip.emotion in EMOTIONS, clip.id);
  }
});

test('stepEvents produces a chord on the downbeat and wraps bars', () => {
  for (const id of Object.keys(MUSIC_PRESETS)) {
    const preset = MUSIC_PRESETS[id];
    const first = stepEvents(preset, 0, 0);
    const chord = first.find((event) => event.type === 'chord');
    assert.ok(chord, `${id} has a chord on step 0`);
    assert.deepEqual(chord.midis, preset.chords[0]);
    assert.equal(first.some((event) => event.type === 'kick'), true);
    assert.equal(stepEvents(preset, 2, 0).some((event) => event.type === 'chord'), false);
    assert.deepEqual(stepEvents(preset, 0, preset.bars), first);
    assert.deepEqual(stepEvents(preset, -1, 0), stepEvents(preset, preset.steps - 1, 0));
  }
  assert.deepEqual(MUSIC_IDS, ['none', ...Object.keys(MUSIC_PRESETS)]);
});

test('stepEvents keeps bass and lead notes in a sane range', () => {
  for (const preset of Object.values(MUSIC_PRESETS)) {
    for (let bar = 0; bar < preset.bars; bar += 1) {
      for (let step = 0; step < preset.steps; step += 1) {
        for (const event of stepEvents(preset, step, bar)) {
          if (event.type === 'bass') assert.ok(event.midi >= 24 && event.midi <= 60, `bass ${event.midi}`);
          if (event.type === 'lead') assert.ok(event.midi >= 60 && event.midi <= 96, `lead ${event.midi}`);
        }
      }
    }
  }
});

test('beatInfo and pulseFromPhase describe the beat', () => {
  const preset = MUSIC_PRESETS.corporate;
  const beat = 60 / preset.bpm;
  assert.equal(beatInfo(preset, 0).beatIndex, 0);
  assert.equal(beatInfo(preset, -5).beats, 0);
  const mid = beatInfo(preset, beat * 2.5);
  assert.equal(mid.beatIndex, 2);
  assert.ok(Math.abs(mid.phase - 0.5) < 1e-9);
  assert.equal(mid.bar, 0);
  assert.equal(beatInfo(preset, beat * 4).bar, 1);
  assert.equal(pulseFromPhase(0), 1);
  assert.ok(pulseFromPhase(0.5) < 1);
  assert.ok(pulseFromPhase(2) > 0 && pulseFromPhase(2) <= pulseFromPhase(1));
  assert.ok(stepDuration(preset) > 0);
});

test('midiToFreq, formatTime and formatBytes', () => {
  assert.ok(Math.abs(midiToFreq(69) - 440) < 1e-9);
  assert.equal(formatTime(0), '0:00');
  assert.equal(formatTime(75.9), '1:15');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(formatBytes(3 * 1024 * 1024), '3.00 MB');
  assert.equal(formatBytes(Number.NaN), '—');
});
