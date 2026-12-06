/**
 * ALO Live Scene — application wiring: UI, audio graph, speech, recording, live mode.
 */
import {
  CHARACTERS,
  DEFAULT_AUDIO,
  EMOTIONS,
  MUSIC_IDS,
  MUSIC_PRESETS,
  VOICE_CLIPS,
  buildCaptionTimeline,
  characterById,
  computeRms,
  createEnergySmoother,
  emotionById,
  energyToOpenness,
  formatBytes,
  formatTime,
  mouthStateForEnergy,
  pulseFromPhase,
  syntheticOpenness,
  timelineIndexAt,
  wordIndexAtChar,
} from './core.js';
import { createScene } from './avatar.js';
import { createMusic } from './music.js';

const STORAGE_KEY = 'alo-live-scene-v1';
const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => Array.from(document.querySelectorAll(selector));

const TEXT = {
  bn: {
    play: 'ভয়েস চালান',
    stop: 'থামান',
    record: 'রেকর্ড',
    stopRecord: 'রেকর্ডিং বন্ধ',
    speaking: 'ভয়েস চলছে',
    mouth: 'মুখ',
    fps: 'ফ্রেম/সেকেন্ড',
    loading: 'অডিও লোড হচ্ছে…',
    micStart: 'রেকর্ড শুরু',
    micStop: 'রেকর্ড বন্ধ',
    micRecording: 'রেকর্ড হচ্ছে…',
    micDone: 'রেকর্ড সম্পন্ন। শুনতে ‘ভয়েস চালান’ চাপুন।',
    micDenied: 'মাইক্রোফোন ব্যবহারের অনুমতি পাওয়া যায়নি।',
    recordFirst: 'আগে নিজের কণ্ঠ রেকর্ড করুন।',
    noTts: 'এই ব্রাউজারে ডিভাইস ভয়েস নেই। ‘নমুনা’ বা ‘রেকর্ড’ ব্যবহার করুন।',
    noVoiceForLang: 'এই ভাষায় ডিভাইস ভয়েস পাওয়া যায়নি; ডিফল্ট ভয়েস ব্যবহৃত হবে।',
    emptyScript: 'আগে স্ক্রিপ্ট লিখুন।',
    ollamaLoading: 'স্থানীয় Ollama মডেল খোঁজা হচ্ছে…',
    ollamaUnavailable: 'Ollama পাওয়া যায়নি। স্থানীয়ভাবে Ollama চালু করে পেজটি রিফ্রেশ করুন।',
    ollamaNoModels: 'Ollama চলছে, কিন্তু কোনো মডেল ইনস্টল নেই। আগে একটি মডেল ডাউনলোড করুন।',
    ollamaReady: 'স্থানীয় Ollama প্রস্তুত। brief লিখে স্ক্রিপ্ট তৈরি করুন।',
    ollamaGenerating: 'স্থানীয় AI স্ক্রিপ্ট লিখছে…',
    ollamaDone: 'স্ক্রিপ্ট তৈরি হয়েছে। সম্পাদনা করে ব্যবহার করুন।',
    ollamaFail: 'স্ক্রিপ্ট তৈরি হয়নি। Ollama ও নির্বাচিত মডেল পরীক্ষা করে আবার চেষ্টা করুন।',
    ollamaBrief: 'আগে পণ্য বা প্রচারের brief লিখুন।',
    ollamaModel: 'Ollama মডেল',
    recording: 'রেকর্ডিং চলছে',
    recReady: 'ভিডিও প্রস্তুত',
    recUnsupported: 'এই ব্রাউজারে ভিডিও রেকর্ড সমর্থিত নয় (Chrome, Edge, Firefox ব্যবহার করুন)।',
    copied: 'লিংক কপি হয়েছে',
    copyFailed: 'লিংক কপি করা যায়নি।',
    size: 'মোট সাইজ',
    files: 'ফাইল',
    bpm: 'বিট/মিনিট',
    musicOff: 'মিউজিক বন্ধ',
    live: 'লাইভ',
    exitLive: 'লাইভ বন্ধ',
    reset: 'সেটিংস রিসেট হয়েছে।',
    shareTitle: 'ALO Live Scene',
    shareText: 'আমার লাইভ সিন দেখুন',
    bnLabel: 'বাংলা',
    enLabel: 'English',
  },
  en: {
    play: 'Play voice',
    stop: 'Stop',
    record: 'Record',
    stopRecord: 'Stop recording',
    speaking: 'Voice playing',
    mouth: 'mouth',
    fps: 'fps',
    loading: 'Loading audio…',
    micStart: 'Start recording',
    micStop: 'Stop recording',
    micRecording: 'Recording…',
    micDone: 'Recording ready. Press Play voice to hear it.',
    micDenied: 'Microphone permission was not granted.',
    recordFirst: 'Record your own voice first.',
    noTts: 'This browser has no device voices. Use Samples or Record.',
    noVoiceForLang: 'No device voice for this language; the default voice will be used.',
    emptyScript: 'Type a script first.',
    ollamaLoading: 'Checking for local Ollama models…',
    ollamaUnavailable: 'Ollama was not found. Start Ollama locally and refresh this page.',
    ollamaNoModels: 'Ollama is running, but no models are installed. Pull a model first.',
    ollamaReady: 'Local Ollama is ready. Enter a brief to draft a script.',
    ollamaGenerating: 'The local AI is writing a script…',
    ollamaDone: 'Script generated. Review and edit it before use.',
    ollamaFail: 'Script generation failed. Check Ollama and the selected model, then try again.',
    ollamaBrief: 'Enter a product or campaign brief first.',
    ollamaModel: 'Ollama model',
    recording: 'Recording',
    recReady: 'Video ready',
    recUnsupported: 'Video recording is not supported in this browser (use Chrome, Edge or Firefox).',
    copied: 'Link copied',
    copyFailed: 'Could not copy the link.',
    size: 'Total size',
    files: 'files',
    bpm: 'BPM',
    musicOff: 'Music is off',
    live: 'Go live',
    exitLive: 'Exit live',
    reset: 'Settings reset.',
    shareTitle: 'ALO Live Scene',
    shareText: 'Watch my live scene',
    bnLabel: 'বাংলা',
    enLabel: 'English',
  },
};

const EMOTION_LABELS = {
  neutral: { bn: 'নিরপেক্ষ', en: 'Neutral' },
  happy: { bn: 'আনন্দিত', en: 'Happy' },
  excited: { bn: 'উত্তেজিত', en: 'Excited' },
  serious: { bn: 'গম্ভীর', en: 'Serious' },
  caring: { bn: 'স্নেহশীল', en: 'Caring' },
};

const MUSIC_LABELS = {
  none: { bn: 'বন্ধ', en: 'Off' },
  adhunik: { bn: 'আধুনিক', en: 'Adhunik' },
  corporate: { bn: 'কর্পোরেট', en: 'Corporate' },
  lofi: { bn: 'লো-ফাই', en: 'Lo-fi' },
};

const BRAND_PRESETS = ['#0f766e', '#1d4ed8', '#7c3aed', '#dc2626', '#ea580c', '#db2777'];

const DEFAULTS = {
  lang: 'bn',
  characterId: 'alo',
  emotionId: 'happy',
  brand: '#0f766e',
  nameTag: '',
  roleTag: '',
  tagline: 'আলো ল্যাবস। আপনার ব্র্যান্ড, আপনার কণ্ঠ।',
  musicId: 'none',
  musicVolume: 0.55,
  voiceVolume: 1,
  duck: true,
  musicVideo: false,
  aspect: '9:16',
  backdrop: 'none',
  voiceSource: 'sample',
  clipId: 'bn-01',
  ttsLang: 'bn-BD',
  ttsRate: 1,
};

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? { ...DEFAULTS, ...JSON.parse(raw) } : { ...DEFAULTS };
  } catch {
    return { ...DEFAULTS };
  }
}

let state = loadState();
function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage can be unavailable (private mode); the scene still works.
  }
}

function applyUrlParams() {
  const params = new URLSearchParams(location.search);
  const set = (key, value, valid) => {
    if (value !== null && valid(value)) state[key] = value;
  };
  set('characterId', params.get('c'), (v) => CHARACTERS.some((c) => c.id === v));
  set('emotionId', params.get('e'), (v) => v in EMOTIONS);
  set('brand', params.get('brand') ? `#${params.get('brand').replace('#', '')}` : null, (v) => /^#[0-9a-f]{6}$/i.test(v));
  set('musicId', params.get('music'), (v) => MUSIC_IDS.includes(v));
  const musicVideo = params.get('mv');
  if (musicVideo === '1' || musicVideo === '0') state.musicVideo = musicVideo === '1';
  set('tagline', params.get('tag'), (v) => v.length <= 80);
  set('nameTag', params.get('name'), (v) => v.length <= 24);
  set('roleTag', params.get('role'), (v) => v.length <= 28);
  set('aspect', params.get('aspect'), (v) => v === '9:16' || v === '16:9');
  set('lang', params.get('lang'), (v) => v === 'bn' || v === 'en');
}

// ---------------------------------------------------------------------------
// Scene and audio
// ---------------------------------------------------------------------------

const canvas = $('#scene');
const scene = createScene(canvas);
const smoother = createEnergySmoother(DEFAULT_AUDIO);

const audio = {
  ctx: null,
  master: null,
  voiceBus: null,
  analyser: null,
  recordDest: null,
  music: null,
  samples: new Float32Array(1024),
  eq: new Uint8Array(64),
};

function ensureAudio() {
  if (audio.ctx) {
    if (audio.ctx.state === 'suspended') void audio.ctx.resume();
    return audio;
  }
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) return null;
  const ctx = new AudioContextClass();
  const master = ctx.createGain();
  master.gain.value = 0.9;
  const voiceBus = ctx.createGain();
  voiceBus.gain.value = state.voiceVolume;
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  analyser.smoothingTimeConstant = 0;
  const recordDest = ctx.createMediaStreamDestination();
  voiceBus.connect(analyser);
  analyser.connect(master);
  master.connect(ctx.destination);
  master.connect(recordDest);
  audio.ctx = ctx;
  audio.master = master;
  audio.voiceBus = voiceBus;
  audio.analyser = analyser;
  audio.recordDest = recordDest;
  audio.samples = new Float32Array(analyser.fftSize);
  audio.music = createMusic(ctx, master);
  audio.music.setVolume(state.musicVolume);
  if (state.musicId !== 'none') audio.music.start(state.musicId);
  return audio;
}

function decode(arrayBuffer) {
  return new Promise((resolve, reject) => {
    const result = audio.ctx.decodeAudioData(arrayBuffer, resolve, reject);
    if (result && typeof result.catch === 'function') result.catch(reject);
  });
}

// ---------------------------------------------------------------------------
// Voice
// ---------------------------------------------------------------------------

let voice = null; // { source, startAt, duration, timeline, words }
const tts = { speaking: false, words: [], timeline: [], active: -1, startedAt: 0, lastBoundary: 0, boundaries: 0 };
const recorded = { buffer: null, url: null };
const bufferCache = new Map();
let voices = [];
let mic = null;

function setStatus(text) {
  $('#status').textContent = text;
}

async function loadOllamaModels() {
  const select = $('#ollamaModel');
  const button = $('#generateScriptBtn');
  const status = $('#ollamaStatus');
  status.textContent = TEXT[state.lang].ollamaLoading;
  select.disabled = true;
  button.disabled = true;
  try {
    const response = await fetch('/api/ollama/models', { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error('Ollama unavailable');
    const payload = await response.json();
    const models = Array.isArray(payload.models) ? payload.models.filter((item) => typeof item.name === 'string') : [];
    select.replaceChildren();
    if (models.length === 0) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = TEXT[state.lang].ollamaNoModels;
      select.append(option);
      status.textContent = TEXT[state.lang].ollamaNoModels;
      return;
    }
    for (const model of models) {
      const option = document.createElement('option');
      option.value = model.name;
      option.textContent = model.name;
      select.append(option);
    }
    select.disabled = false;
    button.disabled = false;
    status.textContent = TEXT[state.lang].ollamaReady;
  } catch {
    select.replaceChildren();
    const option = document.createElement('option');
    option.value = '';
    option.textContent = TEXT[state.lang].ollamaUnavailable;
    select.append(option);
    status.textContent = TEXT[state.lang].ollamaUnavailable;
  }
}

async function generateLocalScript() {
  const brief = $('#script').value.trim();
  const model = $('#ollamaModel').value;
  if (!brief) {
    $('#ollamaStatus').textContent = TEXT[state.lang].ollamaBrief;
    $('#script').focus();
    return;
  }
  if (!model) {
    $('#ollamaStatus').textContent = TEXT[state.lang].ollamaUnavailable;
    return;
  }

  const button = $('#generateScriptBtn');
  button.disabled = true;
  $('#ollamaStatus').textContent = TEXT[state.lang].ollamaGenerating;
  try {
    const response = await fetch('/api/ollama/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ model, brief, language: $('#ttsLang').value.startsWith('bn') ? 'bn' : 'en' }),
    });
    const payload = await response.json();
    if (!response.ok || typeof payload.script !== 'string') throw new Error('generation failed');
    $('#script').value = payload.script;
    $('#script').dispatchEvent(new Event('input', { bubbles: true }));
    $('#ollamaStatus').textContent = `${TEXT[state.lang].ollamaDone} · ${payload.model}`;
  } catch {
    $('#ollamaStatus').textContent = TEXT[state.lang].ollamaFail;
  } finally {
    button.disabled = $('#ollamaModel').disabled || !$('#ollamaModel').value;
  }
}

function updatePlayUi() {
  const playing = Boolean(voice) || tts.speaking;
  $('#playIcon').textContent = '';
  $('#playIcon').classList.toggle('is-stop', playing);
  $('#playLabel').textContent = TEXT[state.lang][playing ? 'stop' : 'play'];
}

function stopVoice() {
  if (voice) {
    try {
      voice.source.onended = null;
      voice.source.stop();
    } catch {
      // Already stopped.
    }
    voice = null;
  }
  if (tts.speaking) {
    tts.speaking = false;
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Not available.
    }
  }
  if (audio.music) audio.music.unduck();
  updatePlayUi();
}

function playBuffer(buffer, text) {
  const a = ensureAudio();
  if (!a) return;
  stopVoice();
  const source = a.ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(a.voiceBus);
  const timeline = buildCaptionTimeline(text, buffer.duration);
  voice = {
    source,
    startAt: a.ctx.currentTime + 0.03,
    duration: buffer.duration,
    timeline,
    words: timeline.map((entry) => entry.word),
  };
  source.onended = () => {
    if (voice && voice.source === source) {
      voice = null;
      a.music.unduck();
      updatePlayUi();
    }
  };
  source.start(voice.startAt);
  if (state.duck) a.music.duck(0.6);
  updatePlayUi();
}

async function loadClipBuffer(clip) {
  if (bufferCache.has(clip.id)) return bufferCache.get(clip.id);
  ensureAudio();
  const response = await fetch(clip.file);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const buffer = await decode(await response.arrayBuffer());
  bufferCache.set(clip.id, buffer);
  return buffer;
}

function spokenText(clip) {
  return clip.lang.startsWith('bn') ? clip.text.bn : clip.text.en;
}

async function playClip(clip) {
  state.clipId = clip.id;
  saveState();
  renderSampleList();
  try {
    setStatus(TEXT[state.lang].loading);
    const buffer = await loadClipBuffer(clip);
    if (clip.emotion) setEmotion(clip.emotion);
    playBuffer(buffer, spokenText(clip));
  } catch (error) {
    setStatus(String((error && error.message) || error));
  }
}

function refreshVoices() {
  if (!('speechSynthesis' in window)) return;
  voices = window.speechSynthesis.getVoices() || [];
  const lang = $('#ttsLang').value || state.ttsLang;
  const prefix = lang.slice(0, 2).toLowerCase();
  const matching = voices.filter((v) => v.lang.toLowerCase().startsWith(prefix));
  const list = matching.length ? matching : voices;
  const select = $('#ttsVoice');
  const previous = select.value;
  select.replaceChildren();
  for (const v of list) {
    const option = document.createElement('option');
    option.value = v.voiceURI;
    option.textContent = `${v.name} (${v.lang})`;
    select.append(option);
  }
  if (list.some((v) => v.voiceURI === previous)) select.value = previous;
  const hint = $('#ttsHint');
  hint.textContent = matching.length
    ? hint.dataset[state.lang] || hint.textContent
    : `${TEXT[state.lang].noVoiceForLang} ${hint.dataset[state.lang] || ''}`;
}

function speakScript() {
  const text = $('#script').value.trim();
  if (!text) {
    setStatus(TEXT[state.lang].emptyScript);
    return;
  }
  if (!('speechSynthesis' in window)) {
    setStatus(TEXT[state.lang].noTts);
    return;
  }
  stopVoice();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = $('#ttsLang').value;
  utterance.rate = Number($('#ttsRate').value) || 1;
  const chosen = voices.find((v) => v.voiceURI === $('#ttsVoice').value);
  if (chosen) utterance.voice = chosen;
  const estimate = Math.max(1.2, text.length / 13 / utterance.rate);
  tts.words = text.split(/\s+/).filter(Boolean);
  tts.timeline = buildCaptionTimeline(text, estimate);
  tts.active = -1;
  tts.speaking = true;
  tts.startedAt = performance.now();
  tts.lastBoundary = performance.now();
  tts.boundaries = 0;
  utterance.onboundary = (event) => {
    tts.boundaries += 1;
    tts.active = wordIndexAtChar(text, event.charIndex);
    tts.lastBoundary = performance.now();
  };
  const finish = () => {
    tts.speaking = false;
    updatePlayUi();
  };
  utterance.onend = finish;
  utterance.onerror = finish;
  window.speechSynthesis.speak(utterance);
  updatePlayUi();
}

async function playCurrent() {
  if (voice || tts.speaking) {
    stopVoice();
    return;
  }
  if (state.voiceSource === 'custom') {
    speakScript();
    return;
  }
  if (state.voiceSource === 'record') {
    if (!recorded.buffer) {
      setStatus(TEXT[state.lang].recordFirst);
      return;
    }
    playBuffer(recorded.buffer, '');
    return;
  }
  const clip = VOICE_CLIPS.find((c) => c.id === state.clipId) || VOICE_CLIPS[0];
  await playClip(clip);
}

function updateMicUi() {
  $('#micBtn').textContent = TEXT[state.lang][mic ? 'micStop' : 'micStart'];
  $('#micBtn').classList.toggle('is-on', Boolean(mic));
  $('#micStatus').textContent = mic ? TEXT[state.lang].micRecording : '';
}

async function toggleMic() {
  if (mic) {
    mic.recorder.stop();
    return;
  }
  try {
    const a = ensureAudio();
    if (!a || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('unsupported');
    stopVoice();
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const source = a.ctx.createMediaStreamSource(stream);
    const analyser = a.ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0;
    source.connect(analyser);
    const recorder = new MediaRecorder(stream);
    const chunks = [];
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size) chunks.push(event.data);
    };
    recorder.onstop = async () => {
      stream.getTracks().forEach((track) => track.stop());
      mic = null;
      const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
      if (recorded.url) URL.revokeObjectURL(recorded.url);
      recorded.url = URL.createObjectURL(blob);
      const link = $('#micDownload');
      link.href = recorded.url;
      link.download = `voice-recording.${blob.type.includes('mp4') ? 'm4a' : 'webm'}`;
      link.hidden = false;
      updateMicUi();
      try {
        recorded.buffer = await decode(await blob.arrayBuffer());
        setStatus(TEXT[state.lang].micDone);
      } catch (error) {
        setStatus(String((error && error.message) || error));
      }
    };
    recorded.buffer = null;
    recorder.start();
    mic = { stream, recorder, analyser, source, samples: new Float32Array(analyser.fftSize) };
    updateMicUi();
  } catch {
    setStatus(TEXT[state.lang].micDenied);
  }
}

// ---------------------------------------------------------------------------
// Video recording and live mode
// ---------------------------------------------------------------------------

let rec = null;
let recBlob = null;
let recUrl = null;
let liveOn = false;

function pickMime() {
  if (!('MediaRecorder' in window)) return '';
  const candidates = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
    'video/mp4',
  ];
  return candidates.find((mime) => MediaRecorder.isTypeSupported(mime)) || '';
}

function updateRecUi() {
  $('#recLabel').textContent = TEXT[state.lang][rec ? 'stopRecord' : 'record'];
  $('#recBtn').classList.toggle('is-on', Boolean(rec));
}

function toggleRecording() {
  if (rec) {
    rec.recorder.stop();
    return;
  }
  const a = ensureAudio();
  if (!a || typeof canvas.captureStream !== 'function' || !('MediaRecorder' in window)) {
    setStatus(TEXT[state.lang].recUnsupported);
    return;
  }
  const stream = canvas.captureStream(30);
  a.recordDest.stream.getAudioTracks().forEach((track) => stream.addTrack(track));
  const mimeType = pickMime();
  const recorder = new MediaRecorder(stream, mimeType ? { mimeType, videoBitsPerSecond: 4500000 } : undefined);
  const chunks = [];
  recorder.ondataavailable = (event) => {
    if (event.data && event.data.size) chunks.push(event.data);
  };
  recorder.onstop = () => {
    const type = recorder.mimeType || mimeType || 'video/webm';
    const blob = new Blob(chunks, { type });
    if (recUrl) URL.revokeObjectURL(recUrl);
    recBlob = blob;
    recUrl = URL.createObjectURL(blob);
    const ext = type.includes('mp4') ? 'mp4' : 'webm';
    const link = $('#recDownload');
    link.href = recUrl;
    link.download = `alo-live-scene.${ext}`;
    link.hidden = false;
    let canShare = false;
    try {
      canShare = Boolean(navigator.canShare && navigator.canShare({ files: [new File([blob], `alo-live-scene.${ext}`, { type })] }));
    } catch {
      canShare = false;
    }
    $('#recShare').hidden = !canShare;
    const seconds = (performance.now() - rec.startedAt) / 1000;
    $('#recInfo').textContent = `${TEXT[state.lang].recReady} · ${formatBytes(blob.size)} · ${formatTime(seconds)}`;
    rec = null;
    updateRecUi();
  };
  recorder.start(1000);
  rec = { recorder, chunks, startedAt: performance.now() };
  updateRecUi();
}

function enterLive() {
  liveOn = true;
  document.body.classList.add('is-live');
  $('#liveExit').hidden = false;
  const stage = $('#stage');
  try {
    const request = stage.requestFullscreen || stage.webkitRequestFullscreen;
    if (request) {
      const result = request.call(stage);
      if (result && typeof result.catch === 'function') result.catch(() => {});
    }
  } catch {
    // Fullscreen can be blocked; the CSS-only live layout still applies.
  }
}

function exitLive() {
  liveOn = false;
  document.body.classList.remove('is-live');
  $('#liveExit').hidden = true;
  if (document.fullscreenElement && document.exitFullscreen) void document.exitFullscreen();
}

function shareUrl() {
  const url = new URL(location.href);
  const params = new URLSearchParams();
  params.set('c', state.characterId);
  params.set('e', state.emotionId);
  params.set('brand', state.brand.replace('#', ''));
  if (state.musicId !== 'none') params.set('music', state.musicId);
  if (state.musicVideo) params.set('mv', '1');
  if (state.tagline) params.set('tag', state.tagline);
  if (state.nameTag) params.set('name', state.nameTag);
  if (state.roleTag) params.set('role', state.roleTag);
  if (state.aspect !== '9:16') params.set('aspect', state.aspect);
  url.search = params.toString();
  return url.toString();
}

async function shareLink() {
  const url = shareUrl();
  const L = TEXT[state.lang];
  if (navigator.share) {
    try {
      await navigator.share({ title: L.shareTitle, text: L.shareText, url });
      return;
    } catch {
      return;
    }
  }
  await copyLink();
}

async function copyLink() {
  const url = shareUrl();
  try {
    await navigator.clipboard.writeText(url);
    setStatus(TEXT[state.lang].copied);
  } catch {
    setStatus(TEXT[state.lang].copyFailed);
  }
}

async function shareRecording() {
  if (!recBlob || !navigator.share) return;
  const ext = recBlob.type.includes('mp4') ? 'mp4' : 'webm';
  try {
    await navigator.share({
      title: TEXT[state.lang].shareTitle,
      files: [new File([recBlob], `alo-live-scene.${ext}`, { type: recBlob.type })],
    });
  } catch {
    // The user cancelled the share sheet.
  }
}

// ---------------------------------------------------------------------------
// UI construction
// ---------------------------------------------------------------------------

let logoImage = null;
let backdropImage = null;
let customBackdrop = null;

function applyLang() {
  document.documentElement.lang = state.lang;
  for (const el of $$('[data-bn]')) el.textContent = el.dataset[state.lang] || el.dataset.bn;
  for (const el of $$('[data-bn-ph]')) el.placeholder = el.dataset[`${state.lang}Ph`] || el.dataset.bnPh;
  $('#uiLang').textContent = state.lang === 'bn' ? 'EN' : 'বাংলা';
  $('#liveBtn').lastElementChild.textContent = TEXT[state.lang].live;
  renderCharacters();
  renderEmotions();
  renderMusicPresets();
  renderSampleList();
  renderVoiceSources();
  renderAspect();
  updatePlayUi();
  updateMicUi();
  updateRecUi();
  refreshVoices();
}

function renderCharacters() {
  const wrap = $('#characters');
  wrap.replaceChildren();
  for (const character of CHARACTERS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'card';
    button.setAttribute('aria-pressed', String(character.id === state.characterId));
    button.append(scene.thumbnail(character, emotionById('happy'), state.brand, 132));
    const label = document.createElement('span');
    label.textContent = character.name[state.lang];
    button.append(label);
    button.addEventListener('click', () => {
      state.characterId = character.id;
      saveState();
      renderCharacters();
    });
    wrap.append(button);
  }
}

function renderEmotions() {
  const wrap = $('#emotions');
  wrap.replaceChildren();
  for (const id of Object.keys(EMOTIONS)) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'chip';
    button.setAttribute('aria-pressed', String(id === state.emotionId));
    button.textContent = EMOTION_LABELS[id][state.lang];
    button.addEventListener('click', () => setEmotion(id));
    wrap.append(button);
  }
}

function setEmotion(id) {
  state.emotionId = id;
  saveState();
  renderEmotions();
}

function renderBrandPresets() {
  const wrap = $('#brandPresets');
  wrap.replaceChildren();
  for (const colour of BRAND_PRESETS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'swatch';
    button.style.background = colour;
    button.setAttribute('aria-label', colour);
    button.setAttribute('aria-pressed', String(colour.toLowerCase() === state.brand.toLowerCase()));
    button.addEventListener('click', () => setBrand(colour));
    wrap.append(button);
  }
}

function setBrand(colour) {
  state.brand = colour;
  saveState();
  $('#brandColor').value = colour;
  renderBrandPresets();
  renderCharacters();
}

function renderMusicPresets() {
  const wrap = $('#musicPresets');
  wrap.replaceChildren();
  for (const id of MUSIC_IDS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'chip';
    button.setAttribute('aria-pressed', String(id === state.musicId));
    button.textContent = MUSIC_LABELS[id][state.lang];
    button.addEventListener('click', () => setMusic(id));
    wrap.append(button);
  }
  const preset = MUSIC_PRESETS[state.musicId];
  $('#bpmLabel').textContent = preset ? `${preset.bpm} ${TEXT[state.lang].bpm}` : TEXT[state.lang].musicOff;
}

function setMusic(id) {
  state.musicId = id;
  saveState();
  if (audio.music) {
    if (id === 'none') audio.music.stop();
    else audio.music.start(id);
  }
  renderMusicPresets();
}

function renderSampleList() {
  const wrap = $('#sampleList');
  wrap.replaceChildren();
  for (const clip of VOICE_CLIPS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'clip';
    button.setAttribute('aria-pressed', String(clip.id === state.clipId));
    const lang = document.createElement('span');
    lang.className = 'lang';
    lang.textContent = clip.lang.startsWith('bn') ? TEXT[state.lang].bnLabel : TEXT[state.lang].enLabel;
    const text = document.createElement('span');
    text.textContent = spokenText(clip);
    button.append(lang, text);
    button.addEventListener('click', () => {
      state.voiceSource = 'sample';
      renderVoiceSources();
      void playClip(clip);
    });
    wrap.append(button);
  }
}

function renderVoiceSources() {
  for (const button of $$('#voiceSources .chip')) {
    button.setAttribute('aria-pressed', String(button.dataset.source === state.voiceSource));
  }
  $('#voice-sample').hidden = state.voiceSource !== 'sample';
  $('#voice-custom').hidden = state.voiceSource !== 'custom';
  $('#voice-record').hidden = state.voiceSource !== 'record';
}

function renderAspect() {
  for (const button of $$('#aspectChips .chip')) {
    button.setAttribute('aria-pressed', String(button.dataset.aspect === state.aspect));
  }
}

function applyAspect() {
  const [width, height] = state.aspect === '16:9' ? [1280, 720] : [720, 1280];
  document.documentElement.style.setProperty('--ar', String(width / height));
  const dpr = window.devicePixelRatio || 1;
  const cssWidth = canvas.clientWidth || width;
  const scale = Math.max(0.5, Math.min(2, (cssWidth * dpr) / width, Math.sqrt(1.6e6 / (width * height))));
  scene.resize(width, height, scale);
}

function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('image'));
    };
    img.src = url;
  });
}

function loadBackdrop(id) {
  if (id === 'custom') {
    backdropImage = customBackdrop;
    return;
  }
  if (id === 'none') {
    backdropImage = null;
    return;
  }
  const img = new Image();
  img.onload = () => {
    if (state.backdrop === id) backdropImage = img;
  };
  img.src = `assets/backdrops/${id}.webp`;
}

function setBackdrop(id) {
  state.backdrop = id;
  saveState();
  $('#backdropSelect').value = id;
  if (id === 'custom' && !customBackdrop) {
    $('#backdropInput').click();
    return;
  }
  loadBackdrop(id);
}

function showTab(name) {
  for (const button of $$('.tabs button')) {
    button.setAttribute('aria-selected', String(button.dataset.tab === name));
  }
  for (const panel of $$('.tab-panel')) panel.hidden = panel.id !== `panel-${name}`;
}

function wireUi() {
  for (const button of $$('.tabs button')) button.addEventListener('click', () => showTab(button.dataset.tab));

  $('#uiLang').addEventListener('click', () => {
    state.lang = state.lang === 'bn' ? 'en' : 'bn';
    saveState();
    applyLang();
  });

  $('#liveBtn').addEventListener('click', enterLive);
  $('#liveExit').addEventListener('click', exitLive);
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && liveOn) exitLive();
  });

  $('#playBtn').addEventListener('click', () => void playCurrent());
  $('#recBtn').addEventListener('click', toggleRecording);

  $('#brandColor').addEventListener('input', (event) => setBrand(event.target.value));
  $('#nameTag').addEventListener('input', (event) => {
    state.nameTag = event.target.value;
    saveState();
  });
  $('#roleTag').addEventListener('input', (event) => {
    state.roleTag = event.target.value;
    saveState();
  });
  $('#logoInput').addEventListener('change', async (event) => {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    try {
      logoImage = await loadImageFromFile(file);
    } catch {
      logoImage = null;
    }
  });
  $('#logoClear').addEventListener('click', () => {
    logoImage = null;
    $('#logoInput').value = '';
  });
  $('#backdropSelect').addEventListener('change', (event) => setBackdrop(event.target.value));
  $('#backdropInput').addEventListener('change', async (event) => {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    try {
      customBackdrop = await loadImageFromFile(file);
      loadBackdrop('custom');
    } catch {
      customBackdrop = null;
    }
  });

  for (const button of $$('#voiceSources .chip')) {
    button.addEventListener('click', () => {
      state.voiceSource = button.dataset.source;
      saveState();
      renderVoiceSources();
    });
  }
  $('#speakBtn').addEventListener('click', speakScript);
  $('#generateScriptBtn').addEventListener('click', () => void generateLocalScript());
  $('#ttsLang').addEventListener('change', (event) => {
    state.ttsLang = event.target.value;
    saveState();
    refreshVoices();
  });
  $('#ttsRate').addEventListener('input', (event) => {
    state.ttsRate = Number(event.target.value);
    $('#ttsRateOut').textContent = state.ttsRate.toFixed(2);
    saveState();
  });
  $('#micBtn').addEventListener('click', () => void toggleMic());
  $('#voiceVolume').addEventListener('input', (event) => {
    state.voiceVolume = Number(event.target.value);
    $('#voiceVolumeOut').textContent = `${Math.round(state.voiceVolume * 100)}%`;
    if (audio.voiceBus) audio.voiceBus.gain.value = state.voiceVolume;
    saveState();
  });
  $('#duckToggle').addEventListener('change', (event) => {
    state.duck = event.target.checked;
    saveState();
  });

  $('#musicVolume').addEventListener('input', (event) => {
    state.musicVolume = Number(event.target.value);
    $('#musicVolumeOut').textContent = `${Math.round(state.musicVolume * 100)}%`;
    if (audio.music) audio.music.setVolume(state.musicVolume);
    saveState();
  });
  $('#musicVideo').addEventListener('change', (event) => {
    state.musicVideo = event.target.checked;
    saveState();
  });
  $('#tagline').addEventListener('input', (event) => {
    state.tagline = event.target.value;
    saveState();
  });

  for (const button of $$('#aspectChips .chip')) {
    button.addEventListener('click', () => {
      state.aspect = button.dataset.aspect;
      saveState();
      renderAspect();
      applyAspect();
    });
  }
  $('#shareBtn').addEventListener('click', () => void shareLink());
  $('#copyBtn').addEventListener('click', () => void copyLink());
  $('#recShare').addEventListener('click', () => void shareRecording());
  $('#resetBtn').addEventListener('click', () => {
    const lang = state.lang;
    state = { ...DEFAULTS, lang };
    saveState();
    syncInputs();
    applyLang();
    applyAspect();
    loadBackdrop(state.backdrop);
  void loadOllamaModels();
    if (audio.music) audio.music.stop();
    setStatus(TEXT[state.lang].reset);
  });

  window.addEventListener('resize', applyAspect);
}

function syncInputs() {
  $('#brandColor').value = state.brand;
  $('#nameTag').value = state.nameTag;
  $('#roleTag').value = state.roleTag;
  $('#tagline').value = state.tagline;
  $('#musicVolume').value = String(state.musicVolume);
  $('#musicVolumeOut').textContent = `${Math.round(state.musicVolume * 100)}%`;
  $('#voiceVolume').value = String(state.voiceVolume);
  $('#voiceVolumeOut').textContent = `${Math.round(state.voiceVolume * 100)}%`;
  $('#duckToggle').checked = state.duck;
  $('#musicVideo').checked = state.musicVideo;
  $('#ttsLang').value = state.ttsLang;
  $('#ttsRate').value = String(state.ttsRate);
  $('#ttsRateOut').textContent = state.ttsRate.toFixed(2);
  $('#backdropSelect').value = state.backdrop;
}

// ---------------------------------------------------------------------------
// Frame loop
// ---------------------------------------------------------------------------

let lastFrame = performance.now();
let fps = 0;
let lastStatusAt = 0;
let humanAttached = false;
let paused = false;
let lastEnergy = 0;
let lastMouthState = 'closed';

function taglineWords() {
  return state.tagline.trim().split(/\s+/).filter(Boolean);
}

function frame(now) {
  const dt = Math.min(100, Math.max(0, now - lastFrame));
  lastFrame = now;
  if (dt > 0) fps = fps ? fps * 0.9 + (1000 / dt) * 0.1 : 1000 / dt;
  const t = now / 1000;

  // Voice energy → mouth.
  let raw = 0;
  if (mic) {
    mic.analyser.getFloatTimeDomainData(mic.samples);
    raw = computeRms(mic.samples);
  } else if (audio.analyser) {
    audio.analyser.getFloatTimeDomainData(audio.samples);
    raw = computeRms(audio.samples);
  }
  const gated = raw < DEFAULT_AUDIO.silence_gate ? 0 : raw;
  const energy = smoother.update(gated, dt);
  let openness = energyToOpenness(energy);
  const mouthState = mouthStateForEnergy(energy);

  // Captions.
  let caption = null;
  if (voice) {
    const voiceTime = audio.ctx.currentTime - voice.startAt;
    caption = { words: voice.words, active: timelineIndexAt(voice.timeline, voiceTime) };
  } else if (tts.speaking) {
    const elapsed = (now - tts.startedAt) / 1000;
    let sinceWord;
    if (tts.boundaries > 0) {
      sinceWord = (now - tts.lastBoundary) / 1000;
    } else {
      tts.active = timelineIndexAt(tts.timeline, elapsed);
      const entry = tts.timeline[Math.max(0, tts.active)];
      sinceWord = entry ? elapsed - entry.start : elapsed;
    }
    caption = { words: tts.words, active: tts.active };
    openness = syntheticOpenness(t, Math.exp(-Math.max(0, sinceWord) / 0.26));
  }

  // Music beat.
  const info = audio.music ? audio.music.info() : null;
  let pulse = 0;
  let beats = 0;
  if (info) {
    pulse = pulseFromPhase(info.phase);
    beats = info.beats;
    audio.music.analyser.getByteFrequencyData(audio.eq);
  }

  // Tagline (music video mode): one word per beat, then a short hold.
  let tagline = null;
  if (state.musicVideo && info) {
    const words = taglineWords();
    if (words.length) {
      const cycle = words.length + 4;
      const position = info.beatIndex % cycle;
      tagline = { words, visible: Math.min(words.length, position + 1), pop: 1 - pulse };
    }
  }

  lastEnergy = energy;
  lastMouthState = mouthState;

  const character = characterById(state.characterId);
  if (!paused) {
    scene.draw({
      t,
      character,
      emotion: emotionById(state.emotionId),
      brand: state.brand,
      accent: '#fde047',
      openness,
      energy,
      mouthState,
      musicOn: Boolean(info),
      pulse,
      beats,
      dance: state.musicVideo ? 1 : 0.35,
      caption,
      tagline,
      nameTag: state.nameTag || character.name[state.lang],
      role: state.roleTag || character.role[state.lang],
      logo: logoImage,
      backdrop: backdropImage,
      live: liveOn,
      eq: audio.eq,
      human: humanAttached,
    });
    canvas.dataset.mouthState = mouthState;
  }

  if (now - lastStatusAt > 250) {
    lastStatusAt = now;
    const L = TEXT[state.lang];
    const parts = [];
    if (rec) parts.push(`● ${L.recording} ${formatTime((now - rec.startedAt) / 1000)}`);
    if (voice || tts.speaking) parts.push(L.speaking);
    parts.push(`${L.mouth}: ${mouthState}`);
    parts.push(`${Math.round(fps)} ${L.fps}`);
    $('#status').textContent = parts.join(' · ');
  }

  requestAnimationFrame(frame);
}

async function loadSizeInfo() {
  try {
    const response = await fetch('/__size');
    if (!response.ok) return;
    const info = await response.json();
    $('#sizeInfo').textContent = `${TEXT[state.lang].size}: ${formatBytes(info.bytes)} (${info.files} ${TEXT[state.lang].files})`;
  } catch {
    // Not served by this server (e.g. a static host): leave the line empty.
  }
}

async function init() {
  applyUrlParams();
  wireUi();
  syncInputs();
  renderBrandPresets();
  applyLang();
  applyAspect();
  loadBackdrop(state.backdrop);
  void loadOllamaModels();

  if ('speechSynthesis' in window) {
    window.speechSynthesis.addEventListener('voiceschanged', refreshVoices);
  }
  try {
    await Promise.all([
      document.fonts.load('700 46px "Noto Sans Bengali"', 'আলো'),
      document.fonts.load('400 16px "Noto Sans Bengali"', 'আলো'),
      document.fonts.load('700 46px "Inter"', 'ALO'),
      document.fonts.load('400 16px "Inter"', 'ALO'),
    ]);
  } catch {
    // Fallback fonts are fine.
  }
  renderCharacters();
  requestAnimationFrame(frame);
  void loadSizeInfo();
}

// Engine slot (phase 2): a remote GPU human-video engine can push its MediaStream here.
window.aloScene = {
  version: '1.0.0',
  attachHumanStream(stream) {
    const video = $('#humanVideo');
    video.srcObject = stream;
    video.hidden = false;
    humanAttached = true;
    void video.play().catch(() => {});
  },
  detachHumanStream() {
    const video = $('#humanVideo');
    video.pause();
    video.srcObject = null;
    video.hidden = true;
    humanAttached = false;
  },
  getState: () => ({
    ...state,
    live: liveOn,
    speaking: Boolean(voice) || tts.speaking,
    recording: Boolean(rec),
    audio: audio.ctx ? audio.ctx.state : 'none',
    mouthState: lastMouthState,
    energy: lastEnergy,
  }),
  play: () => void playCurrent(),
  stop: stopVoice,
  /** Freeze or resume the canvas (used by automated visual checks). */
  setPaused: (value) => {
    paused = Boolean(value);
  },
};

void init();
