import { describe, expect, it } from 'vitest';
import { autoModalsMayOpen, DIALOG_PRIORITY, type DialogId, pickActiveDialog } from './dialog-arbiter';

const wants = (...ids: DialogId[]) =>
  Object.fromEntries(DIALOG_PRIORITY.map((id) => [id, ids.includes(id)])) as Record<DialogId, boolean>;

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

describe('sign-in confirmation (BUG-034)', () => {
  it('la confirmación de inicio de sesión tapa a las novedades y espera a recuperación y aprobación', () => {
    expect(pickActiveDialog(wants('session-confirm', 'release-notes'), null)).toBe('session-confirm');
    expect(pickActiveDialog(wants('session-confirm', 'recovery'), null)).toBe('recovery');
    expect(pickActiveDialog(wants('session-confirm', 'cosign'), null)).toBe('cosign');
  });

  it('la migración de custodia va antes que todo y no la desplaza nadie', () => {
    expect(pickActiveDialog(wants('custody', 'cosign', 'recovery', 'session-confirm'), null)).toBe('custody');
    expect(pickActiveDialog(wants('custody', 'cosign'), 'custody')).toBe('custody');
    expect(pickActiveDialog(wants('cosign', 'custody'), 'session-confirm')).toBe('custody');
  });

  it('la confirmación de sesión en pantalla cede ante una aprobación que llega', () => {
    expect(pickActiveDialog(wants('session-confirm', 'cosign'), 'session-confirm')).toBe('cosign');
  });
});

describe('autoModalsMayOpen', () => {
  it('los modales de arranque (dinero recibido, dinero ocioso, tour, legal...) abren solo con la pantalla libre', () => {
    expect(autoModalsMayOpen(null)).toBe(true);
  });

  it('esperan mientras haya cualquier diálogo del árbitro en pantalla', () => {
    for (const id of ['custody', 'cosign', 'recovery', 'session-confirm', 'confirm'] as const) {
      expect(autoModalsMayOpen(id)).toBe(false);
    }
  });

  it('las novedades se gobiernan por su propio reclamo, no se bloquean a sí mismas', () => {
    expect(autoModalsMayOpen('release-notes')).toBe(true);
  });

  it('con la confirmación de sesión y el aviso de dinero pidiendo pantalla, solo se ve la confirmación', () => {
    // El aviso de dinero espera a que el árbitro quede libre; al cerrarse la confirmación se abre.
    expect(autoModalsMayOpen(pickActiveDialog(wants('session-confirm'), null))).toBe(false);
    expect(autoModalsMayOpen(pickActiveDialog(wants(), 'session-confirm'))).toBe(true);
  });
});
