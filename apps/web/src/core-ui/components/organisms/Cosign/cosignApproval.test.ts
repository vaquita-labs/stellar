import { describe, expect, it, vi } from 'vitest';
import { approvalVerdict, changeTrustAssetCode, confirmEffect, trustlineEstablished } from './cosignApproval';

describe('approvalVerdict', () => {
  it('una solicitud rechazada, vencida o fallida no es un éxito', () => {
    expect(approvalVerdict({ status: 'FAILED', operation: 'change_trust' })).toBe('failed');
    expect(approvalVerdict({ status: 'EXPIRED' })).toBe('failed');
    expect(approvalVerdict({ status: 'REJECTED' })).toBe('failed');
  });

  it('si el envío a la red falló, falla aunque esté aprobada', () => {
    expect(approvalVerdict({ status: 'APPROVED', operation: 'change_trust', submit: { hash: 'h', status: 'FAILED' } })).toBe(
      'failed',
    );
  });

  it('un envío exitoso confirma', () => {
    expect(approvalVerdict({ status: 'APPROVED', operation: 'change_trust', submit: { hash: 'h', status: 'SUCCESS' } })).toBe(
      'confirmed',
    );
  });

  it('habilitar un activo aprobado sin prueba de envío hay que verificarlo en la billetera (BUG-014)', () => {
    expect(approvalVerdict({ status: 'APPROVED', operation: 'change_trust' })).toBe('verify-effect');
    expect(approvalVerdict({ status: 'PENDING', operation: 'change_trust' })).toBe('verify-effect');
  });

  it('otras operaciones aprobadas siguen contando como hechas, y las pendientes como pendientes', () => {
    expect(approvalVerdict({ status: 'APPROVED', operation: 'payment' })).toBe('confirmed');
    expect(approvalVerdict({ status: 'PENDING', operation: 'payment' })).toBe('pending');
  });
});

describe('changeTrustAssetCode', () => {
  it('lee el código del detalle y cae en USDC', () => {
    expect(changeTrustAssetCode({ assetCode: 'ARS' })).toBe('ARS');
    expect(changeTrustAssetCode({ asset: 'ARS:GABC' })).toBe('ARS');
    expect(changeTrustAssetCode(undefined)).toBe('USDC');
  });
});

describe('trustlineEstablished', () => {
  const assets = [
    { code: 'XLM', trustlineEstablished: true },
    { code: 'USDC', trustlineEstablished: false },
    { code: 'ARS' },
  ];
  it('solo es sí si la lista dice que la trustline existe', () => {
    expect(trustlineEstablished(assets, 'USDC')).toBe(false);
    expect(trustlineEstablished(assets, 'ARS')).toBe(false);
    expect(trustlineEstablished(assets, 'EURC')).toBe(false);
    expect(trustlineEstablished([{ code: 'USDC', trustlineEstablished: true }], 'usdc')).toBe(true);
  });
});

describe('confirmEffect', () => {
  const sleep = vi.fn(async () => undefined);

  it('devuelve true en cuanto el efecto aparece', async () => {
    const check = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await expect(confirmEffect(check, { attempts: 5, sleep })).resolves.toBe(true);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('devuelve false al agotar los intentos, sin dormir después del último', async () => {
    sleep.mockClear();
    const check = vi.fn().mockResolvedValue(false);
    await expect(confirmEffect(check, { attempts: 3, sleep })).resolves.toBe(false);
    expect(check).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('una verificación que lanza cuenta como no', async () => {
    const check = vi.fn().mockRejectedValue(new Error('network'));
    await expect(confirmEffect(check, { attempts: 2, sleep })).resolves.toBe(false);
  });
});
