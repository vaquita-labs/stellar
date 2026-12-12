'use client';

import { ReactNode, useEffect } from 'react';
import { I18nextProvider } from 'react-i18next';
import { useProfileData } from '@/core-ui/hooks';
import i18n, { AppLanguage, isSupportedLanguage } from './index';
import { resolveLanguage } from './resolveLanguage';

const STORAGE_KEY = 'vaquita-lang';

/** Read the last locale we persisted (set after login / on manual change). */
const readStoredLanguage = (): AppLanguage | null => {
  if (typeof window === 'undefined') return null;
  const stored = window.localStorage.getItem(STORAGE_KEY);
  return isSupportedLanguage(stored) ? stored : null;
};

/** Best-effort guess from the device before we know the user's preference.
 * Walks the full `navigator.languages` preference list (falling back to the
 * single `navigator.language`) and picks the first entry we actually ship a
 * locale for — so a device set to e.g. ['de', 'es', 'en'] lands on Spanish
 * instead of the 'en' default, matching what the user reads on their system. */
const readBrowserLanguage = (): AppLanguage | null => {
  if (typeof navigator === 'undefined') return null;
  const preferences = navigator.languages?.length ? navigator.languages : [navigator.language];
  for (const tag of preferences) {
    const prefix = tag?.slice(0, 2).toLowerCase();
    if (isSupportedLanguage(prefix)) return prefix;
  }
  return null;
};

/** Apply a locale to i18next, the persisted store and `<html lang>`. */
const applyLanguage = (language: AppLanguage) => {
  if (i18n.language !== language) void i18n.changeLanguage(language);
  if (typeof window !== 'undefined') {
    window.localStorage.setItem(STORAGE_KEY, language);
    document.documentElement.lang = language;
  }
};

/**
 * Drives the active locale across the whole app.
 *
 * Resolution order: the signed-in user's saved profile preference wins; before
 * that resolves (or on public/anonymous routes where the profile query is
 * disabled) we fall back to the last persisted choice, then the browser
 * language, then {@link DEFAULT_LANGUAGE}. Because it reads `useProfileData`,
 * changing the language on the Preferences page (which refetches the profile)
 * re-applies here automatically — no reload needed.
 *
 * Mounted high in the tree (above the auth gate) so login and other public
 * screens are translated too.
 */
export const I18nProvider = ({ children }: { children: ReactNode }) => {
  const { data } = useProfileData();
  const profileLanguage = data?.language;

  // One effect for every source, so the order is always the documented one:
  // profile, then the stored choice, then the browser, then the default. A
  // profile saved in a language the app does not ship (e.g. 'it') counts as
  // absent and the next source answers, instead of the app staying put.
  useEffect(() => {
    applyLanguage(
      resolveLanguage({ profile: profileLanguage, stored: readStoredLanguage(), browser: readBrowserLanguage() }),
    );
  }, [profileLanguage]);

  return <I18nextProvider i18n={i18n}>{children}</I18nextProvider>;
};
