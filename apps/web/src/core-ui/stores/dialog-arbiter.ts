import { useEffect } from 'react';
import { create } from 'zustand';

/**
 * Which self-opening dialog owns the screen right now, so two of them never
 * stack. The sheets that can open on their own while the user is signed in:
 *
 * - `cosign`: "Confirm on this device", a request that waits for this device's vote.
 * - `recovery`: "Protect your wallet" / "Get back into your wallet".
 * - `confirm`: "Confirm this operation", the SDK asking before a signature.
 * - `release-notes`: "What's new".
 *
 * Each host says whether it WANTS to be open ({@link useDialogClaim}) and shows
 * itself only when it is the one this module picks. The array below is the
 * priority: a pending approval and the recovery flow are the ones the rest
 * wait on (a signature cannot go through until they are done), a confirmation
 * comes next, and an announcement goes last.
 */
export const DIALOG_PRIORITY = ['cosign', 'recovery', 'confirm', 'release-notes'] as const;

export type DialogId = (typeof DIALOG_PRIORITY)[number];

/** Dialogs a user may be midway through; a newcomer never takes the screen from these. */
const STICKY: readonly DialogId[] = ['cosign', 'recovery'];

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

type DialogArbiterState = {
  wants: Record<DialogId, boolean>;
  active: DialogId | null;
  setWant: (id: DialogId, wants: boolean) => void;
};

const nobodyWants = () => Object.fromEntries(DIALOG_PRIORITY.map((id) => [id, false])) as Record<DialogId, boolean>;

const useDialogArbiterStore = create<DialogArbiterState>((set) => ({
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
