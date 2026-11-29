// Pure editing operations. Each returns a new Project and never mutates its input,
// so the editor can keep earlier versions for undo.
import { newId } from './ids';
import { nextLabel } from './labels';
import { baseRect, footprint, snap, unionRect, type Rect } from './geometry';
import { SpatialIndex } from './spatial';
import { cleanOutline, outlineBox, outlineOnTable, scaleOutline, type Pt } from './outline';
import { joinAt, joinDistance, keepJoins, onSurface, tablePieces, type TableJoin, type TableShape } from './tableShape';
import { MILS_SIZES, milsKindForSize, type CanvasObject, type Dimension, type Level, type MilsKind, type MilsModule, type Project, type Rotation, type Table } from './schema';

export type Item = MilsModule | CanvasObject;
export type SnapMode = Project['settings']['snap'];

export const isModule = (item: Item): item is MilsModule => 'kind' in item;

export function allItems(p: Project): Item[] {
  return [...p.modules, ...p.objects];
}

export function findItem(p: Project, id: string): Item | undefined {
  return p.modules.find((m) => m.id === id) ?? p.objects.find((o) => o.id === id);
}

export function itemsOnLevel(p: Project, levelId: string): Item[] {
  return allItems(p).filter((i) => i.levelId === levelId);
}

function mapItems(p: Project, ids: ReadonlySet<string>, fn: (item: Item) => Item): Project {
  return {
    ...p,
    modules: p.modules.map((m) => (ids.has(m.id) ? (fn(m) as MilsModule) : m)),
    objects: p.objects.map((o) => (ids.has(o.id) ? (fn(o) as CanvasObject) : o)),
  };
}

export function selectionBounds(p: Project, ids: Iterable<string>): Rect | null {
  const set = new Set(ids);
  return unionRect(allItems(p).filter((i) => set.has(i.id)).map(footprint));
}

export function moveItems(p: Project, ids: Iterable<string>, dx: number, dy: number): Project {
  if (dx === 0 && dy === 0) return p;
  return mapItems(p, new Set(ids), (i) => ({ ...i, x: i.x + dx, y: i.y + dy }));
}

export function setItemPosition(p: Project, id: string, x: number, y: number): Project {
  return mapItems(p, new Set([id]), (i) => ({ ...i, x, y }));
}

/**
 * Rotate the selection 90° clockwise (or counter-clockwise) as one block around its centre.
 * Relative positions are kept exactly; the block is then put back on the snap grid.
 */
export function rotateItems(p: Project, ids: Iterable<string>, direction: 1 | -1, mode: SnapMode): Project {
  const set = new Set(ids);
  const bounds = selectionBounds(p, set);
  if (!bounds) return p;
  const px = bounds.x + bounds.width / 2;
  const py = bounds.y + bounds.depth / 2;
  const rotated = mapItems(p, set, (i) => {
    const f = footprint(i);
    const cx = f.x + f.width / 2;
    const cy = f.y + f.depth / 2;
    // Y points down, so clockwise is (x, y) -> (-y, x) relative to the pivot.
    const ncx = direction === 1 ? px - (cy - py) : px + (cy - py);
    const ncy = direction === 1 ? py + (cx - px) : py - (cx - px);
    const rotation = ((((i.rotation + direction * 90) % 360) + 360) % 360) as Rotation;
    const nf = baseRect({ ...i, rotation });
    return { ...i, rotation, x: ncx - nf.width / 2, y: ncy - nf.depth / 2 };
  });
  // Back on the grid by the items' own boxes (a tilted piece's corners needn't be on it).
  const nb = unionRect(allItems(rotated).filter((i) => set.has(i.id)).map(baseRect))!;
  return moveItems(rotated, set, snap(nb.x, mode) - nb.x, snap(nb.y, mode) - nb.y);
}

/** An item's angle in degrees, −180 to 180 (its quarter turn plus any tilt). */
export function angleOf(i: Pick<Item, 'rotation' | 'tilt'>): number {
  const a = (((i.rotation + (i.tilt ?? 0)) % 360) + 360) % 360;
  return Math.round((a > 180 ? a - 360 : a) * 10) / 10;
}

/** Split an angle into a quarter turn and a tilt (more than −45, up to 45), to 0.1°. */
function splitAngle(angle: number): { rotation: Rotation; tilt: number } {
  const a = (((Math.round(angle * 10) / 10) % 360) + 360) % 360;
  let q = Math.round(a / 90) * 90;
  let tilt = Math.round((a - q) * 10) / 10;
  if (tilt <= -45) {
    q -= 90;
    tilt += 90;
  }
  return { rotation: ((((q % 360) + 360) % 360) as Rotation), tilt };
}

/** The same item at another angle, turned about the middle of its box (which may move to `center`). */
function atAngle<T extends Item>(i: T, angle: number, center?: { x: number; y: number }): T {
  const b = baseRect(i);
  const c = center ?? { x: b.x + b.width / 2, y: b.y + b.depth / 2 };
  const { rotation, tilt } = splitAngle(angle);
  const nb = baseRect({ ...i, rotation });
  const { tilt: _old, ...rest } = i;
  void _old;
  return { ...rest, rotation, ...(tilt ? { tilt } : {}), x: c.x - nb.width / 2, y: c.y - nb.depth / 2 } as T;
}

/**
 * Turn the selection by any number of degrees (a piece that doesn't sit square), clockwise,
 * as one block about its middle. Not put back on the grid: a turned piece sits where it is.
 */
export function turnItems(p: Project, ids: Iterable<string>, degrees: number): Project {
  const set = new Set(ids);
  const bounds = unionRect(allItems(p).filter((i) => set.has(i.id)).map(baseRect));
  if (!bounds || !degrees) return p;
  const px = bounds.x + bounds.width / 2;
  const py = bounds.y + bounds.depth / 2;
  const a = (degrees * Math.PI) / 180;
  return mapItems(p, set, (i) => {
    const b = baseRect(i);
    const cx = b.x + b.width / 2 - px;
    const cy = b.y + b.depth / 2 - py;
    // Y points down, so this turns clockwise on screen.
    const c = { x: px + cx * Math.cos(a) - cy * Math.sin(a), y: py + cx * Math.sin(a) + cy * Math.cos(a) };
    return atAngle(i, angleOf(i) + degrees, c);
  });
}

/** Set one item's angle exactly (degrees, clockwise), turning it about its middle. */
export function setItemAngle(p: Project, id: string, degrees: number): Project {
  return mapItems(p, new Set([id]), (i) => atAngle(i, degrees));
}

/** Features (bases) and small items can have their shape edited corner by corner. */
export function canEditShape(i: Item): boolean {
  return isModule(i) ? !i.label.trim() && !!i.name.trim() : i.type === 'item' || i.type === 'footprint';
}

/** An item's corners on the table: its drawn shape, or its box's four corners (turned if it is). */
export function shapeCorners(i: Item): Pt[] {
  return outlineOnTable(i) ?? (() => {
    const b = baseRect(i);
    return [
      { x: b.x, y: b.y },
      { x: b.x + b.width, y: b.y },
      { x: b.x + b.width, y: b.y + b.depth },
      { x: b.x, y: b.y + b.depth },
    ];
  })();
}

/**
 * Give an item a new shape from its corners on the table (after dragging, adding or removing
 * corners). The corners are snapped and tidied; the item is square to the grid afterwards
 * (its corners stay exactly where they were dragged). Unchanged when they don't make a shape.
 */
export function reshapeItem(p: Project, id: string, corners: Pt[], mode: SnapMode): Project {
  const pts = cleanOutline(corners, mode);
  if (!pts) return p;
  const box = outlineBox(pts);
  const plainBox = pts.length === 4 && box.outline.every((q) => (q.x === 0 || q.x === box.width) && (q.y === 0 || q.y === box.depth));
  return mapItems(p, new Set([id]), (i) => {
    const { tilt: _t, outline: _o, ...rest } = i;
    void _t;
    void _o;
    const next = { ...rest, x: box.x, y: box.y, width: box.width, depth: box.depth, rotation: 0 as Rotation, ...(plainBox ? {} : { outline: box.outline }) };
    return isModule(i) ? ({ ...next, kind: milsKindForSize(box.width, box.depth) } as Item) : (next as Item);
  });
}

/** Deleting a labelled module keeps its ID reserved: the plate still exists. */
export function deleteItems(p: Project, ids: Iterable<string>): Project {
  const set = new Set(ids);
  const known = new Set(p.storedLabels.map((l) => l.toUpperCase()));
  const freed = p.modules
    .filter((m) => set.has(m.id) && m.label.trim() && !known.has(m.label.trim().toUpperCase()))
    .map((m) => m.label.trim());
  return {
    ...p,
    storedLabels: freed.length ? [...p.storedLabels, ...freed] : p.storedLabels,
    modules: p.modules.filter((m) => !set.has(m.id)),
    objects: p.objects.filter((o) => !set.has(o.id)),
    // A group left with fewer than two members is no longer a group.
    groups: p.groups.map((g) => ({ ...g, memberIds: g.memberIds.filter((id) => !set.has(id)) })).filter((g) => g.memberIds.length > 1),
  };
}

export function updateModule(p: Project, id: string, patch: Partial<Omit<MilsModule, 'id'>>): Project {
  return { ...p, modules: p.modules.map((m) => (m.id === id ? { ...m, ...patch } : m)) };
}

export function updateObject(p: Project, id: string, patch: Partial<Omit<CanvasObject, 'id'>>): Project {
  return { ...p, objects: p.objects.map((o) => (o.id === id ? { ...o, ...patch } : o)) };
}

/** Change a module's size, keeping its centre where it was. */
export function resizeModule(p: Project, id: string, kind: MilsKind, width: number, depth: number, mode: SnapMode): Project {
  const m = p.modules.find((x) => x.id === id);
  if (!m) return p;
  const f = footprint(m);
  const nf = baseRect({ ...m, width, depth });
  const x = snap(f.x + f.width / 2 - nf.width / 2, mode);
  const y = snap(f.y + f.depth / 2 - nf.depth / 2, mode);
  return updateModule(p, id, { kind, width, depth, x, y, ...(m.outline ? { outline: scaleOutline(m.outline, m, { width, depth }) } : {}) });
}

/**
 * A shaped feature — a building or ride base that isn't a rectangle — from the corners
 * clicked on the table. Like Features › New…, it is a named base (no plate ID). Null when
 * the corners don't make a shape.
 */
export function addShapedFeature(p: Project, spec: { levelId: string; name: string; color: string; points: Pt[] }, mode: SnapMode): { project: Project; id: string } | null {
  const pts = cleanOutline(spec.points, mode);
  if (!pts) return null;
  const box = outlineBox(pts);
  const plainBox = pts.length === 4 && box.outline.every((q) => (q.x === 0 || q.x === box.width) && (q.y === 0 || q.y === box.depth));
  const module: MilsModule = {
    id: newId(),
    levelId: spec.levelId,
    layerId: moduleLayerId(p, spec.levelId),
    kind: milsKindForSize(box.width, box.depth),
    label: '',
    name: spec.name,
    x: box.x,
    y: box.y,
    width: box.width,
    depth: box.depth,
    rotation: 0,
    notes: '',
    color: spec.color,
    // Four corners of a plain rectangle: just a rectangle.
    ...(plainBox ? {} : { outline: box.outline }),
  };
  return { project: { ...p, modules: [...p.modules, module] }, id: module.id };
}

/** Layer that new modules on a level go on: the one most of its modules use. */
function moduleLayerId(p: Project, levelId: string): string {
  const counts = new Map<string, number>();
  for (const m of p.modules) if (m.levelId === levelId) counts.set(m.layerId, (counts.get(m.layerId) ?? 0) + 1);
  const best = [...counts].sort((a, b) => b[1] - a[1])[0];
  return best?.[0] ?? [...p.layers].sort((a, b) => a.order - b.order)[0]!.id;
}

/**
 * Upper-left position nearest `center` where a width × depth footprint overlaps nothing
 * on the level, preferring spots fully on a table. Falls back to the centre itself.
 */
export function findFreeSpot(p: Project, levelId: string, width: number, depth: number, center: { x: number; y: number }, mode: SnapMode) {
  const index = new SpatialIndex(itemsOnLevel(p, levelId).filter((i) => isModule(i) || i.type === 'footprint'));
  const tables = p.tables.filter((t) => t.levelId === levelId).map(footprint);
  const start = { x: snap(center.x - width / 2, mode), y: snap(center.y - depth / 2, mode) };
  const step = 8; // half a 16-stud module: fine enough to find gaps, cheap enough to search
  let offTable: { x: number; y: number } | null = null;
  for (let ring = 0; ring <= 60; ring++) {
    let best: { x: number; y: number; d: number } | null = null;
    for (let gx = -ring; gx <= ring; gx++) {
      for (let gy = -ring; gy <= ring; gy++) {
        if (Math.max(Math.abs(gx), Math.abs(gy)) !== ring) continue;
        const r = { x: start.x + gx * step, y: start.y + gy * step, width, depth };
        if (index.overlapping(r).length > 0) continue;
        if (tables.length && !onSurface(r, tables)) {
          offTable ??= { x: r.x, y: r.y };
          continue;
        }
        const d = Math.hypot(gx, gy);
        if (!best || d < best.d) best = { x: r.x, y: r.y, d };
      }
    }
    if (best) return { x: best.x, y: best.y };
  }
  return offTable ?? start;
}

export interface NewModule {
  levelId: string;
  kind: MilsKind;
  width?: number;
  depth?: number;
  center: { x: number; y: number };
  /** Place exactly at `center` (dropped by the user) instead of searching for free space. */
  exact?: boolean;
  /** A named base (ride or building built on its own plate): no MILS ID. */
  name?: string;
  color?: string;
}

export function addModule(p: Project, spec: NewModule, mode: SnapMode): { project: Project; id: string } {
  // A standard kind may be given turned (e.g. 8×16 is a 16×8 plate standing upright).
  const size = spec.width && spec.depth ? { width: spec.width, depth: spec.depth } : spec.kind === 'custom' ? { width: 32, depth: 32 } : MILS_SIZES[spec.kind];
  const at = spec.exact
    ? { x: snap(spec.center.x - size.width / 2, mode), y: snap(spec.center.y - size.depth / 2, mode) }
    : findFreeSpot(p, spec.levelId, size.width, size.depth, spec.center, mode);
  const module: MilsModule = {
    id: newId(),
    levelId: spec.levelId,
    layerId: moduleLayerId(p, spec.levelId),
    kind: spec.kind,
    label: spec.name ? '' : nextLabel(p, spec.kind),
    name: spec.name ?? '',
    x: at.x,
    y: at.y,
    width: size.width,
    depth: size.depth,
    rotation: 0,
    notes: '',
    ...(spec.color ? { color: spec.color } : {}),
  };
  return { project: { ...p, modules: [...p.modules, module] }, id: module.id };
}

/**
 * Insert copies of `sources` shifted by dx/dy onto `levelId`. Copies get new IDs;
 * labelled modules get the next free MILS IDs (a copy is a different physical plate).
 */
export function insertCopies(p: Project, sources: Item[], levelId: string, dx: number, dy: number, copyGroups = true): { project: Project; ids: string[] } {
  const taken = new Set<string>();
  const modules: MilsModule[] = [];
  const objects: CanvasObject[] = [];
  const newIds = new Map<string, string>();
  const level = p.levels.find((l) => l.id === levelId);
  for (const s of sources) {
    const layerId = p.layers.some((l) => l.id === s.layerId) ? s.layerId : p.layers[0]!.id;
    const base = { ...structuredClone(s), id: newId(), levelId: level ? levelId : s.levelId, layerId, x: s.x + dx, y: s.y + dy };
    newIds.set(s.id, base.id);
    if (isModule(s)) {
      const label = s.label.trim() ? nextLabel(p, s.kind, taken) || '' : '';
      if (label) taken.add(label);
      modules.push({ ...(base as MilsModule), label });
    } else {
      objects.push(base as CanvasObject);
    }
  }
  // Groups copied whole come along as new groups.
  const groups = (copyGroups ? p.groups : [])
    .filter((g) => g.memberIds.every((id) => newIds.has(id)))
    .map((g) => ({ id: newId(), name: `${g.name} (copy)`, memberIds: g.memberIds.map((id) => newIds.get(id)!) }));
  return {
    project: { ...p, modules: [...p.modules, ...modules], objects: [...p.objects, ...objects], groups: [...p.groups, ...groups] },
    ids: [...modules, ...objects].map((i) => i.id),
  };
}

export function duplicateItems(p: Project, ids: Iterable<string>): { project: Project; ids: string[] } {
  const set = new Set(ids);
  const sources = allItems(p).filter((i) => set.has(i.id));
  const bounds = unionRect(sources.map(footprint));
  if (!bounds || sources.length === 0) return { project: p, ids: [] };
  // Place the copy directly to the right of the original block.
  return insertCopies(p, sources, sources[0]!.levelId, bounds.width, 0);
}

export interface LevelInput {
  name: string;
  elevationIn: number;
  tableWidthIn: number;
  tableDepthIn: number;
  /** An L, U or ring instead of a plain rectangle (sizes in it win). */
  tableShape?: TableShape;
}

export function addLevel(p: Project, input: LevelInput): { project: Project; id: string } {
  const id = newId();
  const level: Level = {
    id,
    name: input.name.trim() || `Level ${p.levels.length + 1}`,
    elevationIn: input.elevationIn,
    offsetX: 0,
    offsetY: 0,
    visible: true,
    order: Math.max(...p.levels.map((l) => l.order)) + 1,
  };
  const shape: TableShape = input.tableShape ?? { kind: 'rect', widthIn: input.tableWidthIn, depthIn: input.tableDepthIn };
  return { project: setLevelTableShape({ ...p, levels: [...p.levels, level] }, id, 'Shelf', shape), id };
}

export function updateLevel(p: Project, id: string, patch: Partial<Omit<Level, 'id'>>): Project {
  return { ...p, levels: p.levels.map((l) => (l.id === id ? { ...l, ...patch } : l)) };
}

/** Only an empty level can be removed, and never the last one. */
export function canDeleteLevel(p: Project, id: string): boolean {
  return p.levels.length > 1 && !allItems(p).some((i) => i.levelId === id);
}

export function deleteLevel(p: Project, id: string): Project {
  if (!canDeleteLevel(p, id)) return p;
  return { ...p, levels: p.levels.filter((l) => l.id !== id), tables: p.tables.filter((t) => t.levelId !== id) };
}

/** Set (or create) the table of a level as a plain rectangle, sizes in inches. */
export function setLevelTable(p: Project, levelId: string, name: string, widthIn: number, depthIn: number): Project {
  return setLevelTableShape(p, levelId, name, { kind: 'rect', widthIn, depthIn });
}

/**
 * Set the table of a level to a shape (rectangle, L, U, ring). The level's tables become the
 * shape's pieces, starting where the table was (its back-left corner stays put); existing
 * table IDs are reused, so a plain resize keeps the same table.
 */
export function setLevelTableShape(p: Project, levelId: string, name: string, shape: TableShape): Project {
  const existing = p.tables.filter((t) => t.levelId === levelId);
  const origin = existing.length ? { x: Math.min(...existing.map((t) => t.x)), y: Math.min(...existing.map((t) => t.y)) } : { x: 0, y: 0 };
  const layerId = existing[0]?.layerId ?? [...p.layers].sort((a, b) => a.order - b.order)[0]!.id;
  const label = name.trim() || existing[0]?.name || 'Table';
  const pieces: Table[] = tablePieces(shape).map((r, i) => ({
    id: existing[i]?.id ?? newId(),
    levelId,
    layerId,
    name: label,
    x: origin.x + r.x,
    y: origin.y + r.y,
    width: r.width,
    depth: r.depth,
    rotation: 0,
    notes: existing[i]?.notes ?? '',
    ...(existing[i]?.equipmentId ? { equipmentId: existing[i]!.equipmentId } : {}),
  }));
  const levels = p.levels.map((l) => {
    if (l.id !== levelId) return l;
    const { tableShape: _old, tableJoins, ...rest } = l;
    void _old;
    // Joins that are still on the table stay; ones left off it (the shape changed) go.
    const joins = keepJoins(pieces.map(footprint), tableJoins ?? []);
    return { ...rest, ...(shape.kind === 'rect' ? {} : { tableShape: shape }), ...(joins.length ? { tableJoins: joins } : {}) };
  });
  return { ...p, levels, tables: [...p.tables.filter((t) => t.levelId !== levelId), ...pieces] };
}

/**
 * Mark (or unmark) where two tables meet: a click on an existing join (within `reach` studs)
 * removes it; elsewhere on the table it adds one straight across (see joinAt).
 */
export function toggleTableJoin(p: Project, levelId: string, x: number, y: number, reach: number, turned = false): Project {
  const level = p.levels.find((l) => l.id === levelId);
  if (!level) return p;
  const joins = level.tableJoins ?? [];
  const near = joins.findIndex((j) => joinDistance(j, x, y) <= reach);
  let next: TableJoin[];
  if (near >= 0) next = joins.filter((_, i) => i !== near);
  else {
    const j = joinAt(levelSurface(p, levelId), x, y, turned);
    if (!j || joins.some((o) => o.x1 === j.x1 && o.y1 === j.y1 && o.x2 === j.x2 && o.y2 === j.y2)) return p;
    next = [...joins, j];
  }
  return {
    ...p,
    levels: p.levels.map((l) => {
      if (l.id !== levelId) return l;
      const { tableJoins: _old, ...rest } = l;
      void _old;
      return next.length ? { ...rest, tableJoins: next } : rest;
    }),
  };
}

/** The table pieces of a level (its surface). */
export const levelSurface = (p: Project, levelId: string): Rect[] => p.tables.filter((t) => t.levelId === levelId).map(footprint);

// ---------- Layers ----------

export function addLayer(p: Project, name: string): { project: Project; id: string } {
  const id = newId();
  const order = Math.max(...p.layers.map((l) => l.order)) + 1;
  return { project: { ...p, layers: [...p.layers, { id, name: name.trim() || `Layer ${p.layers.length + 1}`, visible: true, locked: false, order }] }, id };
}

export function updateLayer(p: Project, id: string, patch: Partial<Omit<Project['layers'][number], 'id'>>): Project {
  return { ...p, layers: p.layers.map((l) => (l.id === id ? { ...l, ...patch } : l)) };
}

/** Only an empty layer can be removed, and never the last one. */
export function canDeleteLayer(p: Project, id: string): boolean {
  return p.layers.length > 1 && !allItems(p).some((i) => i.layerId === id) && !p.tables.some((t) => t.layerId === id);
}

export function deleteLayer(p: Project, id: string): Project {
  return canDeleteLayer(p, id) ? { ...p, layers: p.layers.filter((l) => l.id !== id) } : p;
}

export function moveToLayer(p: Project, ids: Iterable<string>, layerId: string): Project {
  if (!p.layers.some((l) => l.id === layerId)) return p;
  return mapItems(p, new Set(ids), (i) => ({ ...i, layerId }));
}

// ---------- Saved dimensions ----------

export function addDimension(p: Project, d: Omit<Dimension, 'id' | 'label'> & { label?: string }): { project: Project; id: string } {
  const id = newId();
  return { project: { ...p, dimensions: [...p.dimensions, { id, label: d.label ?? '', ...d }] }, id };
}

export function deleteDimension(p: Project, id: string): Project {
  return { ...p, dimensions: p.dimensions.filter((d) => d.id !== id) };
}

export function renameDimension(p: Project, id: string, label: string): Project {
  return { ...p, dimensions: p.dimensions.map((d) => (d.id === id ? { ...d, label: label.trim() } : d)) };
}

/**
 * The kept measurement at (x, y) on a level, if any: on its line (within `tol` studs), or on its
 * length label, which sits just above the middle of the line (`labelH` studs tall, about
 * `labelW(d)` wide). The nearest line wins.
 */
export function dimensionAt(
  p: Project,
  levelId: string,
  x: number,
  y: number,
  tol: number,
  label?: { h: number; w: (d: Dimension) => number },
): Dimension | undefined {
  let best: { d: Dimension; dist: number } | undefined;
  for (const d of p.dimensions) {
    if (d.levelId !== levelId) continue;
    const dx = d.x2 - d.x1;
    const dy = d.y2 - d.y1;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((x - d.x1) * dx + (y - d.y1) * dy) / len2)) : 0;
    let dist = Math.hypot(x - (d.x1 + t * dx), y - (d.y1 + t * dy));
    if (label) {
      const mx = (d.x1 + d.x2) / 2;
      const my = (d.y1 + d.y2) / 2;
      if (Math.abs(x - mx) <= label.w(d) / 2 && y <= my && y >= my - label.h) dist = 0;
    }
    if (dist <= tol && (!best || dist < best.dist)) best = { d, dist };
  }
  return best?.d;
}

export const dimensionLength = (d: Pick<Dimension, 'x1' | 'y1' | 'x2' | 'y2'>) => Math.hypot(d.x2 - d.x1, d.y2 - d.y1);

/** Move a layer one step up (drawn later, on top) or down in the stacking order. */
export function moveLayer(p: Project, id: string, direction: 1 | -1): Project {
  const sorted = [...p.layers].sort((a, b) => a.order - b.order);
  const i = sorted.findIndex((l) => l.id === id);
  const j = i + direction;
  if (i < 0 || j < 0 || j >= sorted.length) return p;
  const a = sorted[i]!;
  const b = sorted[j]!;
  return { ...p, layers: p.layers.map((l) => (l.id === a.id ? { ...l, order: b.order } : l.id === b.id ? { ...l, order: a.order } : l)) };
}
