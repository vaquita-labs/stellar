'use client';

import { usePollar } from '@pollar/react';
import { signingIntentFor, useDialogClaim } from '../../../stores';
import { ConfirmSheet } from './ConfirmSheet';

/**
 * Shows the first transaction confirmation the SDK is waiting on, one at a
 * time, in Vaquita's own sheet. A signing call does not go on until the user
 * answers; with the SDK's prompt hidden, this is what answers it.
 */
export function ConfirmHost() {
  const { confirmations } = usePollar();
  const confirmation = confirmations[0] ?? null;
  // Only the session login waits behind an approval or the recovery screen:
  // the app asks for it in the background and the SDK keeps the call waiting,
  // so deferring it loses nothing. Any other confirmation belongs to something
  // the user is doing right now, possibly from inside one of those sheets (a
  // retry that enables an asset): hiding it would leave that action hanging.
  const mine = useDialogClaim('confirm', confirmation !== null);
  const deferrable = signingIntentFor(confirmation?.unsignedXdr) === 'session';
  return <ConfirmSheet confirmation={mine || !deferrable ? confirmation : null} />;
}
