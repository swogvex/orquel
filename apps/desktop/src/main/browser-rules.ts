/** Pure rules of the integrated browser: what an address bar entry opens, trackers, file names. */

/** Only web pages: no file:, javascript:, data:, chrome: or devtools: in a tab's main frame. */
export const isWeb = (url: string) => /^https?:\/\//i.test(url);

const SEARCH = 'https://duckduckgo.com/?q=';
const MAX_URL = 4096;

/**
 * What the address bar opens: a web address as typed, a bare host (https, or http for
 * localhost and IP addresses, where dev servers live), or else a search. Never another scheme.
 */
export function toUrl(input: string): string | null {
  const text = input.trim();
  if (!text || text.length > MAX_URL) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    if (!isWeb(text)) return null;
    try {
      return new URL(text).href;
    } catch {
      return null;
    }
  }
  if (!/\s/.test(text)) {
    const local = /^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\])(:\d+)?(\/|$)/i.test(text);
    if (local || /^[^/?#]+\.[a-z]{2,}(:\d+)?([/?#]|$)/i.test(text)) {
      try {
        return new URL(`${local ? 'http' : 'https'}://${text}`).href;
      } catch {
        // falls through to a search
      }
    }
  }
  return SEARCH + encodeURIComponent(text);
}

export const hostOf = (url: string): string | null => {
  try {
    return new URL(url).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
};

/** The listed domain `host` belongs to (itself or a parent), or null. */
function listedParent(domains: ReadonlySet<string>, host: string): string | null {
  for (let h = host; h.includes('.'); h = h.slice(h.indexOf('.') + 1)) if (domains.has(h)) return h;
  return null;
}

/** Parses the bundled list: one domain per line, `#` comments. */
export const parseTrackers = (text: string): Set<string> =>
  new Set(
    text
      .split(/\r?\n/)
      .map((l) => l.trim().toLowerCase())
      .filter((l) => l && !l.startsWith('#')),
  );

/**
 * A request to a listed domain is blocked when it is a third party: the page on screen does not
 * belong to that same domain (so opening the tracker's own site still works).
 */
export function isTracker(
  domains: ReadonlySet<string>,
  host: string,
  page: string | null,
): boolean {
  const listed = listedParent(domains, host);
  if (!listed) return false;
  return !page || (page !== listed && !page.endsWith(`.${listed}`));
}

const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

/** A file name safe to create in a Windows folder, from what a website suggested. */
export function safeFileName(suggested: string): string {
  let name = (suggested.split(/[\\/]/).pop() ?? '')
    .replace(/[\u0000-\u001f\u007f<>:"|?*\u202a-\u202e\u2066-\u2069]/g, '_')
    .replace(/[. ]+$/, '')
    .trim();
  if (RESERVED.test(name)) name = `_${name}`;
  if (name.length > 180) {
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : '';
    name = name.slice(0, 180 - ext.length) + ext;
  }
  return name && name !== '.' && name !== '..' ? name : 'download';
}

/** `name (1).ext`, `name (2).ext`… for the n-th clash. */
export function numbered(name: string, n: number): string {
  if (n === 0) return name;
  const dot = name.lastIndexOf('.');
  return dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
}

/** Windows' Mark of the Web: the file came from the internet zone, so SmartScreen checks it. */
export function zoneIdentifier(url: string): string {
  const lines = ['[ZoneTransfer]', 'ZoneId=3'];
  // Only a plain web address, without user name or password, is recorded.
  try {
    const u = new URL(url);
    if (isWeb(url) && !u.username && !u.password) lines.push(`HostUrl=${u.href}`);
  } catch {
    // zone only
  }
  return lines.join('\r\n') + '\r\n';
}

export type LoadError =
  'offline' | 'dns' | 'certificate' | 'refused' | 'timeout' | 'stopped' | 'other';

/** Chromium net error codes, grouped into what the error page explains. */
export function loadError(code: number): LoadError {
  if (code === -106 || code === -21) return 'offline';
  if (code === -105 || code === -137) return 'dns';
  if (code <= -200 && code > -300) return 'certificate';
  if (code === -102 || code === -101 || code === -109) return 'refused';
  if (code === -7 || code === -118) return 'timeout';
  // Orquel cancelled it: an agent's page sending data, or an address on this computer.
  if (code === -20) return 'stopped';
  return 'other';
}
