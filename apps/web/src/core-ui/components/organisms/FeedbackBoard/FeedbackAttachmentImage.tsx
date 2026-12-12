'use client';

import { useConfigStore } from '@/core-ui/stores';
import { authFetch } from '@/networks/stellar/walletSession';
import { useEffect, useState } from 'react';
import { feedbackAttachmentUrl } from '../../../hooks/useFeedbackBoard';

/**
 * Object URL of a feedback attachment. The API route needs the session header,
 * which an `<img src>` cannot send, so the bytes are fetched with `authFetch`
 * and shown through a blob URL that is revoked when the id changes or the
 * component unmounts. `null` while loading and on failure (no broken icon).
 */
export function useFeedbackAttachmentSrc(id: string): string | null {
  const { walletAddress } = useConfigStore();
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    if (!walletAddress) return;
    let cancelled = false;
    let objectUrl: string | null = null;

    (async () => {
      try {
        const res = await authFetch(feedbackAttachmentUrl(id), { method: 'GET' }, walletAddress);
        if (!res.ok) return;
        const blob = await res.blob();
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      } catch {
        // Quiet on purpose: the slot just stays empty.
      }
    })();

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      setSrc(null);
    };
  }, [id, walletAddress]);

  return src;
}

export function FeedbackAttachmentImage({ id, alt = '', className }: { id: string; alt?: string; className?: string }) {
  const src = useFeedbackAttachmentSrc(id);
  if (!src) return <span className={`block animate-pulse bg-black/5 ${className ?? ''}`} aria-hidden="true" />;
  // eslint-disable-next-line @next/next/no-img-element -- blob URL de un fetch autenticado
  return <img src={src} alt={alt} className={className} />;
}
