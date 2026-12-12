import { DEFAULT_LANGUAGE, isSupportedLanguage, type AppLanguage } from './index';

/**
 * The language to show, from the sources in priority order: the saved profile
 * preference, the last one persisted on this device, the browser's. A source
 * the app has no locale for (a profile saved as 'it') is skipped, so the next
 * one answers instead of the app silently staying in whatever it showed before.
 */
export function resolveLanguage(sources: {
  profile?: unknown;
  stored?: unknown;
  browser?: unknown;
}): AppLanguage {
  for (const candidate of [sources.profile, sources.stored, sources.browser]) {
    if (isSupportedLanguage(candidate)) return candidate;
  }
  return DEFAULT_LANGUAGE;
}
