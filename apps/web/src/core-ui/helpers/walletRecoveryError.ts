/**
 * Clasifica el error que devuelve el proveedor de la billetera (vía Pollar) en
 * la pantalla de recuperación, para no mostrar su texto crudo
 * (`turnkey: … (status=401)`).
 *
 * El SDK no distingue el código OTP vencido de otro rechazo: todo llega como
 * `SDK_COSIGN_TURNKEY_REJECTED` y el motivo viaja en `body.message`. Por eso el
 * OTP se reconoce por un match acotado del texto (OTP + vencido/inválido).
 */

export const PROVIDER_REFUSED_CODE = 'SDK_COSIGN_TURNKEY_REJECTED';

export type RecoveryErrorKind = 'otp-invalid' | 'provider-refused' | null;

const rawMessage = (err: unknown): string => {
  if (typeof err !== 'object' || err === null) return '';
  const e = err as { body?: { message?: unknown }; message?: unknown };
  const parts = [e.body?.message, e.message].filter((m): m is string => typeof m === 'string');
  return parts.join(' ');
};

export const isOtpInvalidMessage = (message: string): boolean =>
  /\b(otp|code)\b/i.test(message) && /(expired|invalid|incorrect|wrong|mismatch)/i.test(message);

export function recoveryErrorKind(err: unknown): RecoveryErrorKind {
  if (typeof err !== 'object' || err === null) return null;
  const code = (err as { code?: unknown }).code;
  if (code !== PROVIDER_REFUSED_CODE) return null;
  return isOtpInvalidMessage(rawMessage(err)) ? 'otp-invalid' : 'provider-refused';
}
