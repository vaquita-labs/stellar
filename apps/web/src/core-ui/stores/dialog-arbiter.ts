import { useEffect } from 'react';
import { create } from 'zustand';

/**
 * Which self-opening dialog owns the screen right now, so two of them never
 * stack. The sheets that can open on their own while the user is signed in:
 *
 * - `custody`: the mandatory "move your wallet to this device" sheet.
 * - `cosign`: "Confirm on this device", a request that waits for this device's vote.
 * - `recovery`: "Protect your wallet" / "Get back into your wallet".
 * - `session-confirm`: "Sign in to Vaquita", the confirmation the app itself
 *   asks for in the background right after login.
 * - `confirm`: "Confirm this operation", the SDK asking before any other signature.
 * - `release-notes`: "What's new".
 *
 * Each host says whether it WANTS to be open ({@link useDialogClaim}) and shows
 * itself only when it is the one this module picks. The array below is the
 * priority: the wallet move, a pending approval and the recovery flow are the
 * ones the rest wait on (a signature cannot go through until they are done),
 * the sign-in confirmation and any other confirmation come next, and an
 * announcement goes last.
 *
 * The modals that open on their own when the app starts (`auto-modals.ts`) are
 * a queue of their own, but none of them may open while a dialog from this
 * list is on screen: see {@link autoModalsMayOpen}.
 */
export const DIALOG_PRIORITY = ['custody', 'cosign', 'recovery', 'session-confirm', 'confirm', 'release-notes'] as const;

export type DialogId = (typeof DIALOG_PRIORITY)[number];

/** Dialogs a user may be midway through; a newcomer never takes the screen from these. */
const STICKY: readonly DialogId[] = ['custody', 'cosign', 'recovery'];

/**
 * The dialog that should be visible, given who wants to be and who already is.
 * A sticky dialog on screen keeps it (the recovery screen holds a code the user
 * is typing, so an approval arriving must not unmount it); a confirmation or an
 * announcement gives way to anything above it.
 */
export function pickActiveDialog(wants: Record<DialogId, boolean>, current: DialogId | null): DialogId | null {
  if (current && wants[current] && STICKY.includes(current)) return current;
  return DIALOG_PRIORITY.find((id) => wants[id]) ?? null;
}

/**
 * May a self-opening modal from the startup queue (`auto-modals.ts`) open now?
 * Not while any dialog of this module is on screen, so the sign-in confirmation
 * and the received-money notice never stack. The release notes are the one
 * exception: they are part of both queues (last in the startup one, last here),
 * and gate themselves through the claim.
 */
export function autoModalsMayOpen(active: DialogId | null): boolean {
  return active === null || active === 'release-notes';
}

type DialogArbiterState = {
  wants: Record<DialogId, boolean>;
  active: DialogId | null;
  setWant: (id: DialogId, wants: boolean) => void;
};

const nobodyWants = () => Object.fromEntries(DIALOG_PRIORITY.map((id) => [id, false])) as Record<DialogId, boolean>;

export const useDialogArbiterStore = create<DialogArbiterState>((set) => ({
  wants: nobodyWants(),
  active: null,
  setWant: (id, wants) =>
    set((state) => {
      if (state.wants[id] === wants) return state;
      const next = { ...state.wants, [id]: wants };
      return { wants: next, active: pickActiveDialog(next, state.active) };
    }),
}));

/**
 * Declare whether this dialog wants the screen and find out if it has it.
 * Render the dialog open only while this returns true.
 */
export const useDialogClaim = (id: DialogId, wants: boolean): boolean => {
  const setWant = useDialogArbiterStore((state) => state.setWant);
  const mine = useDialogArbiterStore((state) => state.active === id);

  useEffect(() => {
    setWant(id, wants);
  }, [id, wants, setWant]);
  useEffect(() => () => setWant(id, false), [id, setWant]);

  return wants && mine;
};

/** Is the screen free for a modal from the startup queue? See {@link autoModalsMayOpen}. */
export const useAutoModalsMayOpen = (): boolean => useDialogArbiterStore((state) => autoModalsMayOpen(state.active));
