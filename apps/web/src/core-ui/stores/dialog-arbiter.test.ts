import { describe, expect, it } from 'vitest';
import { type DialogId, pickActiveDialog } from './dialog-arbiter';

const wants = (...ids: DialogId[]) => ({
  cosign: ids.includes('cosign'),
  recovery: ids.includes('recovery'),
  confirm: ids.includes('confirm'),
  'release-notes': ids.includes('release-notes'),
});

describe('pickActiveDialog', () => {
  it('no muestra nada si nadie pide pantalla', () => {
    expect(pickActiveDialog(wants(), null)).toBeNull();
  });

  it('el pedido de aprobación va antes que recuperación, confirmación y novedades', () => {
    expect(pickActiveDialog(wants('release-notes', 'confirm', 'recovery', 'cosign'), null)).toBe('cosign');
  });

  it('recuperación tapa a la confirmación de sesión (BUG-008)', () => {
    expect(pickActiveDialog(wants('confirm', 'recovery'), null)).toBe('recovery');
  });

  it('las novedades esperan a que no haya otro diálogo', () => {
    expect(pickActiveDialog(wants('release-notes', 'cosign'), null)).toBe('cosign');
    expect(pickActiveDialog(wants('release-notes'), null)).toBe('release-notes');
  });

  it('una confirmación o novedad en pantalla cede ante un diálogo de mayor prioridad', () => {
    expect(pickActiveDialog(wants('confirm', 'cosign'), 'confirm')).toBe('cosign');
    expect(pickActiveDialog(wants('release-notes', 'recovery'), 'release-notes')).toBe('recovery');
  });

  it('recuperación en curso no la desplaza un pedido que llega después', () => {
    expect(pickActiveDialog(wants('recovery', 'cosign'), 'recovery')).toBe('recovery');
  });

  it('aprobación en curso no la desplaza la recuperación (BUG-013)', () => {
    expect(pickActiveDialog(wants('recovery', 'cosign'), 'cosign')).toBe('cosign');
  });

  it('al cerrarse el que estaba, pasa el siguiente en prioridad', () => {
    expect(pickActiveDialog(wants('confirm'), 'cosign')).toBe('confirm');
  });
});
