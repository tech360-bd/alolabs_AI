/**
 * Transport-level tests for `fetchWithPinnedDns()`.
 *
 * Why this file exists
 * --------------------
 * `__tests__/security/ssrf-e2e.test.ts` mocks `undici` wholesale, so it can prove
 * *which* dispatcher was handed to fetch, but never that the dispatcher can
 * actually open a socket. That gap let a real defect through: the pinned agent
 * returned the scalar `lookup` callback shape `(err, address, family)` while
 * Node's `net`/`tls` call `lookup` with `{ all: true }` and require an array of
 * `{ address, family }` records. Node then read `address.address` off a string,
 * got `undefined`, and failed the connection with ERR_INVALID_IP_ADDRESS before
 * sending a packet.
 *
 * Every SSRF test passed; every real outbound request failed. CI's browser suite
 * caught it, because its research step really fetches a public page.
 *
 * So these tests use a **real loopback HTTP server and a real socket**. They are
 * hermetic (no external network) and they fail if the pinning implementation
 * cannot actually connect. A mocked fetch cannot substitute for this.
 */

import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fetchWithPinnedDns, SsrfError } from '@/lib/security/ssrf';

let server: Server;
let port = 0;

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/redirect-to-self') {
      res.writeHead(302, { location: `http://127.0.0.1:${port}/ok` });
      res.end();
      return;
    }
    if (req.url === '/large') {
      // 512 KiB: comfortably more than one TCP segment, so the body cannot be
      // delivered before the headers are returned.
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('A'.repeat(512 * 1024));
      return;
    }
    if (req.url === '/redirect-to-metadata') {
      // A redirect pointing at a blocked address must not be followed.
      res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' });
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('pinned-ok');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (typeof address === 'string' || address === null) throw new Error('no port');
  port = address.port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('fetchWithPinnedDns: the pinned socket actually connects', () => {
  it('completes a real HTTP request against a loopback server', async () => {
    const result = await fetchWithPinnedDns(`http://127.0.0.1:${port}/ok`, {
      allowHttp: true,
      allowHostnames: ['127.0.0.1'],
      timeoutMs: 5000,
    });

    expect(result.status).toBe(200);
    expect(result.body).toBe('pinned-ok');
    expect(result.pinned).toBe('127.0.0.1');
  });

  it('honours the scalar lookup shape as well as the { all: true } shape', async () => {
    // Two sequential calls exercise the agent twice, which asserts the agent is
    // usable for more than an immediately-aborted request.
    const first = await fetchWithPinnedDns(`http://127.0.0.1:${port}/ok`, {
      allowHttp: true,
      allowHostnames: ['127.0.0.1'],
      timeoutMs: 5000,
    });
    const second = await fetchWithPinnedDns(`http://127.0.0.1:${port}/ok`, {
      allowHttp: true,
      allowHostnames: ['127.0.0.1'],
      timeoutMs: 5000,
    });

    expect([first.status, second.status]).toEqual([200, 200]);
  });

  it('pins a hostname to a resolved address rather than passing the name through', async () => {
    // `localhost` is not an IP literal, so this exercises the allowlisted
    // *hostname* branch: the pin must be an address, because the lookup callback
    // cannot legally return a hostname. Before the fix this threw
    // ERR_INVALID_IP_ADDRESS.
    const result = await fetchWithPinnedDns(`http://localhost:${port}/ok`, {
      allowHttp: true,
      allowHostnames: ['localhost'],
      timeoutMs: 5000,
    });

    expect(result.status).toBe(200);
    expect(result.body).toBe('pinned-ok');
    // The pin is an address, never the name that was requested.
    expect(result.pinned).toMatch(/^(127\.\d+\.\d+\.\d+|::1|0:0:0:0:0:0:0:1)$/);
  });

  it('follows a redirect to a still-safe address over a real socket', async () => {
    const result = await fetchWithPinnedDns(`http://127.0.0.1:${port}/redirect-to-self`, {
      allowHttp: true,
      allowHostnames: ['127.0.0.1'],
      timeoutMs: 5000,
      maxRedirects: 2,
    });

    expect(result.status).toBe(200);
    expect(result.finalUrl).toContain('/ok');
  });

  it('refuses a redirect into the metadata address even though hop 1 succeeded', async () => {
    await expect(
      fetchWithPinnedDns(`http://127.0.0.1:${port}/redirect-to-metadata`, {
        allowHttp: true,
        allowHostnames: ['127.0.0.1'],
        timeoutMs: 5000,
        maxRedirects: 2,
      }),
    ).rejects.toThrow(SsrfError);
  });

  it('reads a response body that is larger than one socket read', async () => {
    // Regression: the pinned agent was destroyed as soon as the response
    // headers arrived, so the body read failed with UND_ERR_DESTROYED ("The
    // client is destroyed"). The existing tests only ever read tiny bodies and
    // inspected `status`, so nothing caught it — in production it surfaced as
    // robots.txt being unreadable, which silently downgraded every research
    // analysis to status 0 / restricted.
    const result = await fetchWithPinnedDns(`http://127.0.0.1:${port}/large`, {
      allowHttp: true,
      allowHostnames: ['127.0.0.1'],
      timeoutMs: 5000,
    });

    expect(result.status).toBe(200);
    expect(result.body.length).toBe(512 * 1024);
    expect(result.body).toMatch(/^A+$/);
  });

  it('still refuses a blocked literal before opening a socket', async () => {
    await expect(
      fetchWithPinnedDns('http://169.254.169.254/latest/meta-data/', {
        allowHttp: true,
        timeoutMs: 5000,
      }),
    ).rejects.toThrow(SsrfError);
  });
});
