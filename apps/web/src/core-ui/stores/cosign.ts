import { create } from 'zustand';

/**
 * Whether Vaquita's approval sheet for a co-signed wallet (`CosignSheet`) is
 * open. It replaces the SDK's cosign modal (`modals.cosign: false` on
 * `PollarProvider`): `CosignHost` opens it when a request appears, and a flow
 * that knows one is coming (a ramp order waiting on this device) calls
 * `openCosign()` itself. A store, not context, so a caller can also wait for it
 * to close (`cosignClosed`) and carry on.
 */
type CosignSheetState = {
  open: boolean;
  /**
   * The sheet is checking an approval's effect, or showing that it did not
   * land. The request is usually gone from the pending list by then, so the
   * host must not close the sheet just because that list is empty.
   */
  holding: boolean;
  setHolding: (holding: boolean) => void;
  /**
   * Assets a flow is enabling right now (the Argentina deposit wanting ARS).
   * A trustline for an on-demand asset is hidden from this sheet unless it is
   * listed here, because only the flow that needs it should ask for it.
   */
  wantedAssets: readonly string[];
  setWantedAssets: (assets: readonly string[]) => void;
  openCosign: () => void;
  closeCosign: () => void;
};

export const useCosignStore = create<CosignSheetState>((set) => ({
  open: false,
  holding: false,
  setHolding: (holding) => set((state) => (state.holding === holding ? state : { holding })),
  wantedAssets: [],
  setWantedAssets: (wantedAssets) => set({ wantedAssets }),
  openCosign: () => set({ open: true }),
  closeCosign: () => set({ open: false }),
}));

/**
 * Say that a flow is enabling `code` in the wallet while `run` goes, so its
 * approval is shown instead of being held back as a sign-up leftover.
 */
export async function withAssetWanted<T>(code: string, run: () => Promise<T>): Promise<T> {
  const upper = code.toUpperCase();
  const { wantedAssets, setWantedAssets } = useCosignStore.getState();
  setWantedAssets([...wantedAssets, upper]);
  try {
    return await run();
  } finally {
    const current = useCosignStore.getState().wantedAssets;
    const at = current.indexOf(upper);
    useCosignStore.getState().setWantedAssets(at < 0 ? current : [...current.slice(0, at), ...current.slice(at + 1)]);
  }
}

export const openCosign = () => useCosignStore.getState().openCosign();

/** Resolves once the approval sheet closes, approved or not. */
export const cosignClosed = () =>
  new Promise<void>((resolve) => {
    if (!useCosignStore.getState().open) return resolve();
    const unsubscribe = useCosignStore.subscribe((state) => {
      if (state.open) return;
      unsubscribe();
      resolve();
    });
  });
