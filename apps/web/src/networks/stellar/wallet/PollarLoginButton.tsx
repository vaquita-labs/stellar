'use client';

import { Button } from '@/core-ui/components/atoms';
import { LoginSheet } from '@/core-ui/components/organisms/Login';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

interface PollarLoginButtonProps {
  className?: string;
}

/**
 * Opens Vaquita's own login sheet (see `LoginSheet`). The SDK's login modal is
 * not used: it cannot validate the email, keep the code screen on a wrong code
 * or translate its errors. The session it produces is the SDK's, so
 * `PollarBridge` picks it up the same way.
 */
export function PollarLoginButton({ className }: PollarLoginButtonProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);

  return (
    <>
      <Button
        onPress={() => setOpen(true)}
        className={
          className ??
          'px-5 py-2 rounded-md w-full bg-white border border-black border-b-3 text-black text-sm font-semibold hover:bg-gray-50 transition shadow-sm'
        }
      >
        {t('auth.login.signIn', 'Sign in or sign up')}
      </Button>
      <LoginSheet open={open} onClose={close} />
    </>
  );
}
