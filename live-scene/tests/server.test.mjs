import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createStaticServer } from '../server.mjs';

async function serve(t, { ollamaBaseUrl, fetchImpl } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'alo-live-scene-'));
  const server = createStaticServer(root, { ollamaBaseUrl, fetchImpl });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    rmSync(root, { recursive: true, force: true });
  });
  return `http://127.0.0.1:${port}`;
}

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json' },
});

test('Ollama models endpoint returns only local model names', async (t) => {
  const calls = [];
  const base = await serve(t, {
    fetchImpl: async (url) => {
      calls.push(url);
      return json({ models: [{ name: 'qwen2.5:3b' }, { name: 'llama3.2:1b' }, { invalid: true }] });
    },
  });
  const response = await fetch(`${base}/api/ollama/models`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { models: [{ name: 'qwen2.5:3b' }, { name: 'llama3.2:1b' }] });
  assert.deepEqual(calls, ['http://127.0.0.1:11434/api/tags']);
});

test('script generation validates the installed model and asks Ollama for private, non-streaming output', async (t) => {
  const calls = [];
  const base = await serve(t, {
    fetchImpl: async (url, options = {}) => {
      calls.push({ url, options });
      if (url.endsWith('/api/tags')) return json({ models: [{ name: 'qwen2.5:3b' }] });
      return json({ response: 'আজই অর্ডার করুন—আপনার ব্যবসার জন্য সহজ সমাধান।' });
    },
  });
  const response = await fetch(`${base}/api/ollama/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'qwen2.5:3b', brief: 'বাংলা হস্তশিল্পের নতুন কালেকশন', language: 'bn' }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { script: 'আজই অর্ডার করুন—আপনার ব্যবসার জন্য সহজ সমাধান।', model: 'qwen2.5:3b' });
  assert.equal(calls.length, 2);
  const request = JSON.parse(calls[1].options.body);
  assert.equal(calls[1].url, 'http://127.0.0.1:11434/api/generate');
  assert.equal(request.model, 'qwen2.5:3b');
  assert.equal(request.stream, false);
  assert.match(request.system, /Bangla/);
  assert.match(request.prompt, /বাংলা হস্তশিল্পের নতুন কালেকশন/);
  assert.equal(request.options.num_predict, 220);
});

test('Ollama proxy rejects a non-loopback target and does not make a network request', async (t) => {
  let called = false;
  const base = await serve(t, {
    ollamaBaseUrl: 'http://169.254.169.254/latest/meta-data',
    fetchImpl: async () => { called = true; throw new Error('must not be called'); },
  });
  const response = await fetch(`${base}/api/ollama/models`);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error.code, 'ollama_not_configured');
  assert.equal(called, false);
});

test('Ollama proxy refuses model spoofing, unsupported languages, and oversized briefs', async (t) => {
  let called = false;
  const base = await serve(t, {
    fetchImpl: async () => { called = true; return json({ models: [] }); },
  });
  const post = (data) => fetch(`${base}/api/ollama/generate`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });

  let response = await post({ model: 'not-installed:latest', brief: 'A short product brief', language: 'en' });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.code, 'model_not_installed');
  response = await post({ model: 'qwen:3b', brief: 'A short product brief', language: 'fr' });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.code, 'invalid_input');
  response = await post({ model: 'qwen:3b', brief: 'x'.repeat(1201), language: 'en' });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.code, 'invalid_input');
  assert.equal(called, true); // only the installed-model lookup ran
});

test('Ollama proxy rejects cross-origin and non-JSON browser requests', async (t) => {
  let called = false;
  const base = await serve(t, {
    fetchImpl: async () => { called = true; return json({ models: [] }); },
  });
  let response = await fetch(`${base}/api/ollama/generate`, {
    method: 'POST',
    headers: { Origin: 'https://attacker.example', 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'qwen:3b', brief: 'A short product brief', language: 'en' }),
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error.code, 'origin_rejected');
  response = await fetch(`${base}/api/ollama/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify({ model: 'qwen:3b', brief: 'A short product brief', language: 'en' }),
  });
  assert.equal(response.status, 415);
  assert.equal((await response.json()).error.code, 'unsupported_media_type');
  assert.equal(called, false);
});

test('Ollama proxy reports missing local service without failing the static app', async (t) => {
  const base = await serve(t, { fetchImpl: async () => { throw new Error('offline'); } });
  const response = await fetch(`${base}/api/ollama/models`);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error.code, 'ollama_unavailable');
  const home = await fetch(`${base}/`);
  assert.equal(home.status, 404); // the static server remains available independently
});
