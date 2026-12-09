/**
 * `record://<conversation>/<id>` links.
 *
 * Kept out of the component file so React Fast Refresh can treat the viewer as
 * a component-only module, and so the parsing rules are testable on their own.
 */

export const RECORD_SCHEME = "record://";

export function isRecordHref(href: string): boolean {
  return href.startsWith(RECORD_SCHEME);
}

/** Split a record link into its conversation and id, or null when malformed. */
export function parseRecordHref(href: string): { conversation: string; id: string } | null {
  if (!isRecordHref(href)) return null;
  const rest = href.slice(RECORD_SCHEME.length);
  const cut = rest.lastIndexOf("/");
  if (cut <= 0 || cut === rest.length - 1) return null;
  try {
    // Keys and ids are percent-encoded on emit so a space or slash in either
    // cannot break the link apart.
    return { conversation: decodeURIComponent(rest.slice(0, cut)), id: decodeURIComponent(rest.slice(cut + 1)) };
  } catch {
    // A malformed escape is a broken link, not a crash.
    return null;
  }
}

/** The href for a stored piece, encoded so it survives as one Markdown token. */
export function recordHref(conversation: string, id: string): string {
  return `${RECORD_SCHEME}${encodeURIComponent(conversation)}/${encodeURIComponent(id)}`;
}
