#!/usr/bin/env node
/**
 * ALO Live Scene — zero-dependency static server.
 *
 *   node server.mjs [--port 4173] [--host 0.0.0.0] [--root .]
 *
 * The folder is a plain static site, so any static host works as well
 * (GitHub Pages, Netlify, Cloudflare Pages, `python3 -m http.server`, ...).
 * ES modules and `fetch()` do not work from `file://`, so a server is required.
 */
import { createServer } from 'node:http';
import { createReadStream, readdirSync, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const MIME = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
});

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'self'",
].join('; ');

function securityHeaders() {
  return {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': CSP,
    'Cross-Origin-Opener-Policy': 'same-origin',
  };
}

function parseOllamaBaseUrl(value) {
  try {
    const url = new URL(value || 'http://127.0.0.1:11434');
    const localHost = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
    if (url.protocol !== 'http:' || !localHost || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

async function readJsonBody(req, maxBytes = 8192) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error('Request too large'), { statusCode: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('Invalid JSON'), { statusCode: 400 });
  }
}

function sendApiError(res, status, code, message) {
  sendJson(res, status, { error: { code, message } });
}

async function handleOllama(req, res, { baseUrl, fetchImpl }) {
  if (!baseUrl) {
    sendApiError(res, 503, 'ollama_not_configured', 'Configure OLLAMA_BASE_URL to a loopback Ollama service.');
    return;
  }

  if (req.method === 'GET' && req.url?.split('?')[0] === '/api/ollama/models') {
    try {
      const response = await fetchImpl(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error('upstream error');
      const payload = await response.json();
      const models = Array.isArray(payload.models)
        ? payload.models.filter((item) => item && typeof item.name === 'string').map((item) => ({ name: item.name }))
        : [];
      sendJson(res, 200, { models });
    } catch {
      sendApiError(res, 503, 'ollama_unavailable', 'Ollama is not responding on the configured local address.');
    }
    return;
  }

  if (req.method === 'POST' && req.url?.split('?')[0] === '/api/ollama/generate') {
    let input;
    try {
      input = await readJsonBody(req);
    } catch (error) {
      sendApiError(res, error.statusCode || 400, error.statusCode === 413 ? 'request_too_large' : 'invalid_json', error.message);
      return;
    }
    const model = typeof input.model === 'string' ? input.model.trim() : '';
    const brief = typeof input.brief === 'string' ? input.brief.trim() : '';
    const language = input.language === 'bn' ? 'Bangla' : input.language === 'en' ? 'English' : '';
    if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(model) || !brief || brief.length > 1200 || !language) {
      sendApiError(res, 400, 'invalid_input', 'Choose an installed model, enter a brief of up to 1,200 characters, and choose Bangla or English.');
      return;
    }

    try {
      const modelResponse = await fetchImpl(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(15000) });
      if (!modelResponse.ok) throw new Error('upstream error');
      const modelPayload = await modelResponse.json();
      const installed = Array.isArray(modelPayload.models) && modelPayload.models.some((item) => item?.name === model);
      if (!installed) {
        sendApiError(res, 400, 'model_not_installed', 'That model is not installed in the local Ollama server.');
        return;
      }

      const response = await fetchImpl(`${baseUrl}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          system: `You write concise, honest marketing voice-over scripts in ${language}. Return only the spoken script, with no headings or stage directions. Keep it under 70 words. Do not invent prices, guarantees, endorsements, or factual product claims not present in the brief.`,
          prompt: `Write one natural promotional voice-over based only on this brief:
${brief}`,
          stream: false,
          options: { temperature: 0.7, num_predict: 220 },
        }),
        signal: AbortSignal.timeout(120000),
      });
      if (!response.ok) throw new Error('upstream error');
      const payload = await response.json();
      const script = typeof payload.response === 'string' ? payload.response.trim() : '';
      if (!script || script.length > 5000) throw new Error('empty response');
      sendJson(res, 200, { script, model });
    } catch {
      sendApiError(res, 502, 'generation_failed', 'The local model did not return a script. Check Ollama and the selected model, then try again.');
    }
    return;
  }

  sendApiError(res, 405, 'method_not_allowed', 'Unsupported method for this endpoint.');
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...securityHeaders(),
    'Content-Type': MIME['.json'],
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function notFound(res) {
  const body = 'Not found';
  res.writeHead(404, {
    ...securityHeaders(),
    'Content-Type': MIME['.txt'],
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

/** Total bytes and file count below `dir` (dotfiles skipped). */
export function folderSize(dir) {
  let bytes = 0;
  let files = 0;
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        bytes += statSync(full).size;
        files += 1;
      }
    }
  };
  walk(dir);
  return { bytes, files };
}

export function createStaticServer(rootDir, { ollamaBaseUrl = process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434', fetchImpl = fetch } = {}) {
  const root = resolve(rootDir);
  const ollama = { baseUrl: parseOllamaBaseUrl(ollamaBaseUrl), fetchImpl };

  return createServer((req, res) => {
    const route = req.url?.split('?')[0];
    if (route === '/api/ollama/models' || route === '/api/ollama/generate') {
      if (req.headers.origin) {
        try {
          const origin = new URL(req.headers.origin);
          if (!['http:', 'https:'].includes(origin.protocol) || origin.host !== req.headers.host) {
            sendApiError(res, 403, 'origin_rejected', 'Cross-origin request rejected.');
            return;
          }
        } catch {
          sendApiError(res, 403, 'origin_rejected', 'Invalid request origin.');
          return;
        }
      }
      if (route === '/api/ollama/generate' && !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
        sendApiError(res, 415, 'unsupported_media_type', 'Use application/json for local script generation.');
        return;
      }
      void handleOllama(req, res, ollama);
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...securityHeaders(), Allow: 'GET, HEAD' });
      res.end();
      return;
    }

    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    } catch {
      res.writeHead(400, securityHeaders());
      res.end('Bad request');
      return;
    }

    if (pathname === '/healthz') {
      sendJson(res, 200, { status: 'ok' });
      return;
    }
    if (pathname === '/__size') {
      try {
        sendJson(res, 200, folderSize(root));
      } catch (error) {
        sendJson(res, 500, { error: String(error && error.message) });
      }
      return;
    }

    let target = resolve(root, `.${pathname}`);
    if (target !== root && !target.startsWith(root + sep)) {
      res.writeHead(403, securityHeaders());
      res.end('Forbidden');
      return;
    }

    let stats;
    try {
      stats = statSync(target);
      if (stats.isDirectory()) {
        target = join(target, 'index.html');
        stats = statSync(target);
      }
    } catch {
      notFound(res);
      return;
    }
    if (!stats.isFile()) {
      notFound(res);
      return;
    }

    const etag = `W/"${stats.size.toString(16)}-${Math.trunc(stats.mtimeMs).toString(16)}"`;
    const headers = {
      ...securityHeaders(),
      'Content-Type': MIME[extname(target).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      ETag: etag,
      'Accept-Ranges': 'bytes',
      'Last-Modified': stats.mtime.toUTCString(),
    };

    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }

    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    let start = 0;
    let end = stats.size - 1;
    let status = 200;
    if (range && (range[1] !== '' || range[2] !== '')) {
      if (range[1] === '') {
        const suffix = Number.parseInt(range[2], 10);
        start = Math.max(0, stats.size - suffix);
      } else {
        start = Number.parseInt(range[1], 10);
        if (range[2] !== '') end = Math.min(end, Number.parseInt(range[2], 10));
      }
      if (!(start <= end) || start >= stats.size) {
        res.writeHead(416, { ...headers, 'Content-Range': `bytes */${stats.size}` });
        res.end();
        return;
      }
      status = 206;
      headers['Content-Range'] = `bytes ${start}-${end}/${stats.size}`;
    }
    headers['Content-Length'] = end - start + 1;

    res.writeHead(status, headers);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = createReadStream(target, { start, end });
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  });
}

export function startServer({ root, port = 4173, host = '0.0.0.0', ollamaBaseUrl, fetchImpl = fetch } = {}) {
  const server = createStaticServer(root, { ollamaBaseUrl, fetchImpl });
  return new Promise((resolvePromise, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const address = server.address();
      resolvePromise({ server, host, port: address.port, url: `http://${host}:${address.port}/` });
    });
  });
}

function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i].replace(/^--/, '');
    const value = argv[i + 1];
    if (key === 'port') options.port = Number.parseInt(value, 10);
    else if (key === 'host') options.host = value;
    else if (key === 'root') options.root = value;
  }
  return options;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const defaultRoot = fileURLToPath(new URL('.', import.meta.url));
  const options = parseArgs(process.argv.slice(2));
  startServer({ root: options.root || defaultRoot, port: options.port || Number(process.env.PORT) || 4173, host: options.host || '0.0.0.0' })
    .then(({ host, port }) => {
      console.log(`ALO Live Scene is running: http://${host}:${port}/`);
      console.log('Open it on a phone or desktop browser. Press Ctrl+C to stop.');
    })
    .catch((error) => {
      console.error(`Could not start the server: ${error.message}`);
      process.exit(1);
    });
}
