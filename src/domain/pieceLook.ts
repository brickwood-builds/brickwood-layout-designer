// How a piece looks from above, beyond its size and colour: where its studs are.
// The parts list (Rebrickable) gives names and sizes only, so the pieces that don't have a
// stud on every square are listed here by part number.
import { partByKey } from './catalog';
import { isModule, type Item } from './edits';

/** Rebrickable / BrickLink part number of a placed piece, if it came from a parts list. */
export function partNoOf(i: Item): string | undefined {
  return isModule(i) ? undefined : partNoOfKey(i.catalogKey);
}

/** The part number in a catalog key: library pieces are keyed by BrickLink (bl:) or Rebrickable (rb:) number. */
export function partNoOfKey(key: string | undefined): string | undefined {
  if (!key) return undefined;
  if (/^(bl|rb):/.test(key)) return key.slice(3);
  return partByKey(key)?.partNo;
}

/** Jumper plates: one stud, in the middle. */
const ONE_CENTRE_STUD = new Set(['87580', '3794', '3794a', '3794b', '15573']);

/**
 * Studs on top: 'grid' = one on every square, 'centre' = a single one in the middle (jumpers),
 * 'none' = smooth (tiles, small items).
 */
export type StudLayout = 'grid' | 'centre' | 'none';

export function studLayout(i: Item, starterHasStuds?: boolean): StudLayout {
  if (isModule(i)) return 'grid';
  if (i.smooth) return 'none';
  const no = partNoOf(i);
  if (no && ONE_CENTRE_STUD.has(no)) return 'centre';
  if (starterHasStuds !== undefined) return starterHasStuds ? 'grid' : 'none';
  return i.type === 'setupMarker' || i.type === 'piece' ? 'grid' : 'none';
}

/** Tiles (smooth pieces) get a faint inner edge, so neighbouring tiles of one colour don't merge. */
export const isTile = (i: Item) => !isModule(i) && i.type === 'piece' && !!i.smooth;

// ---------- Shapes and symbols ----------

export interface Pt {
  x: number;
  y: number;
}

/** What a part looks like from above beyond a box: its outline (within width × depth) and/or a symbol. */
export interface PieceLook {
  outline?: Pt[];
  symbol?: string;
}

/** Top-down symbols drawn over a piece or item, so tall things read at a glance. */
export const SYMBOLS: { key: string; label: string }[] = [
  { key: 'lamp', label: 'Street lamp' },
  { key: 'tree', label: 'Tree' },
];
export const symbolLabel = (key: string | undefined) => SYMBOLS.find((s) => s.key === key)?.label;

/** Points along an arc (degrees, 0 = right, 90 = down), rounded to 1/1000 stud. */
function arc(cx: number, cy: number, r: number, from: number, to: number, steps: number): Pt[] {
  const out: Pt[] = [];
  for (let k = 0; k <= steps; k++) {
    const a = ((from + ((to - from) * k) / steps) * Math.PI) / 180;
    out.push({ x: Math.round((cx + r * Math.cos(a)) * 1000) / 1000, y: Math.round((cy + r * Math.sin(a)) * 1000) / 1000 });
  }
  return out;
}

/** A quarter circle of radius n with its centre at the top-left corner (straight edges top and left). */
const quarter = (n: number): Pt[] => [{ x: 0, y: 0 }, ...arc(0, 0, n, 0, 90, Math.max(6, n * 4))];

/**
 * Shaped pieces the app knows, by part number (BrickLink and Rebrickable numbers both listed
 * where they differ). Anything else comes in as its box; a shape drawn for it can be remembered.
 */
const BUILTIN: Record<string, PieceLook> = {
  // Tile Round 1×1 Quarter.
  '25269': { outline: quarter(1) },
  // Tile Round 1×1 Half Circle: square at the back, rounded at the front.
  '24246': { outline: [{ x: 0, y: 0 }, { x: 1, y: 0 }, ...arc(0.5, 0.5, 0.5, 0, 180, 8)] },
  // Plate 2×2 Corner.
  '2420': { outline: [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 1 }, { x: 1, y: 1 }, { x: 1, y: 2 }, { x: 0, y: 2 }] },
  // Wedge Plate 6×6 Cut Corner.
  '6106': { outline: [{ x: 0, y: 0 }, { x: 6, y: 0 }, { x: 6, y: 2 }, { x: 2, y: 6 }, { x: 0, y: 6 }] },
  // Plate Round Corner 2×2, 3×3, 4×4 (quarter circles).
  '7904': { outline: quarter(2) },
  '30357': { outline: quarter(3) },
  '30565': { outline: quarter(4) },
  // Lamp posts 2×2×7.
  '2039': { symbol: 'lamp' },
  '11062': { symbol: 'lamp' },
};

export const builtinLook = (partNo: string | undefined): PieceLook | undefined => (partNo ? BUILTIN[partNo] : undefined);

/** Fit a remembered outline to a piece's size (it was drawn on one of the same part, maybe turned). */
export function fitOutline(outline: Pt[], width: number, depth: number): Pt[] | undefined {
  const w = Math.max(...outline.map((q) => q.x));
  const d = Math.max(...outline.map((q) => q.y));
  if (!(w > 0 && d > 0)) return undefined;
  if (Math.abs(w - width) < 1e-6 && Math.abs(d - depth) < 1e-6) return outline.map((q) => ({ ...q }));
  return undefined;
}

/**
 * Give things a symbol (or none). Things placed from one of your items (Library → Items) pass
 * it on to that item too, so new ones come in with it.
 */
export function setSymbol<P extends { objects: { id: string; symbol?: string; catalogKey?: string }[]; shapes: { id: string; symbol?: string }[] }>(p: P, ids: string[], symbol: string | null): P {
  const set = new Set(ids);
  const shapeIds = new Set(p.objects.filter((o) => set.has(o.id) && o.catalogKey?.startsWith('shape:')).map((o) => o.catalogKey!.slice(6)));
  const apply = <T extends { symbol?: string }>(o: T): T => {
    const { symbol: _old, ...rest } = o;
    void _old;
    return (symbol ? { ...rest, symbol } : rest) as T;
  };
  return {
    ...p,
    objects: p.objects.map((o) => (set.has(o.id) ? apply(o) : o)),
    shapes: p.shapes.map((s) => (shapeIds.has(s.id) ? apply(s) : s)),
  };
}

/** Outlines are the same corner for corner (to a thousandth of a stud). */
export const sameOutline = (a: Pt[] | undefined, b: Pt[] | undefined) =>
  !!a && !!b && a.length === b.length && a.every((q, k) => Math.abs(q.x - b[k]!.x) < 1e-3 && Math.abs(q.y - b[k]!.y) < 1e-3);
