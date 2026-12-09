import * as Ably from 'ably';
import { type Request, type Response, Router } from 'express';
import { apiServicesEnv } from '@vaquita/shared/config/apiServicesEnv';
import { requireAdminSecret } from '../../lib/adminSecret';

const router = Router();

/**
 * Issues a short-lived Ably TokenRequest with the given capability and writes it
 * to the response. The browser consumes this via `authUrl`, which expects the
 * raw TokenRequest JSON (NOT the standard `{ success, data }` envelope).
 */
/**
 * How long one Ably client (and the clock offset it measured) is reused. Short
 * enough that a host clock correction (an NTP step) is picked up within a
 * minute, long enough that token requests do not each cost a round trip.
 */
const CLIENT_TTL_MS = 60_000;

let timedClient: { rest: Ably.Rest; createdAt: number } | null = null;

/**
 * Ably client that stamps TokenRequests with Ably's own clock (`queryTime`)
 * instead of this host's. Ably rejects a TokenRequest whose timestamp is off
 * ("40104 Timestamp not current"), so a drifting host clock would otherwise
 * break realtime for every visitor. The client caches the offset it measured,
 * hence the periodic re-creation. Uses `performance.now()` for the TTL because
 * the wall clock is exactly the thing that cannot be trusted here.
 */
function getTimedClient(): Ably.Rest {
  const now = performance.now();
  if (!timedClient || now - timedClient.createdAt > CLIENT_TTL_MS) {
    timedClient = { rest: new Ably.Rest({ key: apiServicesEnv.ABLY_KEY, queryTime: true }), createdAt: now };
  }
  return timedClient.rest;
}

async function createTokenRequest(req: Request, params: Ably.TokenParams): Promise<Ably.TokenRequest> {
  try {
    return await getTimedClient().auth.createTokenRequest(params);
  } catch (err) {
    // Ably's time endpoint unreachable: the local clock is still the better bet
    // than refusing the token outright.
    timedClient = null;
    req.log.warn({ err }, 'Ably time query failed, signing token request with the local clock');
    return new Ably.Rest({ key: apiServicesEnv.ABLY_KEY }).auth.createTokenRequest(params);
  }
}

async function issueTokenRequest(req: Request, res: Response, capability: NonNullable<Ably.TokenParams['capability']>) {
  try {
    const tokenRequest = await createTokenRequest(req, { capability });
    return res.status(200).json(tokenRequest);
  } catch (err: any) {
    req.log.error({ err }, 'Failed to create Ably token request');
    return res.status(500).json({ success: false, message: err?.message ?? 'Failed to create Ably token' });
  }
}

// ---------------------------------------------------------------------------
// GET /api/v1/ably/token  — public web client
// ---------------------------------------------------------------------------

/**
 * Capabilities scoped to what the web app uses. Deliberately NO `subscribe` on
 * `logs` or on `register-customer`: clients only ever publish their own
 * diagnostics and session registration, and must not be able to read anyone
 * else's. (`register-customer` carries user agent, platform and language, so a
 * subscribe grant there let any visitor enumerate other visitors' sessions.)
 * Only the admin token below gets subscribe.
 *   - `logs`                  → publish (console mirroring)
 *   - `register-customer`     → publish (session registration)
 *   - `deposits-changes`      → subscribe (deposit cache invalidation)
 *   - `notifications-changes` → subscribe (notification feed invalidation)
 *
 * 200 TokenRequest · 500 ABLY_KEY missing / generation failed
 */
router.get('/token', async (req, res) => {
  req.log.info('GET /ably/token');
  return issueTokenRequest(req, res, {
    logs: ['publish'],
    'register-customer': ['publish'],
    'deposits-changes': ['subscribe'],
    'notifications-changes': ['subscribe'],
  });
});

// ---------------------------------------------------------------------------
// GET /api/v1/ably/admin-token  — admin dashboard (gated by ADMIN_SECRET)
// ---------------------------------------------------------------------------

/**
 * Admin monitoring token. Grants `subscribe` on `logs` so the dashboard can read
 * the aggregated client logs — a capability intentionally withheld from the
 * public token. Protected by the same `x-admin-secret` header the admin app
 * already sends on its write calls (open when ADMIN_SECRET is unset, dev only).
 *
 * 200 TokenRequest · 403 bad/missing secret · 500 ABLY_KEY missing / failed
 */
router.get('/admin-token', async (req, res) => {
  req.log.info('GET /ably/admin-token');
  if (!requireAdminSecret(req, res)) return;
  return issueTokenRequest(req, res, {
    logs: ['subscribe'],
    'register-customer': ['publish', 'subscribe'],
  });
});

export default router;
