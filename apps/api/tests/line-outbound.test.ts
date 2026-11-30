import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createLinePushClient } from '../src/line/outbound.js';
import { FAKE_TOKEN, jsonResponse, mockFetch } from './helpers.js';

const TO = `U${'1'.repeat(32)}`;
const KEY = '123e4567-e89b-42d3-a456-426614174000';
const msg = [{ type: 'text', text: 'x' }];

function client(handler: Parameters<typeof mockFetch>[0]) {
  const f = mockFetch(handler);
  return {
    c: createLinePushClient({ accessToken: FAKE_TOKEN, fetchImpl: f.fn, timeoutMs: 1000 }),
    calls: f.calls,
  };
}

describe('LINE push client (EP03, mocked — never contacts LINE)', () => {
  it('sends one POST with the bearer token and the caller-supplied retry key', async () => {
    const { c, calls } = client(() =>
      jsonResponse(200, { sentMessages: [] }, { 'x-line-request-id': 'r1' }),
    );
    assert.deepEqual(await c.push({ to: TO, messages: msg, retryKey: KEY }), {
      kind: 'accepted',
      requestId: 'r1',
      duplicate: false,
    });
    assert.equal(calls.length, 1, 'no in-process retry loop');
    assert.equal(calls[0]?.url, 'https://api.line.me/v2/bot/message/push');
    const h = calls[0]?.init?.headers as Record<string, string>;
    assert.equal(h['x-line-retry-key'], KEY);
    assert.equal(h.authorization, `Bearer ${FAKE_TOKEN}`);
    assert.deepEqual(JSON.parse(String(calls[0]?.init?.body)), { to: TO, messages: msg });
  });

  it('409 with the same retry key = already accepted (duplicate prevented)', async () => {
    const { c } = client(() =>
      jsonResponse(
        409,
        { message: 'The retry key is already accepted' },
        { 'x-line-accepted-request-id': 'orig' },
      ),
    );
    assert.deepEqual(await c.push({ to: TO, messages: msg, retryKey: KEY }), {
      kind: 'accepted',
      requestId: 'orig',
      duplicate: true,
    });
  });

  it('classifies rejection, monthly limit, rate limit, server error and timeout', async () => {
    const cases: [Response | Error, unknown][] = [
      [
        jsonResponse(400, { message: 'Failed to send messages' }),
        { kind: 'rejected', status: 400, reason: 'provider-rejected' },
      ],
      [
        jsonResponse(409, {}),
        {
          kind: 'retryable',
          status: 409,
          reason: 'provider-invalid-response',
          sent: true,
          retryAfterMs: null,
        },
      ],
      [jsonResponse(401, {}), { kind: 'rejected', status: 401, reason: 'provider-unauthorized' }],
      [
        jsonResponse(429, { message: 'You have reached your monthly limit.' }),
        { kind: 'rejected', status: 429, reason: 'provider-monthly-limit' },
      ],
      [
        jsonResponse(
          429,
          { message: 'The API rate limit has been exceeded. Try again later.' },
          { 'retry-after': '7' },
        ),
        {
          kind: 'retryable',
          status: 429,
          reason: 'provider-rate-limited',
          sent: false,
          retryAfterMs: 7000,
        },
      ],
      [
        jsonResponse(500, {}),
        {
          kind: 'retryable',
          status: 500,
          reason: 'provider-server-error',
          sent: true,
          retryAfterMs: null,
        },
      ],
      [
        Object.assign(new Error('t'), { name: 'TimeoutError' }),
        {
          kind: 'retryable',
          status: null,
          reason: 'provider-timeout',
          sent: true,
          retryAfterMs: null,
        },
      ],
      [
        new TypeError('fetch failed'),
        {
          kind: 'retryable',
          status: null,
          reason: 'provider-network',
          sent: true,
          retryAfterMs: null,
        },
      ],
    ];
    for (const [res, expected] of cases) {
      const { c } = client(() => {
        if (res instanceof Error) throw res;
        return res;
      });
      const out = await c.push({ to: TO, messages: msg, retryKey: KEY });
      assert.deepEqual(out, expected);
      assert.ok(!JSON.stringify(out).includes(FAKE_TOKEN));
    }
  });

  it('refuses invalid recipients, retry keys and message counts without any request', async () => {
    const { c, calls } = client(() => jsonResponse(200, {}));
    for (const req of [
      { to: 'everyone', messages: msg, retryKey: KEY },
      { to: TO, messages: msg, retryKey: 'not-a-uuid' },
      { to: TO, messages: [], retryKey: KEY },
      { to: TO, messages: [1, 2, 3, 4, 5, 6], retryKey: KEY },
    ])
      assert.equal((await c.push(req)).kind, 'rejected');
    assert.equal(calls.length, 0);
  });
});
