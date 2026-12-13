import type { Version } from './takeover-types.ts';
export function localTime(id: string): string | null {
  const at = Date.parse(id.replace(/^local-/, ''));
  return Number.isNaN(at) ? null : new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

export function versionName(v: Pick<Version, 'id' | 'source'>): string {
  if (v.source === 'recorded') return `Version ${v.id}`;
  const at = localTime(v.id);
  return at ? `Version ${at}` : 'Local version';
}

