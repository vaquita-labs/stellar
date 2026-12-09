'use client';

import { PageHeader } from '@/core-ui/components/molecules/PageHeader';
import { useIsAuthenticated } from '@/core-ui/hooks/useIsAuthenticated';
import { useRouter } from 'next/navigation';
import { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

interface LegalLayoutProps {
  title: string;
  /** ISO date (YYYY-MM-DD) of the last revision shown to the user. */
  lastUpdated: string;
  /** Fallback when there is no history to go back to (defaults to settings, or /login without a session). */
  backHref?: string;
  children: ReactNode;
}

const formatDate = (iso: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
};

export function LegalLayout({ title, lastUpdated, backHref, children }: LegalLayoutProps) {
  const { t } = useTranslation();
  const router = useRouter();
  const isAuthenticated = useIsAuthenticated();

  // These pages are public: they open from the login screen (in a new tab, so no
  // history) and from Settings. Back goes where the user came from when that was
  // this app; otherwise to the login without a session, or Settings with one.
  const goBack = () => {
    let fromApp = false;
    try {
      fromApp = !!document.referrer && new URL(document.referrer).origin === window.location.origin;
    } catch {
      fromApp = false;
    }
    if (window.history.length > 1 && fromApp) {
      router.back();
    } else {
      router.replace(backHref ?? (isAuthenticated ? '/profile/settings' : '/login'));
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-background">
      <div className="mx-auto w-full max-w-2xl px-4 sm:px-6 py-5 sm:py-8 flex flex-col gap-6 pb-16">
        <PageHeader title={title} onBack={goBack} className="border-b border-black/10 pb-3" />

        {/* Last updated meta */}
        <div className="flex items-center justify-between rounded-2xl bg-white border border-black border-b-2 px-4 py-3">
          <span className="text-xs font-bold uppercase tracking-wider text-gray-500">{t('auth.legal.lastUpdated')}</span>
          <span className="text-sm font-bold text-black tabular-nums">{formatDate(lastUpdated)}</span>
        </div>

        {/* Body */}
        <article className="rounded-2xl bg-white border border-black border-b-2 p-5 sm:p-6 prose prose-sm max-w-none text-black [&_h2]:text-lg [&_h2]:font-extrabold [&_h2]:mt-6 [&_h2]:mb-2 [&_h2:first-child]:mt-0 [&_p]:text-sm [&_p]:leading-relaxed [&_p]:text-gray-700 [&_ul]:text-sm [&_ul]:text-gray-700 [&_li]:my-1 [&_a]:text-primary [&_a]:font-bold">
          {children}
        </article>
      </div>
    </div>
  );
}
