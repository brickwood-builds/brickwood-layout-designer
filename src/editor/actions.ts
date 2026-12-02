// Editor commands shared by the toolbar, keyboard shortcuts and panels.
import { levelBounds, snap, unionRect, footprint } from '../domain/geometry';
import {
  angleOf,
  turnItems,
  isModule,
  addShapedFeature,
  findFreeSpot,
  addModule,
  allItems,
  deleteItems,
  findItem,
  duplicateItems,
  insertCopies,
  itemsOnLevel,
  moveItems,
  rotateItems,
} from '../domain/edits';
import type { MilsKind } from '../domain/schema';
import { cellsForPath, eraseCells, paintCells, type Cell, type Pt } from '../domain/brush';
import { drawCurve, reshapeCurve, splinePoints } from '../domain/curves';
import { drawStairs, reshapeStairs, type StairSettings, type StairSpec } from '../domain/stairs';
import { spotsAlongPath, stamp, type StampSpot } from '../domain/stamps';
import { isStamping, paintTemplate, stampSource, stampSpacing } from './drawTool';
import { designSize, placeDesign, saveDesign } from '../domain/designs';
import { addObject, addShapedItem, defaultItemLayerId, groupItems, ungroup, withCarriedItems, type NewObject } from '../domain/objects';
import type { EditorStore } from './store';
import { lookFor } from './pieceLooks';
import { fitOutline, partNoOfKey } from '../domain/pieceLook';
import { libraryIfLoaded } from '../domain/partsLibrary';
import { lego } from '../domain/legoColors';
import { fitView, toWorld, zoomAt } from './view';

export function fitToLevel(store: EditorStore) {
  const { project, levelId, viewport } = store.getState();
  if (!viewport.width || !viewport.height) return;
  const b = levelBounds(project, levelId) ?? { x: 0, y: 0, width: 128, depth: 64 };
  store.getState().setView(fitView(b, viewport.width, viewport.height));
}

/** Select these things and bring them into view (switching level if needed). */
export function showItems(store: EditorStore, ids: string[]) {
  const s = store.getState();
  const items = ids.map((id) => findItem(s.project, id)).filter((i): i is NonNullable<typeof i> => !!i);
  if (!items.length) return;
  const levelId = items[0]!.levelId;
  const here = items.filter((i) => i.levelId === levelId);
  if (levelId !== s.levelId) s.set({ levelId });
  s.select(here.map((i) => i.id));
  const b = unionRect(here.map(footprint))!;
  const pad = Math.max(16, Math.max(b.width, b.depth) * 0.6);
  const { viewport } = store.getState();
  if (viewport.width) store.getState().setView(fitView({ x: b.x - pad, y: b.y - pad, width: b.width + pad * 2, depth: b.depth + pad * 2 }, viewport.width, viewport.height));
}

export function zoomBy(store: EditorStore, factor: number) {
  const { view, viewport } = store.getState();
  store.getState().setView(zoomAt(view, viewport.width / 2, viewport.height / 2, factor));
}

function viewCenter(store: EditorStore) {
  const { view, viewport } = store.getState();
  return toWorld(view, viewport.width / 2, viewport.height / 2);
}

/** Add a module at `at` (dropped there) or, without it, in free space near the middle of the view. */
export function addModuleAt(
  store: EditorStore,
  kind: MilsKind,
  size?: { width: number; depth: number },
  at?: { x: number; y: number },
  base?: { name: string; color: string },
) {
  const s = store.getState();
  let id = '';
  s.commit((p) => {
    const r = addModule(p, { levelId: s.levelId, kind, ...size, ...base, center: at ?? viewCenter(store), exact: !!at }, p.settings.snap);
    id = r.id;
    return r.project;
  });
  s.select([id]);
}

export type ObjectTemplate = Omit<NewObject, 'levelId' | 'center' | 'findSpace'>;

/** Add an item, marker or ride at `at` (dropped there) or near the middle of the view. */
export function addObjectAt(store: EditorStore, template: ObjectTemplate, at?: { x: number; y: number }) {
  const s = store.getState();
  template = withLook(template);
  let id = '';
  s.commit((p) => {
    const r = addObject(
      p,
      { layerId: itemLayerId(store), ...template, levelId: s.levelId, center: at ?? viewCenter(store), findSpace: !at && template.type === 'footprint' },
      p.settings.snap,
    );
    id = r.id;
    return r.project;
  });
  s.select([id]);
}

/**
 * A part comes in looking like it should from above: its remembered shape or symbol, else the
 * built-in one (wedges, quarter rounds, lamp posts…); plants and trees from the parts list get the tree symbol.
 */
export function withLook(template: ObjectTemplate): ObjectTemplate {
  if (template.outline || template.symbol) return template;
  const no = partNoOfKey(template.catalogKey);
  if (!no) return template;
  const look = lookFor(no);
  const outline = look?.outline ? fitOutline(look.outline, template.width, template.depth) : undefined;
  const lib = libraryIfLoaded();
  const symbol = look?.symbol ?? ((lib?.byBl.get(no) ?? lib?.byNo.get(no))?.category === 'Plants and trees' ? 'tree' : undefined);
  return { ...template, ...(outline ? { outline } : {}), ...(symbol ? { symbol } : {}) };
}

export function groupSelection(store: EditorStore) {
  const s = store.getState();
  if (s.selection.length < 2) return;
  s.commit((p) => groupItems(p, s.selection, '').project);
}

export function ungroupSelection(store: EditorStore) {
  const s = store.getState();
  const sel = new Set(s.selection);
  const groups = s.project.groups.filter((g) => g.memberIds.some((id) => sel.has(id)));
  if (groups.length) s.commit((p) => groups.reduce((acc, g) => ungroup(acc, g.id), p));
}

export function deleteSelection(store: EditorStore) {
  const s = store.getState();
  if (s.selection.length) s.commit((p) => deleteItems(p, s.selection), []);
}

export function rotateSelection(store: EditorStore, direction: 1 | -1) {
  const s = store.getState();
  if (s.selection.length) s.commit((p) => rotateItems(p, withCarriedItems(p, s.selection), direction, p.settings.snap));
}

/** Turn the selection by hand (degrees, clockwise), taking along what sits on it. */
export function turnSelection(store: EditorStore, degrees: number) {
  const s = store.getState();
  if (s.selection.length) s.commit((p) => turnItems(p, withCarriedItems(p, s.selection), degrees));
}

/** Set one item's angle (what sits on it turns with it). */
export function setSelectionAngle(store: EditorStore, id: string, degrees: number) {
  const s = store.getState();
  const item = allItems(s.project).find((i) => i.id === id);
  if (item) s.commit((p) => turnItems(p, withCarriedItems(p, [id]), degrees - angleOf(item)));
}

export function nudgeSelection(store: EditorStore, dx: number, dy: number) {
  const s = store.getState();
  if (!s.selection.length) return;
  const step = s.project.settings.snap === 'half' ? 0.5 : 1;
  s.commit((p) => moveItems(p, withCarriedItems(p, s.selection), dx * step, dy * step));
}

export function duplicateSelection(store: EditorStore) {
  const s = store.getState();
  if (!s.selection.length) return;
  let ids: string[] = [];
  s.commit((p) => {
    const r = duplicateItems(p, withCarriedItems(p, s.selection));
    ids = r.ids;
    return r.project;
  });
  s.select(ids);
}

export function copySelection(store: EditorStore) {
  const s = store.getState();
  const set = new Set(s.selection);
  const carried = new Set(withCarriedItems(s.project, set));
  const items = allItems(s.project).filter((i) => carried.has(i.id));
  if (items.length) s.set({ clipboard: structuredClone(items) });
}

/**
 * Paste: pick up what was copied, like a palette entry — each click (or tap) on the table puts
 * a copy down there, until Escape or Done.
 */
export function paste(store: EditorStore) {
  const s = store.getState();
  const b = unionRect(s.clipboard.map(footprint));
  if (!b) return;
  const one = s.clipboard.length === 1 ? s.clipboard[0]! : null;
  const label = one ? `copy of ${isModule(one) ? one.label || one.name || 'module' : one.name || 'item'}` : `copies of ${s.clipboard.length} things`;
  s.set({ holding: { key: 'paste', label, place: (at) => pasteAt(store, at), preview: { width: b.width, depth: b.depth, color: '#6639ba' } }, mode: 'select', measure: null, curveDraft: null });
}

/** Put a copy of the clipboard down centred at `at` (or the middle of the view), on the snap grid. */
export function pasteAt(store: EditorStore, at?: { x: number; y: number }) {
  const s = store.getState();
  const b = unionRect(s.clipboard.map(footprint));
  if (!b) return;
  const c = at ?? viewCenter(store);
  const mode = s.project.settings.snap;
  const dx = snap(c.x - b.width / 2, mode) - b.x;
  const dy = snap(c.y - b.depth / 2, mode) - b.y;
  let ids: string[] = [];
  s.commit((p) => {
    const r = insertCopies(p, s.clipboard, s.levelId, dx, dy);
    ids = r.ids;
    return r.project;
  });
  s.select(ids);
}

export function selectAll(store: EditorStore) {
  const s = store.getState();
  s.select(itemsOnLevel(s.project, s.levelId).filter((i) => isEditable(store, i.layerId)).map((i) => i.id));
}

export function isEditable(store: EditorStore, layerId: string): boolean {
  const layer = store.getState().project.layers.find((l) => l.id === layerId);
  return !!layer && layer.visible && !layer.locked;
}

/** The layer new markers and items go on: the one picked in Layers, or the default. */
export function itemLayerId(store: EditorStore): string {
  const { project, activeLayerId } = store.getState();
  return activeLayerId && project.layers.some((l) => l.id === activeLayerId) ? activeLayerId : defaultItemLayerId(project);
}

/** Finish a Draw stroke: paint (or erase) its cells as one undoable change. */
export function finishStroke(store: EditorStore, cells: Cell[]) {
  const s = store.getState();
  const layerId = itemLayerId(store);
  const template = paintTemplate(s.project, s.draw);
  if (s.draw.erase) {
    // Every layer that's visible and not locked: what you see is what the eraser takes.
    const layers = new Set(s.project.layers.filter((l) => l.visible && !l.locked).map((l) => l.id));
    s.commit((p) => eraseCells(p, s.levelId, layers, cells, { cellW: 1, cellD: 1, width: s.draw.width }).project, []);
    return;
  }
  let ids: string[] = [];
  s.commit((p) => {
    const r = paintCells(p, s.levelId, layerId, template, cells, s.draw.whenTaken);
    ids = r.ids;
    return r.project;
  });
  if (ids.length) s.select([]);
}

/** Control points without near-duplicates (a double-click lands twice on one spot). */
export function cleanCurvePoints(points: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const q of points) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(q.x - last.x, q.y - last.y) >= 0.5) out.push(q);
  }
  return out;
}

/** The stairs about to be drawn with the current Draw settings. */
export function stairSpec(store: EditorStore, points: Pt[]): StairSpec {
  const s = store.getState();
  return { ...s.draw.stair, color: s.draw.color, levelId: s.levelId, layerId: itemLayerId(store), points };
}

/** Draw › Curve or Stairs finished: lay the pieces as one editable group (one undo). */
export function finishCurve(store: EditorStore) {
  const s = store.getState();
  if (s.draw.shape === 'outline') return finishOutline(store);
  const points = cleanCurvePoints(s.curveDraft ?? []);
  s.set({ curveDraft: null });
  if (points.length < 2) return;
  if (s.draw.shape === 'stairs') {
    s.commit((p) => drawStairs(p, stairSpec(store, points))?.project ?? p, []);
    return;
  }
  if (s.draw.erase) {
    finishStroke(store, cellsForPath(splinePoints(points), { cellW: 1, cellD: 1, width: s.draw.width }));
    return;
  }
  const src = stampSource(s.project, s.draw);
  if (src.kind === 'design') {
    // Copies of a design along a curve: each copy is its own linked group.
    finishStamp(store, spotsAlongPath(splinePoints(points), stampSpacing(s.project, s.draw)));
    return;
  }
  const spacing = isStamping(s.draw) ? { spacing: stampSpacing(s.project, s.draw), turn: s.draw.turn } : {};
  s.commit((p) => drawCurve(p, { levelId: s.levelId, layerId: itemLayerId(store), points, width: s.draw.width, template: paintTemplate(p, s.draw), whenTaken: s.draw.whenTaken, ...spacing })?.project ?? p, []);
}

/**
 * Finish a shaped feature: the corners clicked become one named base, selected so it can be
 * renamed or moved. Fewer than three corners (or no area) leaves the drawing as it is.
 */
export function finishOutline(store: EditorStore): boolean {
  const s = store.getState();
  const points = s.curveDraft ?? [];
  let id = '';
  const { name, color } = s.draw.feature;
  if (s.draw.feature.kind === 'item') {
    // A small item: its own kind in the palette (Small items), one put down where drawn.
    const spec = { levelId: s.levelId, layerId: itemLayerId(store), name, color: s.draw.feature.itemColor ?? lego('Light Bluish Gray'), points };
    if (!addShapedItem(s.project, spec, s.project.settings.snap)) return false;
    s.set({ curveDraft: null });
    s.commit((p) => {
      const r = addShapedItem(p, spec, p.settings.snap)!;
      id = r.id;
      return r.project;
    });
    // Straight into editing its corners, to fix any that aren't quite right.
    s.set({ mode: 'select', editingPath: id });
    s.select([id]);
    return true;
  }
  const made = addShapedFeature(s.project, { levelId: s.levelId, name: name.trim() || 'Building', color, points }, s.project.settings.snap);
  if (!made) return false;
  s.set({ curveDraft: null });
  s.commit((p) => {
    const r = addShapedFeature(p, { levelId: s.levelId, name: name.trim() || 'Building', color, points }, p.settings.snap)!;
    id = r.id;
    return r.project;
  });
  // Done drawing: back to Select with the new feature picked, its corners ready to adjust.
  s.set({ mode: 'select', editingPath: id });
  s.select([id]);
  return true;
}

/** A stamping stroke: one piece or design copy at each spot (one undo). */
export function finishStamp(store: EditorStore, spots: StampSpot[]) {
  const s = store.getState();
  const src = stampSource(s.project, s.draw);
  s.commit((p) => stamp(p, s.levelId, itemLayerId(store), src, spots, s.draw.turn, s.draw.whenTaken).project, []);
}

/** Move a curve's or stairs' handle: lay the pieces again and keep the group selected (one undo). */
export function reshapePathTo(store: EditorStore, id: string, points: Pt[]) {
  const s = store.getState();
  const rec = s.project.curves.find((c) => c.id === id) ?? s.project.stairs.find((x) => x.id === id);
  if (!rec) return;
  let ids: string[] = [];
  s.commit((p) => {
    const next = p.curves.some((c) => c.id === id) ? reshapeCurve(p, id, points) : reshapeStairs(p, id, { points });
    ids = next.groups.find((g) => g.id === rec.groupId)?.memberIds ?? [];
    return next;
  });
  store.getState().select(ids);
}

/** Change a stairs setting (width, rise, ...): steps are laid again (one undo). */
export function updateStairs(store: EditorStore, id: string, change: Partial<StairSettings>) {
  const s = store.getState();
  const rec = s.project.stairs.find((x) => x.id === id);
  if (!rec) return;
  let ids: string[] = [];
  s.commit((p) => {
    const next = reshapeStairs(p, id, change);
    ids = next.groups.find((g) => g.id === rec.groupId)?.memberIds ?? [];
    return next;
  });
  store.getState().select(ids);
}

/** Save the selection (and what sits on it) as a design; returns false if nothing qualifies. */
export function saveSelectionAsDesign(store: EditorStore, name: string): boolean {
  const s = store.getState();
  let ok = false;
  s.commit((p) => {
    const r = saveDesign(p, withCarriedItems(p, s.selection), name);
    ok = !!r;
    return r ? r.project : p;
  });
  return ok;
}

/** Place a copy of a design at `at` (dropped there) or centred in the view. */
export function placeDesignAt(store: EditorStore, designId: string, at?: { x: number; y: number }) {
  const s = store.getState();
  const d = s.project.designs.find((x) => x.id === designId);
  if (!d) return;
  const size = designSize(d);
  let ids: string[] = [];
  s.commit((p) => {
    // Dropped: exactly there. Tapped: the nearest free space to the middle of the view.
    const corner = at
      ? { x: at.x - size.width / 2, y: at.y - size.depth / 2 }
      : findFreeSpot(p, s.levelId, Math.max(1, size.width), Math.max(1, size.depth), viewCenter(store), p.settings.snap);
    const r = placeDesign(p, designId, s.levelId, corner, p.settings.snap);
    ids = r?.ids ?? [];
    return r ? r.project : p;
  });
  s.select(ids);
}

