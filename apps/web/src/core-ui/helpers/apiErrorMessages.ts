/**
 * Traduce los `code` estables que devuelve la API a texto del idioma de la app.
 *
 * El `error`/`message` del server viaja en inglés y solo existe por
 * compatibilidad: la pantalla nunca debe imprimirlo cuando hay traducción.
 * Un código desconocido (o ausente) cae a un mensaje genérico traducido.
 */

type Translate = (key: string, options?: Record<string, unknown>) => string;

const PROFILE_FIELD_CODES = [
  'nickname_required',
  'nickname_invalid_format',
  'nickname_not_allowed',
  'nickname_taken',
  'email_required',
  'email_too_long',
  'invalid_email',
  'email_taken',
] as const;

const SAVED_WALLET_CODES = [
  'label_required',
  'label_too_long',
  'address_required',
  'address_too_long',
  'address_has_spaces',
  'memo_too_long',
  'network_required',
  'network_unsupported',
  'already_saved',
  'not_found',
  'profile_not_found',
] as const;

/** Clave de i18n para el error de un campo del PATCH de perfil. */
export const profileFieldErrorKey = (code?: string | null): string =>
  code && (PROFILE_FIELD_CODES as readonly string[]).includes(code)
    ? `profilePages.edit.errors.${code}`
    : 'profilePages.edit.errors.generic';

export const translateProfileFieldError = (t: Translate, code?: string | null): string =>
  t(profileFieldErrorKey(code));

/** Error de la API de billeteras guardadas, con su `code` y datos de apoyo. */
export class SavedWalletApiError extends Error {
  code: string | null;
  existingLabel: string | null;
  constructor(message: string, code: string | null = null, existingLabel: string | null = null) {
    super(message);
    this.name = 'SavedWalletApiError';
    this.code = code;
    this.existingLabel = existingLabel;
  }
}

/** Clave y variables de i18n para un error al guardar una billetera/vaquitag. */
export const savedWalletErrorKey = (
  code?: string | null,
  existingLabel?: string | null,
): { key: string; options?: Record<string, unknown> } => {
  if (code === 'already_saved') {
    if (existingLabel) {
      return existingLabel.startsWith('@')
        ? { key: 'withdraw.addWallet.errors.already_saved_vaquitag', options: { label: existingLabel } }
        : { key: 'withdraw.addWallet.errors.already_saved_wallet', options: { label: existingLabel } };
    }
    return { key: 'withdraw.addWallet.errors.already_saved' };
  }
  if (code && (SAVED_WALLET_CODES as readonly string[]).includes(code)) {
    return { key: `withdraw.addWallet.errors.${code}` };
  }
  return { key: 'withdraw.addWallet.errors.generic' };
};

export const translateSavedWalletError = (t: Translate, err: unknown): string => {
  const e = err as Partial<SavedWalletApiError> | null;
  const { key, options } = savedWalletErrorKey(e?.code, e?.existingLabel);
  return t(key, options);
};
