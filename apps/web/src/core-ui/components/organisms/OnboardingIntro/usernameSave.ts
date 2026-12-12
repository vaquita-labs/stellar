import { SESSION_FAILED_CODE } from '@/networks/stellar/sessionSignRetry';
import { isWalletRecoveryRequired } from '@/networks/stellar/walletReady';

/** What `saveNickname` answers: the API's own message plus the session failure code `authFetch` adds. */
export type NicknameSaveResult = { success: boolean; message?: string; code?: string; reason?: string };

/**
 * What the vaquitag screen does with the answer of the save.
 *
 * - `saved`: done.
 * - `recovery`: the wallet needs its first recovery method; the name is held
 *   and saved when that sheet closes.
 * - `taken`: a real collision on the name.
 * - `declined`: the sign-in confirmation was not accepted.
 * - `unavailable`: the wallet did not sign in time (still settling).
 * - `other`: the API's own refusal, shown as a toast.
 */
export type NicknameSaveVerdict = 'saved' | 'recovery' | 'taken' | 'declined' | 'unavailable' | 'other';

export function nicknameSaveVerdict(result: NicknameSaveResult): NicknameSaveVerdict {
  if (result.success) return 'saved';
  if (isWalletRecoveryRequired(result.message)) return 'recovery';
  if (result.code === SESSION_FAILED_CODE) return result.reason === 'declined' ? 'declined' : 'unavailable';
  // Only a real collision marks the name taken: an auth or provisioning
  // failure used to land here too, so a brand-new account looked like the
  // vaquitag was unavailable.
  if (/already in use/i.test(result.message ?? '')) return 'taken';
  return 'other';
}

/** Should the held name be saved again now? The recovery sheet was open and just closed. */
export function shouldResumeHeldSave(held: string | null, wasOpen: boolean, isOpen: boolean): boolean {
  return held !== null && wasOpen && !isOpen;
}
