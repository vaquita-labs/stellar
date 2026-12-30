import { type NextFunction, type Request, type RequestHandler, type Response, Router } from 'express';
import { v4 } from 'uuid';
import {
  confirmDepositWithTx,
  countOpenPositionsByLockPeriod,
  createDepositByNames,
  creteConfirmWithdrawal,
  creteWithdrawal,
  dataToDepositResponseDTOTotalDepositsResponseDTO,
  depositSchema,
  failDepositWithTx,
  getCachedDepositsByNetworkIdWalletAddress,
  getDepositsById,
  getDepositsByNetworkId,
  getDummyApyData,
  getNextDepositNonce,
  getNetworkById,
  getWithdrawalByTransactionHash,
  isAcceptableDepositNonce,
  getNetworkByName,
  grantDepositCoinsForWallet,
  getStellarApyData,
  getTokenBySymbol,
  getVaultApy,
  getTokenNetworkByNetworkIdTokenId,
  isStellarNetworkName,
  listPoolContractIds,
  MIN_USDC_AMOUNT,
  reconcileFromTransaction,
  sendError,
  sendSuccess,
  verifyTxSucceeded,
  toDepositResponseDTO,
  tryParsePoolError,
  verifyDepositTransactionForRow,
  verifyWithdrawTransactionForRow,
} from '@vaquita/shared';
import { requireAdminSecret } from '../../lib/adminSecret';
import { getSessionWallet, isValidWalletAddress, requireSessionWallet, requireWalletSession } from '../../lib/walletAuth';
import { refreshWalletBalanceAfterEvent } from '../../lib/walletBalanceRefresh';

const TX_HASH_RE = /^[0-9a-f]{64}$/i;
const isTxHash = (value: unknown): value is string => typeof value === 'string' && TX_HASH_RE.test(value);

/**
 * Returns a typed VaquitaPoolError response when `err` is a recognised contract
 * error, or `null` so the caller can fall back to a generic sendError.
 */
function poolErrorResponse(res: Response, err: unknown): ReturnType<typeof res.json> | null {
  const poolErr = tryParsePoolError(err);
  if (!poolErr) return null;
  return res.status(poolErr.httpStatus).json({
    status: 'error',
    message: poolErr.message,
    errorCode: poolErr.code,
  });
}

const router = Router();

// `requireWalletSession` is typed for a `{ walletAddress }`-only route; these
// routes also carry `:networkName`, so widen its params type to match.
const walletSession = requireWalletSession as unknown as RequestHandler<{ networkName: string; walletAddress: string }>;

const asyncHandler = <
  P = any,
  ResBody = any,
  ReqBody = any,
  ReqQuery = any
>(
  fn: (req: Request<P, ResBody, ReqBody, ReqQuery>, res: Response, next: NextFunction) => Promise<any>,
): RequestHandler<P, ResBody, ReqBody, ReqQuery> =>
  async (req, res, next) => {
    try {
      await fn(req, res, next);
    } catch (err) {
      req.log.error({ err }, 'Unhandled error in deposit route handler');
      next(err);
    }
  };

router.post('/', asyncHandler(async (req, res) => {
  req.log.info('POST /deposit');

  const { data, success, error } = depositSchema.safeParse(req.body);

  if (!success || !data) {
    req.log.warn({ err: error?.format?.() ?? error }, 'Invalid deposit payload');
    return sendError(res, 'Payload inválido', error, 400);
  }

  if (!isValidWalletAddress(data.walletAddress)) {
    return sendError(res, 'walletAddress must be a valid Stellar account', null, 400);
  }
  if (data.nonce != null) {
    // Bounded by the wallet's next nonce: see isAcceptableDepositNonce.
    const { data: next, error: nextError } = await getNextDepositNonce(data.walletAddress);
    if (nextError || !next) {
      req.log.error({ err: nextError, walletAddress: data.walletAddress }, 'Failed to compute next deposit nonce');
      return sendError(res, 'Failed to validate nonce', nextError, 500);
    }
    if (!isAcceptableDepositNonce(data.nonce, next.nonce)) {
      req.log.warn({ walletAddress: data.walletAddress, nonce: data.nonce, next: next.nonce }, 'Rejected deposit nonce');
      return sendError(res, 'Invalid nonce', { nextNonce: next.nonce }, 400);
    }
  }

  const childLog = req.log.child({
    walletAddress: data.walletAddress,
    networkName: data.networkName,
    tokenSymbol: data.tokenSymbol,
    amount: data.amount,
    lockPeriod: data.lockPeriod,
  });

  let result;
  try {
    result = await createDepositByNames(
      'initial-tx-' + v4(),
      data.amount,
      data.walletAddress,
      data.networkName,
      data.tokenSymbol,
      data.lockPeriod,
      data.vaquitaContract,
      data.nonce,
    );
  } catch (err) {
    childLog.error({ err }, 'createDepositByNames threw');
    return poolErrorResponse(res, err) ?? sendError(res, (err as Error)?.message ?? 'Failed to create deposit', err, 500);
  }

  if (result.error) {
    childLog.error({ err: result.error }, 'Failed to insert deposit');
    return sendError(res, 'Error on inserting deposit', result.error, 500);
  }

  childLog.info({ depositId: result.data?.id }, 'Deposit inserted');
  return sendSuccess(res, result.data, 'success inserted');
}));

router.post('/confirm', asyncHandler(async (req, res) => {
  const { id, txHash, depositIdHex, transactionRaw } = req.body ?? {};
  req.log.info({ id, txHash, depositIdHex }, 'POST /deposit/confirm');

  if (!id || !isTxHash(txHash)) {
    req.log.warn({ id, txHash }, 'Missing id or malformed txHash');
    return sendError(res, 'Missing id or malformed txHash', null, 400);
  }

  // A deposit row marked confirmed is the position the user sees and withdraws
  // against, so the transaction has to have landed. Anything short of SUCCESS
  // leaves the row untouched — the client can retry, or mark it failed.
  const verdict = await verifyTxSucceeded(txHash);
  if (verdict !== 'SUCCESS') {
    req.log.warn({ id, txHash, verdict }, 'Deposit transaction not confirmed on chain');
    return sendError(res, 'Deposit transaction is not confirmed on chain', { verdict }, 409);
  }

  // Landing is not enough: this route has no session, so the transaction must be
  // THIS row's deposit (pool, owner, nonce, amount). Otherwise any successful
  // hash on the network confirmed any row.
  const check = await verifyDepositTransactionForRow(Number(id), txHash);
  if (!check.ok) {
    req.log.warn({ id, txHash, reason: check.reason }, 'Deposit transaction does not match the row');
    return sendError(res, check.reason, null, check.status);
  }
  if (depositIdHex && String(depositIdHex).toLowerCase() !== check.event.depositId) {
    req.log.warn({ id, depositIdHex, chainDepositId: check.event.depositId }, 'Client depositIdHex differs from chain');
  }

  // The position id comes from the event, never from the request body.
  const result = await confirmDepositWithTx(Number(id), check.event.depositId, txHash, transactionRaw);

  if (result.error) {
    req.log.error({ err: result.error, id, txHash }, 'Failed to confirm deposit');
    return sendError(res, 'Error on confirming deposit', result.error, 500);
  }

  req.log.info({ id, txHash }, 'Deposit confirmed');
  refreshWalletBalanceAfterEvent(result.data?.walletAddress, req.log, 'deposit-confirm');

  // Only the call that actually moved the row from initiated to confirmed pays.
  // `deposits` has no unique transaction hash, so a client retry and the
  // reconciler repairing a row both reach this handler on a deposit that is
  // already confirmed — gating on getting here instead would pay for it again
  // each time. Detached: a coin the ledger refused must not fail a deposit the
  // chain accepted.
  if (result.transitioned && result.data) {
    const { walletAddress, amount } = result.data;
    void grantDepositCoinsForWallet(walletAddress, Number(amount))
      .then((coins) => {
        if (coins > 0) req.log.info({ id, walletAddress, coins }, 'Deposit coins granted');
      })
      .catch((err) => req.log.warn({ err, id, walletAddress }, 'Failed to grant deposit coins'));
  }

  return sendSuccess(res, true, 'success confirmed');
}));

router.post('/fail', asyncHandler(async (req, res) => {
  const { id, txHash, depositIdHex, transactionRaw } = req.body ?? {};
  req.log.info({ id, txHash, depositIdHex }, 'POST /deposit/fail');

  if (!id) {
    req.log.warn({ id }, 'Missing id');
    return sendError(res, 'Missing id', null, 400);
  }

  const result = await failDepositWithTx(Number(id), depositIdHex, txHash, transactionRaw);

  if (result.error) {
    req.log.error({ err: result.error, id, txHash }, 'Failed to mark deposit as failed');
    return sendError(res, 'Error on failing deposit', result.error, 500);
  }
  if (result.notInitiated) {
    req.log.warn({ id, txHash }, 'Refused to fail a deposit that is not initiated');
    return sendError(res, 'Only an initiated deposit can be marked as failed', null, 409);
  }

  req.log.info({ id, txHash }, 'Deposit marked as failed');
  return sendSuccess(res, true, 'success confirmed');
}));

/**
 * Gate for the two withdrawal writers. Like `/confirm`, they carry no session,
 * so the hash must be a landed transaction whose pool `withdraw` event closes
 * this row's position — otherwise anyone could close anybody's position in the
 * app (and the owner would lose the screen they withdraw from). Sends the error
 * response itself and returns false when the claim does not hold.
 */
const verifyWithdrawClaim = async (
  req: Request,
  res: Response,
  depositId: unknown,
  txHash: unknown,
): Promise<boolean> => {
  if (!depositId || !isTxHash(txHash)) {
    req.log.warn({ depositId, txHash }, 'Missing depositId or malformed txHash');
    sendError(res, 'Missing depositId or malformed txHash', null, 400);
    return false;
  }
  const verdict = await verifyTxSucceeded(txHash);
  if (verdict !== 'SUCCESS') {
    req.log.warn({ depositId, txHash, verdict }, 'Withdraw transaction not confirmed on chain');
    sendError(res, 'Withdraw transaction is not confirmed on chain', { verdict }, 409);
    return false;
  }
  const check = await verifyWithdrawTransactionForRow(Number(depositId), txHash);
  if (!check.ok) {
    req.log.warn({ depositId, txHash, reason: check.reason }, 'Withdraw transaction does not match the row');
    sendError(res, check.reason, null, check.status);
    return false;
  }
  return true;
};

router.post('/withdraw', asyncHandler(async (req, res) => {
  const { depositId, txHash, transactionRaw } = req.body ?? {};
  req.log.info({ depositId, txHash }, 'POST /deposit/withdraw');

  if (!(await verifyWithdrawClaim(req, res, depositId, txHash))) return;

  // Mínimo 1 USDC: no se retira una posición por debajo del mínimo (mismo piso que
  // el depósito). El retiro saca la posición entera, así que validamos su monto.
  const { data: positionToWithdraw } = await getDepositsById(Number(depositId));
  if (positionToWithdraw && positionToWithdraw.amount < MIN_USDC_AMOUNT) {
    req.log.warn(
      { depositId, amount: positionToWithdraw.amount },
      'Withdrawal below minimum',
    );
    return sendError(res, `El retiro mínimo es ${MIN_USDC_AMOUNT} USDC`, null, 400);
  }

  const result = await creteWithdrawal({
    depositId: Number(depositId),
    transactionHash: txHash,
    transactionEventRaw: transactionRaw,
  });

  if (result.error) {
    req.log.error({ err: result.error, depositId, txHash }, 'Failed to create withdrawal');
    return sendError(res, 'Error inserting withdrawal', result.error, 500);
  }

  req.log.info({ depositId, txHash }, 'Withdrawal created');
  return sendSuccess(res, true, 'success confirmed');
}));

router.post('/withdraw-confirm', asyncHandler(async (req, res) => {
  const { depositId, txHash, transactionRaw } = req.body ?? {};
  req.log.info({ depositId, txHash }, 'POST /deposit/withdraw-confirm');

  if (!(await verifyWithdrawClaim(req, res, depositId, txHash))) return;

  // A retry of the same hash is not a second withdrawal.
  const { data: existing } = await getWithdrawalByTransactionHash(txHash);
  if (existing && existing.depositId === Number(depositId)) {
    req.log.info({ depositId, txHash }, 'Withdrawal already recorded');
    return sendSuccess(res, true, 'success confirmed');
  }

  const result = await creteConfirmWithdrawal({
    depositId: Number(depositId),
    transactionHash: txHash,
    transactionEventRaw: transactionRaw,
  });

  if (result.error) {
    req.log.error({ err: result.error, depositId, txHash }, 'Failed to confirm withdrawal');
    return sendError(res, 'Error confirming withdrawal', result.error, 500);
  }

  req.log.info({ depositId, txHash }, 'Withdrawal confirmed');
  refreshWalletBalanceAfterEvent(result.data?.deposit.walletAddress, req.log, 'withdraw-confirm');
  return sendSuccess(res, true, 'success confirmed');
}));

router.post('/reconcile-transaction', asyncHandler(async (req, res) => {
  const { txHash } = req.body ?? {};
  req.log.info({ txHash }, 'POST /deposit/reconcile-transaction');

  if (typeof txHash !== 'string' || !/^[0-9a-f]{64}$/i.test(txHash)) {
    req.log.warn({ txHash }, 'Missing or malformed txHash');
    return sendError(res, 'Missing or malformed txHash', null, 400);
  }

  // The whole withdraw runs in the browser tab: build, sign, submit, poll, then
  // report back. A reload between the broadcast and that last call closes the
  // position on chain and leaves the row open, and retrying the withdraw then
  // fails with PositionNotFound because the on-chain key is already gone. The
  // client detects that mismatch itself and posts the hash it found here.
  //
  // Only the hash is taken from the request. Everything written comes from
  // re-reading the transaction on chain, so this cannot record a movement that
  // did not happen, and it is why the endpoint needs no more authority than its
  // siblings on this router.
  const contractIds = await listPoolContractIds();
  const outcome = await reconcileFromTransaction(txHash, { contractIds });

  if (outcome.verdict !== 'SUCCESS') {
    req.log.warn({ txHash, verdict: outcome.verdict }, 'Transaction not confirmed on chain');
    return sendError(res, 'Transaction is not confirmed on chain', { verdict: outcome.verdict }, 409);
  }

  req.log.info(
    {
      txHash,
      poolEvents: outcome.poolEvents,
      withdrawals: outcome.appliedWithdrawalRepairs,
      ambiguous: outcome.ambiguousEvents,
    },
    'Transaction reconciled',
  );
  return sendSuccess(res, outcome, 'success reconciled');
}));

router.get('/network/:networkName/wallet/:walletAddress', walletSession, asyncHandler(async (req, res) => {
  const { networkName, walletAddress } = req.params;
  req.log.info({ networkName, walletAddress }, 'GET /deposit/network/:networkName/wallet/:walletAddress');

  const { data: networkData, error: networkError } = await getNetworkByName(networkName);
  if (networkError || !networkData) {
    req.log.error({ err: networkError, networkName }, 'Network not found');
    return sendError(res, 'Network not found', networkError, 404);
  }

  const { data, error } = await getCachedDepositsByNetworkIdWalletAddress(networkData.id, walletAddress);

  if (error) {
    req.log.error({ err: error, networkId: networkData.id, walletAddress }, 'Failed to fetch deposits');
    return sendError(res, 'error on get deposits', error, 500);
  }

  const response = await dataToDepositResponseDTOTotalDepositsResponseDTO(networkData, data, false, false);
  return sendSuccess(res, response, '');
}));

router.get('/network/:networkName/token/:tokenSymbol/lockPeriod/:lockPeriod/apy', asyncHandler(async (req, res) => {
  const { networkName, tokenSymbol, lockPeriod } = req.params;
  req.log.info({ networkName, tokenSymbol, lockPeriod }, 'GET /deposit/.../apy');

  const { data: networkData, error: networkError } = await getNetworkByName(networkName);
  if (networkError || !networkData) {
    req.log.error({ err: networkError, networkName }, 'Network not found');
    return sendError(res, 'Network not found', networkError, 404);
  }

  const { data: tokenData, error: tokenError } = await getTokenBySymbol(tokenSymbol);
  if (tokenError || !tokenData) {
    req.log.error({ err: tokenError, tokenSymbol }, 'Token not found');
    return sendError(res, 'Token not found', tokenError, 404);
  }

  const { data: tokenNetworkData, error: tokenNetworkError } =
    await getTokenNetworkByNetworkIdTokenId(networkData.id, tokenData.id);
  if (tokenNetworkError || !tokenNetworkData) {
    req.log.error(
      { err: tokenNetworkError, networkId: networkData.id, tokenId: tokenData.id },
      'Token on network not found',
    );
    return sendError(res, 'Token on network not found', tokenNetworkError, 404);
  }

  let response: Record<string, unknown> = {};
  if (isStellarNetworkName(networkData.name)) {
    // Headline protocolApy: the vault's current on-chain rate (+ on-chain period for vaquitaApy).
    // Locked funds are forwarded to the DeFindex vault by the pool contract, so the
    // vault's own APY is the rate that describes them; per-deposit yield is the
    // share/NAV read in `getBlendInterest`.
    response = await getStellarApyData(networkData, Number(lockPeriod), tokenNetworkData);
  } else if (networkData.name === 'Dummy') {
    response = getDummyApyData(Number(lockPeriod));
  } else {
    req.log.warn({ networkName: networkData.name }, 'No APY provider for network');
  }

  // Social-proof numbers the portfolio shows instead of the (misleading) APY:
  // reward pool comes from the payload above; open-position count is DB-derived.
  response.openPositions = await countOpenPositionsByLockPeriod(Number(lockPeriod));

  return sendSuccess(res, response, '');
}));

// The flexible (no-lock) position's rate. It sits in the same DeFindex vault the
// pool forwards locked funds into, so this is the per-term endpoint's protocolApy
// without the on-chain period read that only a lock period has.
router.get('/network/:networkName/token/:tokenSymbol/vault/apy', asyncHandler(async (req, res) => {
  const { networkName, tokenSymbol } = req.params;
  req.log.info({ networkName, tokenSymbol }, 'GET /deposit/.../vault/apy');

  const { data: networkData, error: networkError } = await getNetworkByName(networkName);
  if (networkError || !networkData) {
    req.log.error({ err: networkError, networkName }, 'Network not found');
    return sendError(res, 'Network not found', networkError, 404);
  }

  const { data: tokenData, error: tokenError } = await getTokenBySymbol(tokenSymbol);
  if (tokenError || !tokenData) {
    req.log.error({ err: tokenError, tokenSymbol }, 'Token not found');
    return sendError(res, 'Token not found', tokenError, 404);
  }

  const { data: tokenNetworkData, error: tokenNetworkError } =
    await getTokenNetworkByNetworkIdTokenId(networkData.id, tokenData.id);
  if (tokenNetworkError || !tokenNetworkData) {
    req.log.error(
      { err: tokenNetworkError, networkId: networkData.id, tokenId: tokenData.id },
      'Token on network not found',
    );
    return sendError(res, 'Token on network not found', tokenNetworkError, 404);
  }

  if (!isStellarNetworkName(networkData.name)) {
    req.log.warn({ networkName: networkData.name }, 'No vault APY provider for network');
    return sendSuccess(res, { protocolApy: 0, lendingMarketName: '' }, '');
  }

  return sendSuccess(res, await getVaultApy(networkData, tokenNetworkData), '');
}));

router.get('/network/:networkName/wallet/:walletAddress/complete', walletSession, asyncHandler(async (req, res) => {
  const { networkName, walletAddress } = req.params;
  req.log.info({ networkName, walletAddress }, 'GET /deposit/.../complete');

  const { data: networkData, error: networkError } = await getNetworkByName(networkName);
  if (networkError || !networkData) {
    req.log.error({ err: networkError, networkName }, 'Network not found');
    return sendError(res, 'Network not found', networkError, 404);
  }

  const { data, error } = await getCachedDepositsByNetworkIdWalletAddress(networkData.id, walletAddress);

  if (error) {
    req.log.error({ err: error, networkId: networkData.id, walletAddress }, 'Failed to fetch deposits');
    return sendError(res, 'error on get deposits', error, 500);
  }

  const response = await dataToDepositResponseDTOTotalDepositsResponseDTO(networkData, data, false, true);
  return sendSuccess(res, response, '');
}));

router.get('/next-nonce/wallet/:walletAddress', walletSession, asyncHandler(async (req, res) => {
  const { walletAddress } = req.params;
  req.log.info({ walletAddress }, 'GET /deposit/next-nonce/wallet/:walletAddress');

  if (!walletAddress) {
    return sendError(res, 'Missing walletAddress', null, 400);
  }

  const { data, error } = await getNextDepositNonce(walletAddress);
  if (error || !data) {
    req.log.error({ err: error, walletAddress }, 'Failed to compute next deposit nonce');
    return sendError(res, 'Failed to compute next nonce', error, 500);
  }

  // { nonce: "<u64 as string>" }
  return sendSuccess(res, data, '');
}));

router.get('/:id', requireSessionWallet, asyncHandler<{ id: string }>(async (req, res) => {
  const { id } = req.params;
  req.log.info({ id }, 'GET /deposit/:id');

  const tempCache = {};

  const { data: deposit, error: depositError } = await getDepositsById(+id);

  if (depositError || !deposit) {
    req.log.error({ err: depositError, id }, 'Deposit not found');
    return sendError(res, 'Deposit not found', depositError, 404);
  }

  // Deposit ids are sequential, so anyone could walk them. Another wallet's
  // deposit answers exactly like a missing one.
  if (deposit.wallet_address !== getSessionWallet(res)) {
    req.log.warn({ id }, 'Deposit requested by a wallet that does not own it');
    return sendError(res, 'Deposit not found', null, 404);
  }

  const { data: networkData, error: networkError } = await getNetworkById(deposit.network_id);

  if (networkError || !networkData) {
    req.log.error({ err: networkError, networkId: deposit.network_id }, 'Network not found for deposit');
    return sendError(res, 'Network not found', networkError, 404);
  }

  const { data: tokenNetworkData, error: tokenNetworkError } =
    await getTokenNetworkByNetworkIdTokenId(deposit.network_id, deposit.token_id);

  if (tokenNetworkError) {
    req.log.error(
      { err: tokenNetworkError, networkId: deposit.network_id, tokenId: deposit.token_id },
      'Failed to fetch token-network for deposit',
    );
    return sendError(res, 'Failed to fetch token-network', tokenNetworkError, 500);
  }

  const depositResponse = await toDepositResponseDTO(deposit, networkData, tokenNetworkData, tempCache);
  return sendSuccess(res, depositResponse, '');
}));

router.get('/admin/network/:networkName/complete', asyncHandler(async (req, res) => {
  // Every user's deposits: team only, reached through the admin app's proxy.
  if (!requireAdminSecret(req, res)) return;
  const { networkName } = req.params;
  req.log.info({ networkName }, 'GET /deposit/admin/network/:networkName/complete');

  const { data: networkData, error: networkError } = await getNetworkByName(networkName);

  if (networkError || !networkData) {
    req.log.error({ err: networkError, networkName }, 'Network not found');
    return sendError(res, 'Network not found', networkError, 404);
  }

  const { data, error } = await getDepositsByNetworkId(networkData.id);

  if (error) {
    req.log.error({ err: error, networkId: networkData.id }, 'Failed to fetch deposits');
    return sendError(res, 'error on get deposits', error, 500);
  }

  const response = await dataToDepositResponseDTOTotalDepositsResponseDTO(networkData, data, true, true);
  return sendSuccess(res, response, '');
}));

export default router;