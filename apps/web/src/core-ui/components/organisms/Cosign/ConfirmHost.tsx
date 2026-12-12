'use client';

import { usePollar } from '@pollar/react';
import { useEffect } from 'react';
import { isSigningPreApproved, signingIntentFor, useDialogClaim } from '../../../stores';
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
  const deferrable = confirmation !== null && signingIntentFor(confirmation.unsignedXdr) === 'session';
  // The login retried after a transient refusal and the user already confirmed
  // this exact sign-in a moment ago: answer it without a second dialog.
  const preApproved = deferrable && isSigningPreApproved(confirmation?.unsignedXdr);
  useEffect(() => {
    if (preApproved) confirmation?.confirm();
  }, [preApproved, confirmation]);

  // Two claims so the queue of startup modals only yields to the sign-in
  // confirmation, not to a confirmation inside a flow that already owns the screen.
  const sessionMine = useDialogClaim('session-confirm', deferrable && !preApproved);
  useDialogClaim('confirm', confirmation !== null && !deferrable);
  const shown = deferrable ? sessionMine : true;
  return <ConfirmSheet confirmation={shown && !preApproved ? confirmation : null} />;
}
