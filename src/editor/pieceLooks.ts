// Shapes and symbols remembered for parts, for every layout (Dec 2026). Kept in the app
// settings (cloud/appSettings.ts), so with OneDrive on they follow the user to other devices.
// A part's look = the one remembered for it, else the app's built-in one (domain/pieceLook.ts).
import { useSyncExternalStore } from 'react';
import type { ProjectRepository } from '../storage/repository';
import { getAppSettings, setPieceLook, type RememberedLook } from '../cloud/appSettings';
import { cloud } from '../cloud/service';
import { builtinLook, type PieceLook } from '../domain/pieceLook';

let repo: ProjectRepository | null = null;
let remembered: Record<string, RememberedLook> = {};
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

async function reload() {
  if (!repo) return;
  remembered = (await getAppSettings(repo)).pieceLooks ?? {};
  changed();
}

export async function initPieceLooks(r: ProjectRepository) {
  repo = r;
  await reload();
  cloud()?.onSettingsTaken(() => void reload());
}

/** The look remembered for a part (not the built-in one), if any. */
export function rememberedLook(partNo: string | undefined): PieceLook | undefined {
  const l = partNo ? remembered[partNo] : undefined;
  return l && !l.forgotten ? { ...(l.outline ? { outline: l.outline } : {}), ...(l.symbol ? { symbol: l.symbol } : {}) } : undefined;
}

/** How a part comes in: remembered, else built in. */
export const lookFor = (partNo: string | undefined): PieceLook | undefined => rememberedLook(partNo) ?? builtinLook(partNo);

/** Remember a part's look for every layout (null forgets it: the built-in look, if any, is back). */
export async function rememberLook(partNo: string, look: PieceLook | null) {
  if (!repo) return;
  await setPieceLook(repo, partNo, look);
  await reload();
  cloud()?.syncSoon(500);
}

/** Re-render when remembered looks change (on this device or brought from another). */
export function usePieceLooks(): Record<string, RememberedLook> {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    () => remembered,
  );
}
