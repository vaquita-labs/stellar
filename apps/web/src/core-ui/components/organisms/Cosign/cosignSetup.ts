import type { CosignRequest } from '@pollar/core';
import { changeTrustAssetCode } from './cosignApproval';

/**
 * The wallet setup the provider asks this device to approve: the account itself
 * and the assets it will accept. Each one is a separate request, so a new user
 * met one dialog per asset. These helpers say which requests belong together
 * (one approval for all of them) and which are not for the user at sign-up.
 */

type RequestShape = Pick<CosignRequest, 'kind' | 'intent' | 'operation' | 'details'>;

/**
 * Assets whose sign-up request is hidden and left for the flow that needs them.
 *
 * Empty on purpose. Hiding a request does not remove it: it stays pending on the
 * provider until it expires, and the flows that ask "is anything still waiting
 * on this device?" (the bank deposit's `approveOnDevice`, the vaquitag screen)
 * read the raw pending list, so a hidden ARS request made them wait or ask the
 * user to try again for something that was never shown. Until the app stops
 * requesting ARS for everybody (the list of enabled assets is set in the wallet
 * provider's dashboard, not here), ARS is approved together with the rest of
 * the wallet setup in the single step below. Add a code here only once every
 * reader of the pending list ignores deferred requests too.
 */
export const ON_DEMAND_ASSETS: readonly string[] = [];

/** An account request or a trustline: the setup of the wallet, not a payment. */
export function isSetupRequest(request: RequestShape): boolean {
  if (request.kind === 'ACCOUNT') return true;
  if (request.intent === 'account_create' || request.intent === 'add_accounts') return true;
  return request.operation === 'create_account' || request.operation === 'change_trust';
}

/**
 * A trustline for an asset that only one flow needs (ARS, for a deposit from
 * Argentina) which nobody asked for right now. Hidden from the approval sheet
 * and left unanswered: the flow that needs it enables it itself, on demand.
 */
export function isDeferredAsset(
  request: RequestShape,
  wanted: readonly string[] = [],
  onDemand: readonly string[] = ON_DEMAND_ASSETS,
): boolean {
  if (request.operation !== 'change_trust') return false;
  const code = changeTrustAssetCode(request.details).toUpperCase();
  return onDemand.includes(code) && !wanted.map((w) => w.toUpperCase()).includes(code);
}

/** The requests the approval sheet is about: everything except the deferred assets. */
export function visibleRequests<T extends RequestShape>(
  pending: readonly T[],
  wanted: readonly string[] = [],
  onDemand: readonly string[] = ON_DEMAND_ASSETS,
): T[] {
  return pending.filter((request) => !isDeferredAsset(request, wanted, onDemand));
}

/**
 * The setup requests to approve in one step when the first one waiting is a
 * setup request: all the setup requests visible now, account first, then
 * assets. Empty when the first is anything else (a transfer is never batched).
 */
export function setupBatch<T extends RequestShape>(visible: readonly T[]): T[] {
  if (visible.length === 0 || !isSetupRequest(visible[0])) return [];
  const setup = visible.filter(isSetupRequest);
  return [...setup.filter((r) => r.kind === 'ACCOUNT' || r.operation === 'create_account'), ...setup.filter((r) => !(r.kind === 'ACCOUNT' || r.operation === 'create_account'))];
}

/** The assets a batch enables, for the check that they landed. */
export function batchTrustAssets(batch: readonly RequestShape[]): string[] {
  return batch.filter((r) => r.operation === 'change_trust').map((r) => changeTrustAssetCode(r.details));
}
