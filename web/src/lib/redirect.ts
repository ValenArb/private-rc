/** Returns `value` as a path of this origin, or `fallback` when it could lead anywhere else. */
export function safeRedirect(value: string | null | undefined, origin: string, fallback = '/'): string {
  if (!value || !value.startsWith('/') || /[\u0000-\u0020\\\u007f]/.test(value)) return fallback;
  let url: URL;
  try {
    url = new URL(value, origin);
  } catch {
    return fallback;
  }
  if (url.origin !== new URL(origin).origin) return fallback;
  // A normalised path such as "/.//evil.com" becomes "//evil.com".
  if (url.pathname.startsWith('//')) return fallback;
  if (/^\/(api|ws|login|enroll)(\/|$)/.test(url.pathname)) return fallback;
  return url.pathname + url.search + url.hash;
}

export function loginPath(destination: string): string {
  return destination === '/' ? '/login' : `/login?next=${encodeURIComponent(destination)}`;
}

/** External links allowed in rendered markdown. Anything else is shown as plain text. */
export function safeExternalUrl(href: string | undefined): string | null {
  if (!href) return null;
  try {
    const url = new URL(href);
    return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}
