const LOCALE = 'es-AR';
const relative = new Intl.RelativeTimeFormat(LOCALE, { numeric: 'auto', style: 'short' });
const time = new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit', hour12: false });
const day = new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'short' });
const full = new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium', timeStyle: 'short', hour12: false });

export function timeAgo(iso: string | null | undefined, now = Date.now()): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(at)) return 'nunca';
  const minutes = Math.round((at - now) / 60000);
  if (minutes > -1) return 'recién';
  if (minutes > -60) return relative.format(minutes, 'minute');
  if (minutes > -24 * 60) return relative.format(Math.round(minutes / 60), 'hour');
  if (minutes > -7 * 24 * 60) return relative.format(Math.round(minutes / 1440), 'day');
  return day.format(at);
}

export function clock(iso: string): string {
  const at = Date.parse(iso);
  return Number.isNaN(at) ? '' : time.format(at);
}

export function dateTime(iso: string | null | undefined): string {
  const at = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(at) ? '—' : full.format(at);
}

export function duration(ms: number | null | undefined): string {
  if (ms == null) return '';
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ${seconds % 60} s`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export function money(usd: number | null | undefined): string {
  if (usd == null || usd <= 0) return '';
  if (usd < 0.01) return '< US$ 0,01';
  return `US$ ${usd.toLocaleString(LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function normalizeCode(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
}

export function formatCode(value: string): string {
  const code = normalizeCode(value);
  return code.length > 4 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

/** Groups a fingerprint for reading, keeping the separators it already has so it matches the terminal. */
export function fingerprintGroups(value: string): string[] {
  const parts = value.trim().split(/(?<=[:\s-])/).filter((part) => part.trim());
  if (parts.length > 1) return parts.map((part) => part.trim());
  return value.trim().match(/.{1,4}/g) ?? [];
}

export function describeAgent(userAgent: string | null): string {
  if (!userAgent) return 'Navegador desconocido';
  const browser = /Edg\//.test(userAgent) ? 'Edge' : /Firefox\/|FxiOS/.test(userAgent) ? 'Firefox'
    : /Chrome\/|CriOS/.test(userAgent) ? 'Chrome' : /Safari\//.test(userAgent) ? 'Safari' : 'Navegador';
  const system = /iPhone/.test(userAgent) ? 'iPhone' : /iPad/.test(userAgent) ? 'iPad' : /Android/.test(userAgent) ? 'Android'
    : /Mac OS X/.test(userAgent) ? 'macOS' : /Windows/.test(userAgent) ? 'Windows' : /Linux/.test(userAgent) ? 'Linux' : '';
  return system ? `${browser} en ${system}` : browser;
}

export function platformLabel(platform: string): string {
  const name = platform.toLowerCase();
  if (name.startsWith('darwin') || name.startsWith('mac')) return 'macOS';
  if (name.startsWith('win')) return 'Windows';
  if (name === 'linux') return 'Linux';
  return platform;
}
