import type { CosignRequest } from '@pollar/core';
import { assetCode } from '../../../helpers/strings';

/**
 * What an approved cosign request really amounts to.
 *
 * A request that leaves the pending list is NOT proof its operation reached
 * the network: Pollar can settle it (relay 200, list empty) without the
 * transaction ever being submitted. So the sheet only calls an approval done
 * once its effect is seen, and for the one operation whose effect the app can
 * read cheaply (an asset enabled in the wallet) it checks that directly.
 *
 * - `failed`: the request ended refused, expired, or its submission failed.
 * - `pending`: Pollar has not finished the vote; it settles on its own.
 * - `verify-effect`: approved, but nothing proves the operation landed.
 * - `confirmed`: approved and, where the request says so, submitted.
 */
export type ApprovalVerdict = 'failed' | 'pending' | 'verify-effect' | 'confirmed';

export function approvalVerdict(request: Pick<CosignRequest, 'status' | 'operation' | 'submit'>): ApprovalVerdict {
  if (request.status === 'REJECTED' || request.status === 'EXPIRED' || request.status === 'FAILED') return 'failed';
  if (request.submit?.status === 'FAILED') return 'failed';
  if (request.submit?.status === 'SUCCESS') return 'confirmed';
  if (request.operation === 'change_trust') return 'verify-effect';
  return request.status === 'PENDING' ? 'pending' : 'confirmed';
}

/** The asset a `change_trust` request enables; USDC when the request does not say. */
export function changeTrustAssetCode(details: Record<string, unknown> | undefined): string {
  const pick = (value: unknown) => (typeof value === 'string' && value ? value : null);
  return assetCode(pick(details?.assetCode) ?? pick(details?.asset) ?? pick(details?.symbol) ?? 'USDC');
}

/** Does the wallet's asset list say this asset's trustline exists? Absent counts as no. */
export function trustlineEstablished(
  assets: ReadonlyArray<{ code: string; trustlineEstablished?: boolean }>,
  code: string,
): boolean {
  return assets.some((a) => a.code.toUpperCase() === code.toUpperCase() && a.trustlineEstablished === true);
}

export const EFFECT_CHECK_ATTEMPTS = 6;
export const EFFECT_CHECK_DELAY_MS = 3_000;

/**
 * Ask `check` until it says yes or the attempts run out: the network can take a
 * few seconds to show a transaction that did land, so one "no" is not an answer.
 * A check that throws counts as a no.
 */
export async function confirmEffect(
  check: () => Promise<boolean>,
  options: { attempts?: number; delayMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<boolean> {
  const attempts = options.attempts ?? EFFECT_CHECK_ATTEMPTS;
  const delayMs = options.delayMs ?? EFFECT_CHECK_DELAY_MS;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let i = 0; i < attempts; i += 1) {
    if (await check().catch(() => false)) return true;
    if (i < attempts - 1) await sleep(delayMs);
  }
  return false;
}
