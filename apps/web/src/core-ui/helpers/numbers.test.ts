import { describe, expect, it } from 'vitest';
import { toBaseUnits } from '@/networks/stellar/sorobanTx';
import {
  AMOUNT_DECIMALS,
  floorAmount,
  formatTokenCompact,
  formatTokenFine,
  formatTokenPrecise,
  formatUsdPrecise,
  MIN_USDC,
  MIN_USDC_STR,
  MAX_ONRAMP_USDC,
  formatFiatExact,
  onrampLimitHit,
  snapToNearCent,
  truncatedAmountString,
} from './numbers';

describe('floorAmount', () => {
  // La regresión que motivó todo esto: un saldo de 0,7299999 en la cuenta se
  // mostraba como "$0,73" (redondeo hacia arriba), o sea más plata de la que el
  // usuario tenía, y el botón prometía invertir un monto inexistente.
  it('pisa hacia abajo y nunca hacia arriba', () => {
    expect(floorAmount(0.7299999, 2)).toBe(0.72);
  });

  // El epsilon existe para el ruido binario: 0.29 * 1e7 da 2899999.999… y un
  // truncado pelado lo bajaría un dígito. Estos dos casos son los que ese
  // epsilon protege — si alguien lo saca, se rompen acá y no en producción.
  it('no se come el último decimal por ruido de float', () => {
    expect(floorAmount(0.29, 7)).toBe(0.29);
    expect(floorAmount(5.9999995, 7)).toBe(5.9999995);
  });

  it('devuelve 0 para valores no finitos', () => {
    expect(floorAmount(Number.NaN)).toBe(0);
    expect(floorAmount(Number.POSITIVE_INFINITY)).toBe(0);
    expect(floorAmount(0)).toBe(0);
  });
});

describe('formatUsdPrecise / formatTokenPrecise', () => {
  it('pisa a los decimales pedidos', () => {
    expect(formatUsdPrecise(0.7299999, 2)).toBe('$0.72');
    expect(formatTokenPrecise(0.7299999, 2)).toBe('0.72');
  });

  it('mantiene siempre dos decimales como mínimo', () => {
    expect(formatTokenPrecise(0.1, 2)).toBe('0.10');
    expect(formatTokenPrecise(4, 2)).toBe('4.00');
  });
});

describe('formatTokenFine', () => {
  // El rol de los montos que pueden ser polvo: dos decimales como cualquier
  // otro importe, y sólo se estira cuando cortar ahí diría cero.
  it('se lee como dos decimales salvo abajo de 1', () => {
    expect(formatTokenFine(722.0121232)).toBe('722.01');
    expect(formatTokenFine(10.4699999)).toBe('10.46');
    expect(formatTokenFine(0.079976)).toBe('0.0799');
  });
});

describe('DISPLAY_DECIMALS', () => {
  // El séptimo decimal se muestra sólo cuando lo pide quien formatea; por
  // defecto se corta uno antes, que es donde termina el dígito y empieza el
  // ruido de las cuentas que la app hace sobre el saldo.
  it('corta en seis decimales sin tocar el séptimo del valor', () => {
    expect(formatTokenPrecise(5.9999995)).toBe('5.999999');
    expect(formatTokenPrecise(5.9999995, AMOUNT_DECIMALS)).toBe('5.9999995');
  });
});

describe('truncatedAmountString', () => {
  it('deja el string limpio para prellenar el teclado', () => {
    expect(truncatedAmountString(3.001234)).toBe('3.001234');
    expect(truncatedAmountString(4)).toBe('4');
    expect(truncatedAmountString(0.7299999)).toBe('0.7299999');
  });
});

describe('MIN_USDC', () => {
  // apps/web no depende de @vaquita/shared —las constantes están espejadas a
  // mano—, así que acá se clava el valor y del otro lado se clava el mismo. El
  // que cambie uno solo rompe el test del lado que tocó y ve el comentario.
  // El backend es la autoridad: `MIN_USDC_AMOUNT` en packages/shared.
  it('vale 0,1 USDC, el mismo piso que valida el backend', () => {
    expect(MIN_USDC).toBe(0.1);
  });

  // El gate de ejecución compara en unidades base, y para eso necesita el
  // string exacto. `String(0.1)` hoy da '0.1', pero derivar el número del
  // string y no al revés es lo que garantiza que sigan siendo el mismo valor.
  it('deriva el número del string y no al revés', () => {
    expect(Number(MIN_USDC_STR)).toBe(MIN_USDC);
    expect(toBaseUnits(MIN_USDC_STR, 7)).toBe(1_000_000n);
  });

  // Los pisos reales medidos sobre mainnet el 2026-09-02: ~0,000001 USDC en el
  // vault de DeFindex, ~0,0001 en Blend. El mínimo de la app tiene que quedar
  // por encima de los dos o el depósito se acepta en pantalla y falla en cadena.
  it('queda por encima del piso de polvo de la cadena', () => {
    expect(MIN_USDC).toBeGreaterThan(0.0001);
    expect(formatUsdPrecise(MIN_USDC, 2)).toBe('$0.10');
  });
});

describe('formatTokenCompact', () => {
  it('leaves the figure whole below a million', () => {
    expect(formatTokenCompact(999_999.999)).toBe('999,999.99');
    expect(formatTokenCompact(2)).toBe('2.00');
  });

  it('tells millions and up in short, cut and never rounded up', () => {
    expect(formatTokenCompact(1_250_000)).toBe('1.25M');
    expect(formatTokenCompact(1_999_999)).toBe('1.99M');
    expect(formatTokenCompact(3_400_000_000)).toBe('3.4B');
  });
});

describe('formatFiatExact', () => {
  // BUG-009: floorAmount sumaba su epsilon a cifras enormes y la confirmación
  // mostraba 999,999,999,999.05 para lo que el usuario tecleó como 999999999999.
  it('muestra exactamente lo tecleado', () => {
    expect(formatFiatExact('999999999999')).toBe((999999999999).toLocaleString(undefined, { minimumFractionDigits: 2 }));
    expect(formatFiatExact('100')).toBe((100).toLocaleString(undefined, { minimumFractionDigits: 2 }));
    expect(formatFiatExact('0.01')).toBe((0.01).toLocaleString(undefined, { minimumFractionDigits: 2 }));
  });
});

describe('onrampLimitHit', () => {
  // 12.05 BOB por USDC.
  it('rechaza por debajo del mínimo y sugiere el monto local que sí pasa', () => {
    const hit = onrampLimitHit(0.01, 0.01 / 12.05);
    expect(hit?.kind).toBe('min');
    expect(hit?.usdc).toBe(MIN_USDC);
    expect(hit?.fiat).toBeCloseTo(1.21, 2);
  });

  it('rechaza por encima del máximo', () => {
    const hit = onrampLimitHit(50_000_000_000, 50_000_000_000 / 12.05);
    expect(hit?.kind).toBe('max');
    expect(hit?.usdc).toBe(MAX_ONRAMP_USDC);
  });

  it('deja pasar un monto normal y el borde del mínimo', () => {
    expect(onrampLimitHit(100, 100 / 12.05)).toBeNull();
    expect(onrampLimitHit(1.205, MIN_USDC)).toBeNull();
  });

  it('no opina de cotizaciones sin cifras', () => {
    expect(onrampLimitHit(0, 0)).toBeNull();
  });
});

describe('snapToNearCent', () => {
  // QA BUG-037: 0.60 deposited reads back as 0.59999994 and showed "$0.59".
  it('rounds a vault-rounding shortfall up to the cent', () => {
    expect(snapToNearCent(0.59999994)).toBe(0.6);
    expect(snapToNearCent(0.1999999)).toBe(0.2);
    expect(snapToNearCent(0.59999996)).toBe(0.6);
  });

  it('never rounds real money up', () => {
    expect(snapToNearCent(0.595)).toBe(0.595);
    expect(snapToNearCent(0.5999)).toBe(0.5999);
    expect(snapToNearCent(0.599998)).toBe(0.599998);
  });

  it('leaves exact and above-cent values alone', () => {
    expect(snapToNearCent(0.6)).toBe(0.6);
    expect(snapToNearCent(0.60000004)).toBe(0.60000004);
    expect(snapToNearCent(0)).toBe(0);
    expect(snapToNearCent(1234.5)).toBe(1234.5);
  });

  it('handles non-finite and negative input without inventing money', () => {
    expect(snapToNearCent(Number.NaN)).toBeNaN();
    expect(snapToNearCent(-0.59999994)).toBe(-0.59999994);
  });

  it('does not touch the floor used for spendable figures', () => {
    expect(floorAmount(0.59999994, 2)).toBe(0.59);
    expect(truncatedAmountString(0.59999994)).toBe('0.5999999');
  });
});
