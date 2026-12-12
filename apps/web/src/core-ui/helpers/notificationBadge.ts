/**
 * The badge an "achievement unlocked" notification is about, so the feed can
 * show it under the same translated name as the achievements screen.
 *
 * The notification stores the catalog's English `name` ("First Deposit"), which
 * is what leaked into a Spanish feed. The key is the stable id the achievements
 * screen translates by (`achievements.items.<key>.title`). It comes from, in
 * order: the `key` param (new notifications), the `?badge=<key>` of the link,
 * or, for notifications stored before either existed, the English name matched
 * against the English titles.
 */
type BadgeNotification = {
  params: Record<string, string | number>;
  link: string;
};

const badgeKeyFromLink = (link: string): string | null => {
  const query = link.split('?')[1];
  if (!query) return null;
  return new URLSearchParams(query).get('badge');
};

/**
 * @param englishTitles `achievements.items.*.title` of the English locale, by key.
 * @returns the badge key when it is one the app has translations for, else null.
 */
export const notificationBadgeKey = (
  n: BadgeNotification,
  englishTitles: Record<string, string>,
): string | null => {
  const explicit = typeof n.params.key === 'string' ? n.params.key : badgeKeyFromLink(n.link);
  if (explicit && explicit in englishTitles) return explicit;

  const name = typeof n.params.name === 'string' ? n.params.name.trim().toLowerCase() : '';
  if (!name) return null;
  for (const [key, title] of Object.entries(englishTitles)) {
    if (title.trim().toLowerCase() === name || key.toLowerCase() === name) return key;
  }
  return null;
};
