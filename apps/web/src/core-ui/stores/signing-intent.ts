/**
 * What a signature the app itself asked for is FOR, keyed by the unsigned XDR.
 *
 * The SDK's confirmation (`usePollar().confirmations`) carries the envelope but
 * not the reason, so "Confirm this operation" could not say what was being
 * signed. The caller that knows (the session login signing its challenge)
 * registers the XDR here before asking, and `ConfirmSheet` looks it up.
 * Plain module state: it is read when the sheet renders, never subscribed to.
 */
export type SigningIntent = 'session';

const intents = new Map<string, SigningIntent>();
const MAX_INTENTS = 20;

/**
 * Entries are kept after the call ends: a login that timed out while its
 * confirmation waited behind another sheet leaves that confirmation pending in
 * the SDK, and it must still read as a session sign-in when it finally shows.
 * Challenges are single-use, so the map only needs a bound, not a cleanup.
 */
export function declareSigningIntent(unsignedXdr: string, intent: SigningIntent): void {
  intents.set(unsignedXdr, intent);
  while (intents.size > MAX_INTENTS) intents.delete(intents.keys().next().value as string);
}

export const signingIntentFor = (unsignedXdr: string | undefined): SigningIntent | null =>
  (unsignedXdr && intents.get(unsignedXdr)) || null;
