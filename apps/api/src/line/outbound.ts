/**
 * LINE outbound push client (EP03). Used ONLY by the notification worker, behind the outbound
 * mode gate (DISABLED / DRY_RUN never construct a real client). One call = one HTTP attempt:
 * retries are scheduled by the durable queue, never by an in-process loop, so a restart can
 * never multiply them.
 *
 * Official contract (developers.line.biz, verified 2026-11-29):
 *  - POST /v2/bot/message/push, `to` = userId / groupId, at most 5 messages.
 *  - X-Line-Retry-Key: a UUID chosen by FLOW, valid 24 h after the first request. Retrying with
 *    the same key is safe: an already-accepted request answers 409 with
 *    x-line-accepted-request-id. The key is created once per delivery and reused.
 *  - 429 "You have reached your monthly limit." = quota; other 429s = rate limiting.
 *  - 200 means "accepted by the platform" — not displayed, not read.
 *
 * Nothing here logs the token, the recipient id or the message body.
 */
import type { FetchLike } from './id-token.js';
import { LINE_API_BASE } from './messaging.js';

export type PushOutcome =
  | { kind: 'accepted'; requestId: string | null; duplicate: boolean }
  /** Definitive rejection: the platform did not accept and retrying the same request won't help. */
  | {
      kind: 'rejected';
      status: number;
      reason: 'provider-rejected' | 'provider-unauthorized' | 'provider-monthly-limit';
    }
  /** Not accepted; safe to retry with the same retry key. `sent` = the request may have reached LINE. */
  | {
      kind: 'retryable';
      status: number | null;
      reason:
        | 'provider-rate-limited'
        | 'provider-server-error'
        | 'provider-timeout'
        | 'provider-network'
        | 'provider-invalid-response';
      sent: boolean;
      retryAfterMs: number | null;
    };

export interface LinePusher {
  push(req: { to: string; messages: unknown[]; retryKey: string }): Promise<PushOutcome>;
}

export interface PushClientOptions {
  accessToken: string;
  fetchImpl?: FetchLike;
  baseUrl?: string;
  timeoutMs?: number;
}

const RETRY_KEY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TARGET_RE = /^[UC][0-9a-f]{32}$/;

export function createLinePushClient(opts: PushClientOptions): LinePusher {
  const fetchImpl = opts.fetchImpl ?? ((i, init) => fetch(i, init));
  const baseUrl = opts.baseUrl ?? LINE_API_BASE;
  const timeoutMs = Math.min(Math.max(opts.timeoutMs ?? 10_000, 1000), 30_000);
  return {
    async push({ to, messages, retryKey }) {
      if (!TARGET_RE.test(to)) return { kind: 'rejected', status: 0, reason: 'provider-rejected' };
      if (!RETRY_KEY_RE.test(retryKey))
        return { kind: 'rejected', status: 0, reason: 'provider-rejected' };
      if (!Array.isArray(messages) || messages.length < 1 || messages.length > 5)
        return { kind: 'rejected', status: 0, reason: 'provider-rejected' };
      let res: Response;
      try {
        res = await fetchImpl(`${baseUrl}/v2/bot/message/push`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${opts.accessToken}`,
            'content-type': 'application/json',
            'x-line-retry-key': retryKey,
          },
          body: JSON.stringify({ to, messages }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const timeout =
          err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
        // A timeout or socket reset can occur after the provider accepts the request.
        return {
          kind: 'retryable',
          status: null,
          reason: timeout ? 'provider-timeout' : 'provider-network',
          sent: true,
          retryAfterMs: null,
        };
      }
      const requestId = res.headers.get('x-line-request-id');
      if (res.status === 200) return { kind: 'accepted', requestId, duplicate: false };
      if (res.status === 409) {
        const acceptedId = res.headers.get('x-line-accepted-request-id');
        if (acceptedId) return { kind: 'accepted', requestId: acceptedId, duplicate: true };
        return {
          kind: 'retryable',
          status: 409,
          reason: 'provider-invalid-response',
          sent: true,
          retryAfterMs: null,
        };
      }
      if (res.status === 401 || res.status === 403)
        return { kind: 'rejected', status: res.status, reason: 'provider-unauthorized' };
      if (res.status === 429) {
        let message = '';
        try {
          const body = (await res.json()) as { message?: unknown };
          message = typeof body.message === 'string' ? body.message : '';
        } catch {
          /* body is not needed beyond classification */
        }
        if (/monthly limit/i.test(message))
          return { kind: 'rejected', status: 429, reason: 'provider-monthly-limit' };
        const ra = Number(res.headers.get('retry-after'));
        return {
          kind: 'retryable',
          status: 429,
          reason: 'provider-rate-limited',
          sent: false,
          retryAfterMs: Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 120_000) : null,
        };
      }
      if (res.status >= 500)
        return {
          kind: 'retryable',
          status: res.status,
          reason: 'provider-server-error',
          sent: true,
          retryAfterMs: null,
        };
      return { kind: 'rejected', status: res.status, reason: 'provider-rejected' };
    },
  };
}
