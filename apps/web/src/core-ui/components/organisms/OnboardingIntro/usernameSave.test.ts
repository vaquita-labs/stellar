import { describe, expect, it } from 'vitest';
import { nicknameSaveVerdict, shouldResumeHeldSave } from './usernameSave';

describe('nicknameSaveVerdict', () => {
  it('saved', () => {
    expect(nicknameSaveVerdict({ success: true })).toBe('saved');
  });

  it('a wallet without recovery holds the name instead of failing it', () => {
    expect(nicknameSaveVerdict({ success: false, message: 'SDK_WALLET_RECOVERY_REQUIRED' })).toBe('recovery');
  });

  it('a session login that gave up is never reported as a taken name', () => {
    expect(
      nicknameSaveVerdict({ success: false, message: 'Authentication required. — x', code: 'WALLET_SESSION_FAILED', reason: 'unavailable' }),
    ).toBe('unavailable');
    expect(
      nicknameSaveVerdict({ success: false, message: 'Authentication required.', code: 'WALLET_SESSION_FAILED', reason: 'declined' }),
    ).toBe('declined');
  });

  it('only a real collision is taken', () => {
    expect(nicknameSaveVerdict({ success: false, message: 'The nickname is already in use.' })).toBe('taken');
    expect(nicknameSaveVerdict({ success: false, message: 'Server error' })).toBe('other');
    expect(nicknameSaveVerdict({ success: false })).toBe('other');
  });
});

describe('shouldResumeHeldSave', () => {
  it('resumes when the recovery sheet closes with a name held', () => {
    expect(shouldResumeHeldSave('juan', true, false)).toBe(true);
  });
  it('does nothing without a held name or while the sheet stays as it was', () => {
    expect(shouldResumeHeldSave(null, true, false)).toBe(false);
    expect(shouldResumeHeldSave('juan', false, false)).toBe(false);
    expect(shouldResumeHeldSave('juan', true, true)).toBe(false);
    expect(shouldResumeHeldSave('juan', false, true)).toBe(false);
  });
});
