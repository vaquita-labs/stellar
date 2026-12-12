import { isDeviceNotEnrolled, isWalletRecoveryRequired } from './walletReady';

/**
 * What to do when the wallet refuses the signature of the session login.
 *
 * A brand-new wallet answers some signatures with a conflict (HTTP 409) while
 * it is still settling: the account exists but the provider has not finished
 * its side. That is not a failure of the user's request, so the login asks
 * again after a short wait instead of giving up and leaving the vaquitag
 * unsaved. A refusal that is a decision (the user said no, the request
 * expired) or one that retrying cannot fix (this device is not enrolled, no
 * recovery method yet) is never retried.
 */
export type SignFailureKind =
  /** The wallet has no recovery method yet: the recovery sheet is the next step. */
  | 'recovery-required'
  /** This device is not one of the wallet's credentials. */
  | 'device-not-enrolled'
  /** The user or the wallet said no, or the request expired. Never retried. */
  | 'refused'
  /** The wallet is not ready yet, or the provider answered a conflict. Retried. */
  | 'transient'
  /** Anything else. Not retried. */
  | 'other';

type OutcomeLike = { code?: unknown; details?: unknown; message?: unknown; status?: unknown };

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Codes that mean the user (or the provider on their behalf) decided no. */
const REFUSED = /(CONFIRMATION_DECLINED|COSIGN_(REJECTED|EXPIRED|FAILED|TURNKEY_REJECTED|VERIFICATION_FAILED)|USER_(REJECTED|DECLINED|CANCEL))/i;

/** Codes the provider uses while a wallet is still settling. */
const TRANSIENT_CODES = new Set([
  'SDK_WALLET_NOT_READY',
  'SDK_COSIGN_GAS_PENDING',
  'SDK_COSIGN_UPSTREAM_ERROR',
  'SDK_COSIGN_CUSTODY_SWITCH_PENDING',
]);

/** A conflict that arrives without a known code: only its wording tells. */
const CONFLICT_WORDING = /\b409\b|conflict|already in progress|in progress|being (created|provisioned|prepared|set up)|not ready yet/i;

export function classifySignFailure(outcome: unknown): SignFailureKind {
  if (isWalletRecoveryRequired(outcome)) return 'recovery-required';
  if (isDeviceNotEnrolled(outcome)) return 'device-not-enrolled';
  const o = (outcome ?? {}) as OutcomeLike;
  const code = text(o.code);
  if (REFUSED.test(code)) return 'refused';
  if (TRANSIENT_CODES.has(code)) return 'transient';
  const wording = `${text(o.details)} ${text(o.message)}`;
  // An external wallet says no in its own words.
  if (!code && /declin|reject|denied|cancel/i.test(wording)) return 'refused';
  if (!code && CONFLICT_WORDING.test(wording)) return 'transient';
  // A code the app does not know, on a conflict: still the same class.
  if (/\b409\b|conflict/i.test(`${code} ${wording}`)) return 'transient';
  return 'other';
}

/** Waits (ms) before each retry of a transient refusal: about 35 seconds in all. */
export const SIGN_RETRY_DELAYS_MS: readonly number[] = [1_500, 3_000, 6_000, 10_000, 15_000];

/**
 * The wait before the next attempt, or null to stop. `retriesDone` is how many
 * retries already happened for this login.
 */
export function nextSignRetryDelay(kind: SignFailureKind, retriesDone: number): number | null {
  if (kind !== 'transient') return null;
  return SIGN_RETRY_DELAYS_MS[retriesDone] ?? null;
}

/** Code of the answer `authFetch` gives when the login itself failed, for the screen to explain. */
export const SESSION_FAILED_CODE = 'WALLET_SESSION_FAILED';

/** Why the login failed, in the terms a screen can word: no technical detail travels with it. */
export type SessionFailureReason = 'declined' | 'unavailable';

/** A refused signature is the user's choice; everything else is the wallet not answering in time. */
export const sessionFailureReason = (kind: SignFailureKind): SessionFailureReason =>
  kind === 'refused' ? 'declined' : 'unavailable';

/** The login failed after the policy above gave up. Carries only a reason, never provider text. */
export class WalletSessionFailedError extends Error {
  readonly reason: SessionFailureReason;
  constructor(reason: SessionFailureReason, message = 'The wallet could not sign in to Vaquita.') {
    super(message);
    this.name = 'WalletSessionFailedError';
    this.reason = reason;
  }
}
