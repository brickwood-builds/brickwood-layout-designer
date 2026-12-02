// App settings that follow the user between devices, kept apart from project files:
// a small file in the app's OneDrive folder (settings/app-settings.json) and a copy on each
// device. It holds the Rebrickable key (decision "Parts lookup source", 18 Nov 2026) and the
// shapes and symbols remembered for parts (Dec 2026: "remember shapes across everything").
//
// The key is never put in a project file, export, backup or read-only share: it lives only
// in this device's meta store (which backups don't include) and in this one OneDrive file.
// Whichever side changed it last wins; clearing the key is a change too, so it clears everywhere.
import type { ProjectRepository } from '../storage/repository';
import { RemoteChangedError, type CloudDrive } from './drive';

export const SETTINGS_PATH = 'settings/app-settings.json';
const LOCAL = 'settings:app';
const SEEN = 'cloud:seen:app-settings';

/** A part's remembered look; `forgotten` keeps a removal so it reaches other devices too. */
export interface RememberedLook {
  outline?: { x: number; y: number }[];
  symbol?: string;
  forgotten?: boolean;
  /** When it was set (ISO): the newer one wins, part by part. */
  at: string;
}

export interface AppSettings {
  /** The user's own Rebrickable API key; '' when not set. */
  rebrickableKey: string;
  /** When the key was last changed (ISO), on whichever device. */
  changedAt: string;
  /** Shapes and symbols remembered per part number. */
  pieceLooks?: Record<string, RememberedLook>;
}

const EMPTY: AppSettings = { rebrickableKey: '', changedAt: '' };

function parse(text: string): AppSettings | null {
  try {
    const v = JSON.parse(text) as Partial<AppSettings>;
    if (typeof v.rebrickableKey !== 'string' || typeof v.changedAt !== 'string') return null;
    const looks: Record<string, RememberedLook> = {};
    if (v.pieceLooks && typeof v.pieceLooks === 'object') {
      for (const [k, l] of Object.entries(v.pieceLooks)) {
        if (!l || typeof l.at !== 'string') continue;
        const outline = Array.isArray(l.outline) && l.outline.length >= 3 && l.outline.every((q) => Number.isFinite(q?.x) && Number.isFinite(q?.y)) ? l.outline.map((q) => ({ x: q.x, y: q.y })) : undefined;
        looks[k] = { at: l.at, ...(outline ? { outline } : {}), ...(typeof l.symbol === 'string' ? { symbol: l.symbol } : {}), ...(l.forgotten ? { forgotten: true } : {}) };
      }
    }
    return { rebrickableKey: v.rebrickableKey, changedAt: v.changedAt, ...(Object.keys(looks).length ? { pieceLooks: looks } : {}) };
  } catch {
    return null;
  }
}

/** Both sides' settings together: the newer key, and for each part the newer look. */
export function mergeSettings(a: AppSettings, b: AppSettings): AppSettings {
  const key = b.changedAt > a.changedAt ? b : a;
  const looks: Record<string, RememberedLook> = { ...(a.pieceLooks ?? {}) };
  for (const [k, l] of Object.entries(b.pieceLooks ?? {})) if (!looks[k] || l.at > looks[k]!.at) looks[k] = l;
  return { rebrickableKey: key.rebrickableKey, changedAt: key.changedAt, ...(Object.keys(looks).length ? { pieceLooks: looks } : {}) };
}

const same = (a: AppSettings, b: AppSettings) => JSON.stringify(a) === JSON.stringify(b);

export async function getAppSettings(repo: ProjectRepository): Promise<AppSettings> {
  return (await repo.getMeta<AppSettings>(LOCAL)) ?? EMPTY;
}

/** Change a setting on this device (it goes to OneDrive at the next sync). */
export async function setRebrickableKey(repo: ProjectRepository, key: string, now = new Date().toISOString()): Promise<AppSettings> {
  const cur = await getAppSettings(repo);
  const next: AppSettings = { ...cur, rebrickableKey: key.trim(), changedAt: now };
  await repo.setMeta(LOCAL, next);
  return next;
}

/** Remember (or with null, forget) how a part looks, for every layout. */
export async function setPieceLook(repo: ProjectRepository, partNo: string, look: { outline?: { x: number; y: number }[]; symbol?: string } | null, now = new Date().toISOString()): Promise<AppSettings> {
  const cur = await getAppSettings(repo);
  const entry: RememberedLook = look ? { at: now, ...(look.outline ? { outline: look.outline.map((q) => ({ ...q })) } : {}), ...(look.symbol ? { symbol: look.symbol } : {}) } : { at: now, forgotten: true };
  const next: AppSettings = { ...cur, pieceLooks: { ...(cur.pieceLooks ?? {}), [partNo]: entry } };
  await repo.setMeta(LOCAL, next);
  return next;
}

/**
 * Bring this device's settings and the OneDrive file into step. Returns what happened:
 * 'taken' (this device now has the other device's settings), 'sent', or null (nothing to do).
 */
export async function syncAppSettings(repo: ProjectRepository, drive: CloudDrive): Promise<'taken' | 'sent' | null> {
  const local = await repo.getMeta<AppSettings>(LOCAL);
  const remoteFile = await drive.read(SETTINGS_PATH);
  const remote = remoteFile ? parse(remoteFile.text) : null;
  if (!local && !remote) return null;
  const merged = local && remote ? mergeSettings(local, remote) : (local ?? remote)!;
  let taken = false;
  if (!local || !same(merged, local)) {
    await repo.setMeta(LOCAL, merged);
    taken = true;
  }
  if (!remote || !same(merged, remote)) {
    try {
      const { eTag } = await drive.write(SETTINGS_PATH, JSON.stringify(merged), remoteFile?.eTag ?? null);
      await repo.setMeta(SEEN, eTag);
      return taken ? 'taken' : 'sent';
    } catch (e) {
      // Another device wrote it a moment ago: the next sync sorts out which is newer.
      if (e instanceof RemoteChangedError) return taken ? 'taken' : null;
      throw e;
    }
  }
  if (remoteFile) await repo.setMeta(SEEN, remoteFile.eTag);
  return taken ? 'taken' : null;
}
