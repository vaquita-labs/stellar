/**
 * Reparte las wallets guardadas en las dos listas del retiro. Salen de la misma
 * tabla y lo que las separa es si la dirección es de un usuario de Vaquita
 * (`nicknames.get(address)` con valor) o no (`null`). Una dirección cuya
 * resolución todavía no llegó (`undefined`) no entra en ninguna: el esqueleto
 * de carga cubre ese rato en lugar de mostrarla en la lista equivocada.
 */
export function partitionSavedWallets<W extends { address: string }>(
  wallets: readonly W[],
  nicknames: ReadonlyMap<string, string | null>,
): { usernameWallets: W[]; addressWallets: W[] } {
  return {
    usernameWallets: wallets.filter((w) => !!nicknames.get(w.address)),
    addressWallets: wallets.filter((w) => nicknames.get(w.address) === null),
  };
}

/**
 * El vacío de la pestaña Wallet solo vale si no hay NADA guardado: ni wallets
 * ni vaquitags. Los vaquitags también se listan ahí, así que decir "no tenés
 * wallets guardadas" teniendo uno guardado era mentira.
 */
export function showNoWalletsNotice(params: {
  addressCount: number;
  usernameCount: number;
  loading: boolean;
}): boolean {
  return params.addressCount === 0 && params.usernameCount === 0 && !params.loading;
}
