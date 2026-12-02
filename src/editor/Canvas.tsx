import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Circle, Ellipse, Group, Layer, Line, Rect, Shape, Stage, Text } from 'react-konva';
import type Konva from 'konva';
import { useStore } from 'zustand';
import { baseRect, footprint, rectContains, snap, unionRect, type Rect as R } from '../domain/geometry';
import { allItems, canEditShape, isModule, moveItems, reshapeItem, shapeCorners, type Item } from '../domain/edits';
import { makeDragChecker } from './dragCheck';
import { drawOrder, itemAt } from '../domain/hit';
import { labelSpot, outlineOnTable } from '../domain/outline';
import { joinAt, joinDistance, surfaceEdges, type TableJoin } from '../domain/tableShape';
import { computeStack, heightColor, type StackInfo } from '../domain/heights';
import { SpatialIndex } from '../domain/spatial';
import { MILS_COLORS, isBase, moduleDisplayName, type Project } from '../domain/schema';
import { DEFAULT_PLATE_COLOR } from '../domain/legoColors';
import { partByKey } from '../domain/catalog';
import { isTile, studLayout } from '../domain/pieceLook';
import { hasZone, zoneRect } from '../domain/zones';
import { STUDS_PER_INCH, formatLength, type DisplayUnit } from '../domain/units';
import { dimensionLength } from '../domain/edits';
import { expandToGroups, withCarriedItems } from '../domain/objects';
import { finishCurve, finishStamp, finishStroke, fitToLevel, isEditable, itemLayerId, reshapePathTo, stairSpec } from './actions';
import { stairUnits, type StairUnit } from '../domain/stairs';
import { planStamps, spotsAlongPath, spotsInBox, type StampPlan, type StampSpot } from '../domain/stamps';
import { currentPoints, splinePoints } from '../domain/curves';
import type { EditorState } from './store';
import { cellsForBox, cellsForLine, cellsForPath, type Cell } from '../domain/brush';
import { brushCell, isPointByPoint, isStamping, paintTemplate, stampSource, stampSpacing } from './drawTool';
import type { EditorStore } from './store';
import { gridStep, toScreen, toWorld, zoomAt, type View } from './view';

const ACCENT = '#1f6feb';
const WARN = '#d1242f';
const DRAG_THRESHOLD = { mouse: 3, touch: 8 };

type Gesture =
  | { type: 'pan'; startView: View; sx: number; sy: number; moved: boolean; clearOnTap: boolean }
  | { type: 'pinch'; startView: View; dist: number; mid: { x: number; y: number } }
  | { type: 'move'; ids: string[]; sx: number; sy: number; anchor: { x: number; y: number }; moved: boolean; touch: boolean }
  /** A box being drawn. `pick`: what a plain click (no drag) selects instead — the thing under it. */
  | { type: 'marquee'; sx: number; sy: number; x: number; y: number; additive: boolean; pick?: string[] }
  | { type: 'measure'; x1: number; y1: number }
  | { type: 'draw'; points: { x: number; y: number }[] }
  /** Draw › Curve: a tap/click adds a point; dragging pans instead. */
  /** Also used while holding a palette entry: a tap puts one down (`hold`), dragging pans. */
  | { type: 'curvePoint'; sx: number; sy: number; startView: View; panning: boolean; hold?: boolean; shift?: boolean }
  /** Dragging one of a curve's handles. */
  | { type: 'handle'; pathId: string; index: number; points: { x: number; y: number }[]; moved: boolean }
  /** Editing a shape: dragging a corner (or a new corner pulled out of a side). */
  | { type: 'corner'; itemId: string; index: number; points: { x: number; y: number }[]; moved: boolean };

const HANDLE_PX = 14;

/** The curve or stairs whose handles are showing: being edited, still on this level, and selected. */
function editablePath(s: EditorState) {
  if (!s.editingPath || s.mode !== 'select') return null;
  const curve = s.project.curves.find((c) => c.id === s.editingPath);
  const stairs = curve ? undefined : s.project.stairs.find((c) => c.id === s.editingPath);
  const rec = curve ?? stairs;
  const group = rec && s.project.groups.find((g) => g.id === rec.groupId);
  if (!rec || !group || rec.levelId !== s.levelId || !group.memberIds.every((id) => s.selection.includes(id))) return null;
  const points = currentPoints(s.project, rec);
  return points ? { id: rec.id, curve, stairs, points } : null;
}

/** The feature or small item whose shape is being edited (its corners showing), if any. */
function editableShape(s: EditorState): { id: string; points: { x: number; y: number }[] } | null {
  if (!s.editingPath || s.mode !== 'select' || s.holding) return null;
  const item = allItems(s.project).find((i) => i.id === s.editingPath);
  if (!item || item.levelId !== s.levelId || !canEditShape(item) || !s.selection.includes(item.id)) return null;
  return { id: item.id, points: shapeCorners(item) };
}

/** Where a new corner can be pulled out of each side (the middle of the side). */
const sideMiddles = (pts: { x: number; y: number }[]) => pts.map((q, i) => {
  const r = pts[(i + 1) % pts.length]!;
  return { x: (q.x + r.x) / 2, y: (q.y + r.y) / 2 };
});

/** Font size (studs) that keeps a one-line label inside its rectangle. */
function fitText(text: string, width: number, depth: number, max: number) {
  return Math.min(max, depth * 0.45, (width * 0.9) / Math.max(1, text.length * 0.6));
}

export function Canvas({ store }: { store: EditorStore }) {
  const project = useStore(store, (s) => s.project);
  const levelId = useStore(store, (s) => s.levelId);
  const view = useStore(store, (s) => s.view);
  const selection = useStore(store, (s) => s.selection);
  const drag = useStore(store, (s) => s.drag);
  const mode = useStore(store, (s) => s.mode);
  const showOtherLevels = useStore(store, (s) => s.showOtherLevels);
  const viewport = useStore(store, (s) => s.viewport);
  const measure = useStore(store, (s) => s.measure);
  const heightLimit = useStore(store, (s) => (s.project.features.heights ? s.heightLimit : null));
  const curveDraft = useStore(store, (s) => s.curveDraft);
  const drawShape = useStore(store, (s) => s.draw.shape);
  const editing = useStore(store, editablePathKey);
  const editingShape = useStore(store, editableShapeKey);
  /** Draw › Curve: where the pointer is, to preview the next point. */
  const [curveHover, setCurveHover] = useState<{ x: number; y: number } | null>(null);
  /** A curve handle being dragged: the curve's points as they would be. */
  const [handleDrag, setHandleDrag] = useState<{ x: number; y: number }[] | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Konva.Stage>(null);
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  /** Cells of the stroke being drawn (preview until the finger/mouse lifts). */
  const [stroke, setStroke] = useState<Cell[] | null>(null);
  /** Stamps of the stroke being drawn (pattern stamping), red where they won't fit. */
  const [stamps, setStamps] = useState<StampPlan[] | null>(null);
  const [spaceDown, setSpaceDown] = useState(false);
  const [cursor, setCursor] = useState('default');
  const spaceDownRef = useRef(false);
  /** The pointer picking something now is a finger (more slack for small things). */
  const touchHit = useRef(false);
  const holding = useStore(store, (s) => s.holding);
  // Leaving Draw › Curve drops an unfinished curve.
  useEffect(() => {
    if (mode !== 'draw' || !isPointByPoint({ shape: drawShape })) store.getState().set({ curveDraft: null });
  }, [mode, drawShape, store]);
  // Another tool puts down what was held.
  useEffect(() => {
    if (mode !== 'select') store.getState().set({ holding: null });
  }, [mode, store]);
  useEffect(() => {
    spaceDownRef.current = spaceDown;
  }, [spaceDown]);

  // Track the canvas size; fit the active level the first time we know it.
  useEffect(() => {
    const el = containerRef.current!;
    let fitted = false;
    const ro = new ResizeObserver(() => {
      store.getState().set({ viewport: { width: el.clientWidth, height: el.clientHeight } });
      if (!fitted && el.clientWidth > 0) {
        fitted = true;
        fitToLevel(store);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [store]);

  // Space held = temporary pan (mouse).
  useEffect(() => {
    const typing = (e: KeyboardEvent) => e.target instanceof HTMLElement && e.target.closest('input, textarea, select, dialog');
    const down = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !typing(e)) {
        e.preventDefault();
        setSpaceDown(true);
      }
    };
    const up = (e: KeyboardEvent) => e.code === 'Space' && setSpaceDown(false);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, []);

  const level = project.levels.find((l) => l.id === levelId) ?? project.levels[0]!;
  const editable = useMemo(() => new Set(project.layers.filter((l) => l.visible && !l.locked).map((l) => l.id)), [project.layers]);
  const visibleLayers = useMemo(() => new Set(project.layers.filter((l) => l.visible).map((l) => l.id)), [project.layers]);
  // Heights: things sitting at or above the chosen height are hidden, to see what's below.
  const heightHidden = useMemo(() => hiddenByHeight(project, level.id, heightLimit), [project, level.id, heightLimit]);
  const levelItems = useMemo(() => {
    return drawOrder(
      project,
      allItems(project).filter((i) => i.levelId === level.id && visibleLayers.has(i.layerId) && !heightHidden.has(i.id)),
    );
  }, [project, level.id, visibleLayers, heightHidden]);
  const selectedSet = useMemo(() => new Set(selection), [selection]);

  // While dragging, the moved items live on their own layer so the rest isn't redrawn.
  const draggedKey = drag ? drag.ids.join(',') : '';
  const draggedSet = useMemo(() => new Set(draggedKey ? draggedKey.split(',') : []), [draggedKey]);
  const baseItems = useMemo(() => (draggedSet.size ? levelItems.filter((i) => !draggedSet.has(i.id)) : levelItems), [levelItems, draggedSet]);
  const draggedItems = useMemo(() => levelItems.filter((i) => draggedSet.has(i.id)), [levelItems, draggedSet]);
  const checkDrag = useMemo(() => (draggedSet.size ? makeDragChecker(project, level.id, draggedSet) : null), [project, level.id, draggedSet]);
  const dragProblems = useMemo(() => (drag && checkDrag ? checkDrag(drag.dx, drag.dy) : new Set<string>()), [drag, checkDrag]);
  // Labels only re-render when zoom crosses one of these steps (not on every wheel tick).
  const labelZoom = Math.pow(2, Math.round(Math.log2(view.scale) * 4) / 4);
  const showLabels = project.settings.showLabels;
  // Plates with a feature built on them: their name moves to the top edge, out of the way.
  const builtOn = useMemo(() => {
    const solids = levelItems.filter((i) => isModule(i) || i.type === 'footprint');
    const index = new SpatialIndex(solids);
    const out = new Set<string>();
    for (const s of solids) {
      const r = footprint(s);
      for (const id of index.overlapping(r)) if (id !== s.id && rectContains(r, footprint(solids.find((x) => x.id === id)!))) out.add(s.id);
    }
    return out;
  }, [levelItems]);
  const shading = useMemo(() => {
    if (!project.features.heights || !project.settings.heightShading) return null;
    const stack = computeStack(project, level.id);
    const max = Math.max(0, ...[...stack.values()].map((i) => i.top));
    return { stack, max };
  }, [project, level.id]);
  const plateColors = project.settings.moduleColors === 'plate';
  // Studs appear once they are big enough to aim at.
  const studsVisible = view.scale >= STUD_MIN_PX;

  // Gesture handling on the container with Pointer Events (mouse, pen and touch alike).
  const gesture = useRef<Gesture | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());

  useEffect(() => {
    const el = containerRef.current!;
    const local = (e: MouseEvent) => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const hitTest = (p: { x: number; y: number }): Item | null => {
      const s = store.getState();
      const w = toWorld(s.view, p.x, p.y);
      // A few pixels of slack for small things (more for a finger).
      const reach = (touchHit.current ? 12 : 6) / s.view.scale;
      return itemAt(s.project, s.levelId, w.x, w.y, hiddenByHeight(s.project, s.levelId, s.project.features.heights ? s.heightLimit : null), reach);
    };
    /** Put a curve or stairs handle under the pointer (snapped). */
    const moveHandle = (g: Extract<Gesture, { type: 'handle' }>, p: { x: number; y: number }) => {
      const s = store.getState();
      const w = toWorld(s.view, p.x, p.y);
      // Stairs straighten onto whole studs anyway; curves may be finer.
      const mode = s.project.stairs.some((x) => x.id === g.pathId) ? 'full' : s.project.settings.snap === 'free' ? 'free' : 'half';
      const next = { x: snap(w.x, mode), y: snap(w.y, mode) };
      const cur = g.points[g.index]!;
      if (next.x === cur.x && next.y === cur.y) return;
      g.points[g.index] = next;
      g.moved = true;
    };
    /** Put a shape's corner under the pointer (on the snap grid). */
    const moveCorner = (g: Extract<Gesture, { type: 'corner' }>, p: { x: number; y: number }) => {
      const s = store.getState();
      const w = toWorld(s.view, p.x, p.y);
      const next = { x: snap(w.x, s.project.settings.snap), y: snap(w.y, s.project.settings.snap) };
      const cur = g.points[g.index]!;
      if (next.x === cur.x && next.y === cur.y) return;
      g.points[g.index] = next;
      g.moved = true;
    };
    const endDrag = (commit: boolean) => {
      const s = store.getState();
      const d = s.drag;
      s.set({ drag: null });
      if (commit && d && (d.dx !== 0 || d.dy !== 0)) s.commit((p) => moveItems(p, d.ids, d.dx, d.dy));
    };

    const onDown = (e: PointerEvent) => {
      if (e.button === 2) return;
      el.setPointerCapture(e.pointerId);
      const p = local(e);
      pointers.current.set(e.pointerId, p);
      const s = store.getState();
      if (pointers.current.size === 2) {
        // Second finger: switch whatever was happening into a pinch.
        endDrag(false);
        setMarquee(null);
        setStroke(null);
        setStamps(null);
        const [a, b] = [...pointers.current.values()] as [{ x: number; y: number }, { x: number; y: number }];
        gesture.current = { type: 'pinch', startView: s.view, dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
        return;
      }
      if (pointers.current.size > 2) return;
      const touch = e.pointerType === 'touch';
      touchHit.current = touch;
      const es = e.button === 0 && !spaceDownRef.current ? editableShape(s) : null;
      if (es) {
        // A corner: drag it. A side's middle: pull a new corner out of it.
        const reach = touch ? HANDLE_PX * 1.6 : HANDLE_PX;
        const near = (q: { x: number; y: number }) => {
          const sp = toScreen(s.view, q.x, q.y);
          return Math.hypot(sp.x - p.x, sp.y - p.y);
        };
        let best = -1;
        let bestD = reach;
        es.points.forEach((q, i) => {
          if (near(q) <= bestD) {
            best = i;
            bestD = near(q);
          }
        });
        if (best >= 0) {
          gesture.current = { type: 'corner', itemId: es.id, index: best, points: es.points.map((q) => ({ ...q })), moved: false };
          return;
        }
        const mids = sideMiddles(es.points);
        const side = mids.findIndex((q) => near(q) <= reach * 0.8);
        if (side >= 0) {
          const points = es.points.map((q) => ({ ...q }));
          points.splice(side + 1, 0, { ...mids[side]! });
          gesture.current = { type: 'corner', itemId: es.id, index: side + 1, points, moved: false };
          setHandleDrag(points);
          return;
        }
      }
      const ec = e.button === 0 && !spaceDownRef.current ? editablePath(s) : null;
      if (ec) {
        let best = -1;
        let bestD = (touch ? HANDLE_PX * 1.6 : HANDLE_PX);
        ec.points.forEach((q, i) => {
          const sp = toScreen(s.view, q.x, q.y);
          const d = Math.hypot(sp.x - p.x, sp.y - p.y);
          if (d <= bestD) {
            best = i;
            bestD = d;
          }
        });
        if (best >= 0) {
          gesture.current = { type: 'handle', pathId: ec.id, index: best, points: ec.points.map((q) => ({ ...q })), moved: false };
          return;
        }
      }
      if (s.mode === 'draw' && isPointByPoint(s.draw) && e.button === 0 && !spaceDownRef.current) {
        gesture.current = { type: 'curvePoint', sx: p.x, sy: p.y, startView: s.view, panning: false };
        return;
      }
      // Holding a palette entry: a tap puts one down (even on top of something), a drag pans.
      if (s.holding && s.mode === 'select' && e.button === 0 && !spaceDownRef.current) {
        gesture.current = { type: 'curvePoint', sx: p.x, sy: p.y, startView: s.view, panning: false, hold: true, shift: e.shiftKey };
        return;
      }
      if (s.mode === 'draw' && e.button === 0 && !spaceDownRef.current) {
        const w = toWorld(s.view, p.x, p.y);
        gesture.current = { type: 'draw', points: [w] };
        if (isStamping(s.draw)) setStamps(strokeStamps(store, [w]));
        else setStroke(strokeCells(store, [w]));
        return;
      }
      if (s.mode === 'measure' && e.button === 0 && !spaceDownRef.current) {
        const w = toWorld(s.view, p.x, p.y);
        const mode = s.project.settings.snap;
        const x1 = snap(w.x, mode);
        const y1 = snap(w.y, mode);
        gesture.current = { type: 'measure', x1, y1 };
        s.set({ measure: { x1, y1, x2: x1, y2: y1 } });
        return;
      }
      if (e.button === 1 || spaceDownRef.current || s.mode === 'pan') {
        gesture.current = { type: 'pan', startView: s.view, sx: p.x, sy: p.y, moved: false, clearOnTap: false };
        return;
      }
      const hit = hitTest(p);
      // With a mouse, only what's already selected can be dragged. On anything else a click
      // picks it and a drag draws a box — a layout is plates edge to edge, so there's rarely
      // bare table to start a box on.
      if (hit && !touch && !s.selection.includes(hit.id)) {
        const unit = e.altKey ? [hit.id] : expandToGroups(s.project, [hit.id]);
        gesture.current = { type: 'marquee', sx: p.x, sy: p.y, x: p.x, y: p.y, additive: e.shiftKey || e.metaKey || e.ctrlKey, pick: unit };
        return;
      }
      if (hit) {
        const additive = e.shiftKey || e.metaKey || e.ctrlKey;
        // A grouped item brings its whole group, unless Alt picks the single piece.
        const unit = e.altKey ? [hit.id] : expandToGroups(s.project, [hit.id]);
        let sel = s.selection;
        if (additive) sel = sel.includes(hit.id) ? sel.filter((id) => !unit.includes(id)) : [...sel, ...unit];
        else if (e.altKey || !sel.includes(hit.id)) sel = unit;
        s.select(sel);
        if (sel.includes(hit.id)) {
          // Markers sitting on a moved module come along.
          gesture.current = { type: 'move', ids: withCarriedItems(s.project, sel), sx: p.x, sy: p.y, anchor: { x: hit.x, y: hit.y }, moved: false, touch };
        }
        return;
      }
      // Empty table (nothing under the pointer): dragging moves the view, a click lets go of
      // the selection. Shift/Ctrl-drag draws a selection box from here instead (adding to it).
      if (touch || !(e.shiftKey || e.metaKey || e.ctrlKey)) {
        gesture.current = { type: 'pan', startView: s.view, sx: p.x, sy: p.y, moved: false, clearOnTap: true };
      } else {
        gesture.current = { type: 'marquee', sx: p.x, sy: p.y, x: p.x, y: p.y, additive: e.shiftKey || e.metaKey || e.ctrlKey };
      }
    };

    const onMove = (e: PointerEvent) => {
      const p = local(e);
      const s = store.getState();
      if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, p);
      if (e.pointerType === 'mouse') {
        const w = toWorld(s.view, p.x, p.y);
        s.set({ pointer: w });
      }
      const g = gesture.current;
      if (!g && s.mode === 'draw' && isPointByPoint(s.draw) && s.curveDraft?.length) setCurveHover(toWorld(s.view, p.x, p.y));
      if (!g) {
        if (e.pointerType === 'mouse') {
          touchHit.current = false;
          // Select: the arrow (a move cursor over something that can be dragged).
          const over = s.mode === 'select' && !s.holding ? hitTest(p) : null;
          setCursor(spaceDownRef.current || s.mode === 'pan' ? 'grab' : s.mode === 'measure' || s.mode === 'draw' || s.holding ? 'crosshair' : over && s.selection.includes(over.id) ? 'move' : 'default');
        }
        return;
      }
      if (g.type === 'pinch') {
        const pts = [...pointers.current.values()];
        if (pts.length < 2) return;
        const [a, b] = pts as [{ x: number; y: number }, { x: number; y: number }];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const zoomed = zoomAt(g.startView, g.mid.x, g.mid.y, dist / g.dist);
        s.setView({ ...zoomed, x: zoomed.x + mid.x - g.mid.x, y: zoomed.y + mid.y - g.mid.y });
      } else if (g.type === 'pan') {
        // A click isn't a drag: the view only moves once the pointer really travels.
        if (!g.moved && Math.hypot(p.x - g.sx, p.y - g.sy) <= (e.pointerType === 'touch' ? DRAG_THRESHOLD.touch : DRAG_THRESHOLD.mouse)) return;
        g.moved = true;
        s.setView({ ...g.startView, x: g.startView.x + p.x - g.sx, y: g.startView.y + p.y - g.sy });
        setCursor('grabbing');
      } else if (g.type === 'move') {
        if (!g.moved && Math.hypot(p.x - g.sx, p.y - g.sy) < (g.touch ? DRAG_THRESHOLD.touch : DRAG_THRESHOLD.mouse)) return;
        g.moved = true;
        const mode = s.project.settings.snap;
        // Snap the grabbed item's corner, and move everything selected by the same amount.
        const dx = snap(g.anchor.x + (p.x - g.sx) / s.view.scale, mode) - g.anchor.x;
        const dy = snap(g.anchor.y + (p.y - g.sy) / s.view.scale, mode) - g.anchor.y;
        if (!s.drag || s.drag.dx !== dx || s.drag.dy !== dy) s.set({ drag: { ids: g.ids, dx, dy } });
      } else if (g.type === 'curvePoint') {
        if (!g.panning && Math.hypot(p.x - g.sx, p.y - g.sy) > (e.pointerType === 'touch' ? DRAG_THRESHOLD.touch : DRAG_THRESHOLD.mouse * 2)) g.panning = true;
        if (g.panning) s.setView({ ...g.startView, x: g.startView.x + p.x - g.sx, y: g.startView.y + p.y - g.sy });
      } else if (g.type === 'handle') {
        moveHandle(g, p);
        setHandleDrag([...g.points]);
      } else if (g.type === 'corner') {
        moveCorner(g, p);
        setHandleDrag([...g.points]);
      } else if (g.type === 'draw') {
        g.points.push(toWorld(s.view, p.x, p.y));
        if (isStamping(s.draw)) setStamps(strokeStamps(store, g.points));
        else setStroke(strokeCells(store, g.points));
      } else if (g.type === 'measure') {
        const w = toWorld(s.view, p.x, p.y);
        const mode = s.project.settings.snap;
        let x2 = snap(w.x, mode);
        let y2 = snap(w.y, mode);
        // Shift keeps the line straight across or down.
        if (e.shiftKey) {
          if (Math.abs(x2 - g.x1) > Math.abs(y2 - g.y1)) y2 = g.y1;
          else x2 = g.x1;
        }
        s.set({ measure: { x1: g.x1, y1: g.y1, x2, y2 } });
      } else if (g.type === 'marquee') {
        g.x = p.x;
        g.y = p.y;
        setMarquee({ x: Math.min(g.sx, p.x), y: Math.min(g.sy, p.y), w: Math.abs(p.x - g.sx), h: Math.abs(p.y - g.sy) });
      }
    };

    const onUp = (e: PointerEvent, cancelled = false) => {
      pointers.current.delete(e.pointerId);
      const g = gesture.current;
      const s = store.getState();
      if (!g) return;
      if (g.type === 'pinch') {
        if (pointers.current.size === 0) gesture.current = null;
        return;
      }
      gesture.current = null;
      if (g.type === 'curvePoint') {
        if (g.hold) {
          if (!cancelled && !g.panning) s.holding?.place(toWorld(s.view, g.sx, g.sy), { shift: g.shift });
          return;
        }
        if (!cancelled && !g.panning) {
          const w = toWorld(s.view, g.sx, g.sy);
          s.set({ curveDraft: [...(s.curveDraft ?? []), w] });
          setCurveHover(w);
        }
        return;
      }
      if (g.type === 'corner') {
        setHandleDrag(null);
        if (!cancelled) moveCorner(g, local(e));
        // A corner pulled out of a side counts even if not moved further (it's a new corner).
        const added = g.points.length !== (editableShape(s)?.points.length ?? g.points.length);
        if (!cancelled && (g.moved || added)) s.commit((pr) => reshapeItem(pr, g.itemId, g.points, pr.settings.snap));
        return;
      }
      if (g.type === 'handle') {
        setHandleDrag(null);
        // The last moves can be merged away on a busy device: finish where the pointer was let go.
        if (!cancelled) moveHandle(g, local(e));
        if (!cancelled && g.moved) reshapePathTo(store, g.pathId, g.points);
        return;
      }
      if (g.type === 'draw') {
        setStroke(null);
        setStamps(null);
        if (cancelled) return;
        if (isStamping(s.draw)) finishStamp(store, strokeSpots(store, g.points));
        else finishStroke(store, strokeCells(store, g.points));
        return;
      }
      if (g.type === 'measure') {
        if (cancelled) s.set({ measure: null });
        return;
      }
      if (g.type === 'move') endDrag(!cancelled && g.moved);
      else if (g.type === 'pan') {
        if (g.clearOnTap && !g.moved && !cancelled) s.select([]);
        setCursor('default');
      } else if (g.type === 'marquee') {
        setMarquee(null);
        if (cancelled) return;
        if (Math.abs(g.x - g.sx) < 4 && Math.abs(g.y - g.sy) < 4) {
          // A click: pick what's under it (Shift adds it), or let go on bare table.
          if (g.pick) s.select(g.additive ? [...s.selection.filter((id) => !g.pick!.includes(id)), ...g.pick] : g.pick);
          else if (!g.additive) s.select([]);
          return;
        }
        // Everything fully inside the box (like Visio), and the groups they belong to.
        const a = toWorld(s.view, Math.min(g.sx, g.x), Math.min(g.sy, g.y));
        const b = toWorld(s.view, Math.max(g.sx, g.x), Math.max(g.sy, g.y));
        const box = { x: a.x, y: a.y, width: b.x - a.x, depth: b.y - a.y };
        const candidates = allItems(s.project).filter((i) => i.levelId === s.levelId && isEditable(store, i.layerId));
        const hits = expandToGroups(s.project, new SpatialIndex(candidates).intersecting(box).filter((id) => rectContains(box, footprint(candidates.find((c) => c.id === id)!))));
        s.select(g.additive ? [...s.selection, ...hits] : hits);
      }
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const p = local(e);
      const s = store.getState();
      // Trackpad pinch arrives as ctrl+wheel with small deltas.
      const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
      s.setView(zoomAt(s.view, p.x, p.y, factor));
    };
    const onLeave = () => {
      store.getState().set({ pointer: null });
      setCurveHover(null);
    };
    const onDbl = (e: MouseEvent) => {
      const s = store.getState();
      if (s.mode === 'draw' && isPointByPoint(s.draw)) finishCurve(store);
      // Editing a shape: double-click a corner to remove it (a shape keeps at least three).
      const es = editableShape(s);
      if (es && es.points.length > 3) {
        const p = local(e);
        const i = es.points.findIndex((q) => {
          const sp = toScreen(s.view, q.x, q.y);
          return Math.hypot(sp.x - p.x, sp.y - p.y) <= HANDLE_PX;
        });
        if (i >= 0) s.commit((pr) => reshapeItem(pr, es.id, es.points.filter((_, k) => k !== i), pr.settings.snap));
      }
    };
    const onUpEvt = (e: PointerEvent) => onUp(e);
    const onCancel = (e: PointerEvent) => onUp(e, true);

    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUpEvt);
    el.addEventListener('pointercancel', onCancel);
    el.addEventListener('pointerleave', onLeave);
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('dblclick', onDbl);
    return () => {
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUpEvt);
      el.removeEventListener('pointercancel', onCancel);
      el.removeEventListener('pointerleave', onLeave);
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('dblclick', onDbl);
    };
  }, [store]);

  // Test/automation hook: map studs on the active level to page coordinates.
  useEffect(() => {
    (window as unknown as { __brickwoodEditor?: unknown }).__brickwoodEditor = {
      toPage: (x: number, y: number) => {
        const r = containerRef.current!.getBoundingClientRect();
        const p = toScreen(store.getState().view, x, y);
        return { x: p.x + r.left, y: p.y + r.top };
      },
      state: () => store.getState(),
    };
  }, [store]);

  const otherLevels = showOtherLevels ? project.levels.filter((l) => l.id !== level.id && l.visible) : [];
  const effectiveCursor = mode === 'pan' || spaceDown ? (cursor === 'grabbing' ? 'grabbing' : 'grab') : cursor;

  return (
    <div
      ref={containerRef}
      className="canvas"
      style={{ cursor: effectiveCursor }}
      data-testid="canvas"
      onContextMenu={(e) => e.preventDefault()}
    >
      {viewport.width > 0 && (
        <Stage ref={stageRef} width={viewport.width} height={viewport.height}>
          <Layer listening={false}>
            <Group x={view.x} y={view.y} scaleX={view.scale} scaleY={view.scale}>
              {otherLevels.map((l) => (
                <Group key={l.id} x={l.offsetX - level.offsetX} y={l.offsetY - level.offsetY} opacity={0.3} listening={false}>
                  <LevelContent project={project} levelId={l.id} visibleLayers={visibleLayers} />
                </Group>
              ))}
              <TableSurface rects={project.tables.filter((t) => t.levelId === level.id).map(footprint)} joins={level.tableJoins} fill="#d9b27c" stroke="#a67c45" width={1.5} />
              {holding?.key === 'joins' && <JoinGhost store={store} />}
              <Grid view={view} viewport={viewport} />
              <Items items={baseItems} dx={0} dy={0} selected={selectedSet} problems={EMPTY} editable={editable} plateColors={plateColors} />
              {studsVisible && <Studs items={baseItems} view={view} viewport={viewport} />}
              <Symbols items={baseItems} />
              {shading && <HeightShading items={baseItems} stack={shading.stack} max={shading.max} />}
              {showLabels && <Labels items={baseItems} dx={0} dy={0} zoom={labelZoom} builtOn={builtOn} />}
              {showLabels && <ItemNames items={baseItems} dx={0} dy={0} zoom={labelZoom} />}
            </Group>
          </Layer>
          <Layer listening={false}>
            <Group x={view.x} y={view.y} scaleX={view.scale} scaleY={view.scale}>
              {drag && (
                <>
                  <Items items={draggedItems} dx={drag.dx} dy={drag.dy} selected={selectedSet} problems={dragProblems} editable={editable} plateColors={plateColors} />
                  {showLabels && <Labels items={draggedItems} dx={drag.dx} dy={drag.dy} zoom={labelZoom} builtOn={builtOn} />}
                  {showLabels && <ItemNames items={draggedItems} dx={drag.dx} dy={drag.dy} zoom={labelZoom} />}
                </>
              )}
              {levelItems.filter(hasZone).map((i) => {
                const off = drag && draggedSet.has(i.id) ? drag : null;
                const z = zoneRect(i, off?.dx ?? 0, off?.dy ?? 0);
                return <Rect key={`zone-${i.id}`} x={z.x} y={z.y} width={z.width} height={z.depth} stroke="#d97706" strokeWidth={1.5} strokeScaleEnabled={false} dash={[8 / view.scale, 5 / view.scale]} fill="rgba(217,119,6,0.06)" listening={false} />;
              })}
              {project.groups
                .filter((g) => g.memberIds.length > 0 && g.memberIds.every((id) => selectedSet.has(id)))
                .map((g) => {
                  const members = levelItems.filter((i) => g.memberIds.includes(i.id));
                  const b = unionRect(members.map((i) => footprint(drag && draggedSet.has(i.id) ? { ...i, x: i.x + drag.dx, y: i.y + drag.dy } : i)));
                  if (!b) return null;
                  const pad = 6 / view.scale;
                  return <Rect key={g.id} x={b.x - pad} y={b.y - pad} width={b.width + pad * 2} height={b.depth + pad * 2} stroke={ACCENT} strokeWidth={1.5} strokeScaleEnabled={false} dash={[6 / view.scale, 4 / view.scale]} listening={false} />;
                })}
            </Group>
            <Group x={view.x} y={view.y} scaleX={view.scale} scaleY={view.scale} listening={false}>
              {project.dimensions
                .filter((d) => d.levelId === level.id)
                .map((d) => (
                  <DimensionLine key={d.id} d={d} scale={view.scale} unit={project.settings.displayUnit} />
                ))}
              {measure && <DimensionLine d={measure} scale={view.scale} unit={project.settings.displayUnit} live />}
              {stroke && <StrokePreview cells={stroke} store={store} />}
              {stamps && <StampsPreview plan={stamps} store={store} />}
              {curveDraft && curveDraft.length > 0 && <CurveDraftPreview store={store} points={curveHover ? [...curveDraft, curveHover] : curveDraft} ctrl={curveDraft} scale={view.scale} />}
              {holding?.preview && <HoldGhost store={store} preview={holding.preview} />}
              {editingShape && <ShapeHandles points={handleDrag ?? editingShape.points} scale={view.scale} />}
              {editing && <CurveHandles store={store} points={handleDrag ?? editing.points} scale={view.scale} dragging={!!handleDrag} />}
            </Group>
            <Rulers view={view} viewport={viewport} unit={project.settings.displayUnit} />
            {marquee && <Rect x={marquee.x} y={marquee.y} width={marquee.w} height={marquee.h} fill="rgba(31,111,235,0.1)" stroke={ACCENT} strokeWidth={1} dash={[4, 3]} listening={false} />}
          </Layer>
        </Stage>
      )}
    </div>
  );
}

const EMPTY: ReadonlySet<string> = new Set();

const STUD_MIN_PX = 7;

interface ItemsProps {
  items: Item[];
  dx: number;
  dy: number;
  selected: ReadonlySet<string>;
  problems: ReadonlySet<string>;
  editable: ReadonlySet<string>;
  /** "Finished look": modules in their real plate colour. */
  plateColors: boolean;
}

/** All shapes of one layer. Memoised per item, so a selection change redraws only what changed. */
const Items = memo(function Items({ items, dx, dy, selected, problems, editable, plateColors }: ItemsProps) {
  return (
    <>
      {items.map((item) => (
        <ItemShape
          key={item.id}
          item={item}
          dx={dx}
          dy={dy}
          selected={selected.has(item.id)}
          problem={problems.has(item.id)}
          locked={!editable.has(item.layerId)}
          plateColors={plateColors}
        />
      ))}
    </>
  );
});

const ItemShape = memo(function ItemShape({
  item,
  dx,
  dy,
  selected,
  problem,
  locked,
  plateColors,
}: {
  item: Item;
  dx: number;
  dy: number;
  selected: boolean;
  problem: boolean;
  locked: boolean;
  plateColors: boolean;
}) {
  const r = footprint({ ...item, x: item.x + dx, y: item.y + dy });
  const module = isModule(item);
  const fill = module ? moduleFill(item, plateColors) : item.color;
  const stroke = problem ? WARN : selected ? ACCENT : 'rgba(0,0,0,0.45)';
  // Stroke widths are in screen pixels, so zooming doesn't need a re-render.
  const common = {
    id: item.id,
    fill,
    stroke,
    strokeWidth: problem || selected ? 3 : 1,
    strokeScaleEnabled: false,
    perfectDrawEnabled: false,
    listening: !locked,
  };
  const pts = outlineOnTable({ ...item, x: item.x + dx, y: item.y + dy });
  if (pts) return <Line {...common} points={pts.flatMap((q) => [q.x, q.y])} closed opacity={!module && item.type === 'footprint' ? 0.85 : 1} />;
  return !module && item.round ? (
    <Ellipse {...common} x={r.x + r.width / 2} y={r.y + r.depth / 2} radiusX={r.width / 2} radiusY={r.depth / 2} />
  ) : (
    <Rect {...common} x={r.x} y={r.y} width={r.width} height={r.depth} opacity={!module && item.type === 'footprint' ? 0.85 : 1} />
  );
});

/**
 * Names of small items set to show theirs (a game building): the same size on screen at any
 * zoom, white with a dark edge so they read on any colour, so the whole layout shows what's where.
 */
const ItemNames = memo(function ItemNames({ items, dx, dy, zoom }: { items: Item[]; dx: number; dy: number; zoom: number }) {
  const fontSize = 12 / zoom;
  const box = 400 / zoom;
  return (
    <>
      {items.map((item) => {
        if (isModule(item) || !item.showName || !item.name) return null;
        const r = footprint({ ...item, x: item.x + dx, y: item.y + dy });
        return (
          <Text
            key={item.id}
            x={r.x + r.width / 2 - box / 2}
            y={r.y + r.depth / 2 - fontSize / 2}
            width={box}
            text={item.name}
            fontSize={fontSize}
            fontFamily="system-ui, sans-serif"
            fontStyle="bold"
            fill="#ffffff"
            stroke="rgba(0,0,0,0.8)"
            strokeWidth={3 / zoom}
            fillAfterStrokeEnabled
            align="center"
            wrap="none"
            listening={false}
            perfectDrawEnabled={false}
          />
        );
      })}
    </>
  );
});

/** Module IDs and ride names. Hidden when too small to read (adaptive detail); small items unlabelled. */
const Labels = memo(function Labels({ items, dx, dy, zoom, builtOn }: { items: Item[]; dx: number; dy: number; zoom: number; builtOn: ReadonlySet<string> }) {
  return (
    <>
      {items.map((item) => {
        const module = isModule(item);
        if (!module && item.type !== 'footprint') return null;
        const text = module ? moduleDisplayName(item) : item.name;
        const full = footprint({ ...item, x: item.x + dx, y: item.y + dy });
        const pts = outlineOnTable({ ...item, x: item.x + dx, y: item.y + dy });
        const spot = pts && labelSpot(pts);
        // A shaped feature: around a spot inside it. Something built on it: a band along the
        // top edge instead of the middle.
        const r = spot
          ? { x: spot.x - full.width * 0.3, y: spot.y - full.depth * 0.15, width: full.width * 0.6, depth: full.depth * 0.3 }
          : builtOn.has(item.id)
            ? { ...full, y: full.y + 0.5, depth: Math.min(full.depth / 4, 6) }
            : full;
        const fontSize = fitText(text, r.width, r.depth, module ? 5 : 6);
        if (!text || fontSize * zoom < 7) return null;
        return (
          <Text
            key={item.id}
            x={r.x}
            y={r.y}
            width={r.width}
            height={r.depth}
            text={text}
            fontSize={fontSize}
            fontFamily="system-ui, sans-serif"
            fontStyle={module ? 'normal' : 'bold'}
            fill={module ? '#1b1b1b' : '#ffffff'}
            align="center"
            verticalAlign="middle"
            wrap="none"
            listening={false}
            perfectDrawEnabled={false}
          />
        );
      })}
    </>
  );
});

/**
 * A level's table: its pieces filled, and one outline around the whole shape (an L, U or ring
 * of tables reads as one surface, with no seams where the pieces meet).
 */
function TableSurface({ rects, joins, fill, stroke, width, dash, scaled }: { rects: R[]; joins?: TableJoin[]; fill?: string; stroke: string; width: number; dash?: number[]; scaled?: boolean }) {
  const edges = useMemo(() => surfaceEdges(rects), [rects]);
  return (
    <>
      {/* Fills overlap by a hair so the joins between tables never show as a seam. */}
      {fill && rects.map((r, i) => <Rect key={i} x={r.x - 0.05} y={r.y - 0.05} width={r.width + 0.1} height={r.depth + 0.1} fill={fill} listening={false} perfectDrawEnabled={false} />)}
      <Shape
        listening={false}
        stroke={stroke}
        strokeWidth={width}
        strokeScaleEnabled={!!scaled}
        dash={dash}
        sceneFunc={(ctx, shape) => {
          ctx.beginPath();
          for (const e of edges) {
            ctx.moveTo(e.x1, e.y1);
            ctx.lineTo(e.x2, e.y2);
          }
          ctx.strokeShape(shape);
        }}
      />
      {/* Where one table ends and the next begins: dashed, a shade darker than the edge. */}
      {joins?.map((j, i) => (
        <Line key={`j${i}`} points={[j.x1, j.y1, j.x2, j.y2]} stroke="#7a5a2f" strokeWidth={scaled ? width : 1.5} strokeScaleEnabled={!!scaled} dash={scaled ? [1, 1] : [6, 4]} listening={false} />
      ))}
    </>
  );
}

/** Marking joins: where a click would put one (or which one it would remove). */
function JoinGhost({ store }: { store: EditorStore }) {
  const pointer = useStore(store, (s) => s.pointer);
  const project = useStore(store, (s) => s.project);
  const levelId = useStore(store, (s) => s.levelId);
  const scale = useStore(store, (s) => s.view.scale);
  if (!pointer) return null;
  const joins = project.levels.find((l) => l.id === levelId)?.tableJoins ?? [];
  const existing = joins.find((j) => joinDistance(j, pointer.x, pointer.y) <= 6 / scale);
  const j = existing ?? joinAt(project.tables.filter((t) => t.levelId === levelId).map(footprint), pointer.x, pointer.y);
  if (!j) return null;
  return <Line points={[j.x1, j.y1, j.x2, j.y2]} stroke={existing ? WARN : ACCENT} strokeWidth={3} strokeScaleEnabled={false} opacity={0.8} listening={false} />;
}

/** Static drawing of another level for the combined overview. */
function LevelContent({ project, levelId, visibleLayers }: { project: Project; levelId: string; visibleLayers: Set<string> }) {
  return (
    <>
      <TableSurface rects={project.tables.filter((t) => t.levelId === levelId).map(footprint)} joins={project.levels.find((l) => l.id === levelId)?.tableJoins} stroke="#7a5a2f" width={0.5} dash={[2, 2]} scaled />
      {allItems(project)
        .filter((i) => i.levelId === levelId && visibleLayers.has(i.layerId))
        .map((i) => {
          const r: R = footprint(i);
          const fill = isModule(i) ? (i.color ?? MILS_COLORS[i.kind]) : i.color;
          const pts = outlineOnTable(i);
          if (pts) return <Line key={i.id} points={pts.flatMap((q) => [q.x, q.y])} closed fill={fill} />;
          return <Rect key={i.id} x={r.x} y={r.y} width={r.width} height={r.depth} fill={fill} />;
        })}
    </>
  );
}

/** Stud grid over the visible area, with stronger lines every 32 studs (one 32×32 MILS). */
const Grid = memo(function Grid({ view, viewport }: { view: View; viewport: { width: number; height: number } }) {
  const step = gridStep(view.scale);
  const a = toWorld(view, 0, 0);
  const b = toWorld(view, viewport.width, viewport.height);
  return (
    <Shape
      listening={false}
      sceneFunc={(ctx) => {
        const x0 = Math.floor(a.x / step) * step;
        const y0 = Math.floor(a.y / step) * step;
        const line = (major: boolean) => {
          ctx.lineWidth = (major ? 1 : 0.5) / view.scale;
          ctx.strokeStyle = major ? 'rgba(0,0,0,0.22)' : 'rgba(0,0,0,0.08)';
        };
        for (const major of [false, true]) {
          ctx.beginPath();
          line(major);
          for (let x = x0; x <= b.x; x += step) {
            if ((x % 32 === 0) !== major) continue;
            ctx.moveTo(x, a.y);
            ctx.lineTo(x, b.y);
          }
          for (let y = y0; y <= b.y; y += step) {
            if ((y % 32 === 0) !== major) continue;
            ctx.moveTo(a.x, y);
            ctx.lineTo(b.x, y);
          }
          ctx.stroke();
        }
      }}
    />
  );
});

/** A measured line with its length, drawn at constant screen size. */
function DimensionLine({ d, scale, unit, live }: { d: { x1: number; y1: number; x2: number; y2: number; label?: string }; scale: number; unit: DisplayUnit; live?: boolean }) {
  const len = dimensionLength(d);
  const text = `${d.label ? `${d.label}: ` : ''}${formatLength(len, unit)}${unit === 'studs' ? '' : ` (${+len.toFixed(1)} studs)`}`;
  const color = live ? '#d1242f' : '#6639ba';
  const mx = (d.x1 + d.x2) / 2;
  const my = (d.y1 + d.y2) / 2;
  const fontPx = 13;
  return (
    <>
      <Line points={[d.x1, d.y1, d.x2, d.y2]} stroke={color} strokeWidth={2} strokeScaleEnabled={false} dash={live ? undefined : [6 / scale, 4 / scale]} />
      {[
        [d.x1, d.y1],
        [d.x2, d.y2],
      ].map(([x, y], i) => (
        <Rect key={i} x={x! - 3 / scale} y={y! - 3 / scale} width={6 / scale} height={6 / scale} fill={color} />
      ))}
      {len > 0 && (
        <Group x={mx} y={my} scaleX={1 / scale} scaleY={1 / scale}>
          <Rect x={-text.length * 3.6 - 6} y={-fontPx - 6} width={text.length * 7.2 + 12} height={fontPx + 8} fill="rgba(255,255,255,0.92)" cornerRadius={4} />
          <Text x={-text.length * 3.6 - 6} y={-fontPx - 6} width={text.length * 7.2 + 12} height={fontPx + 8} text={text} fontSize={fontPx} fill={color} align="center" verticalAlign="middle" fontFamily="system-ui, sans-serif" />
        </Group>
      )}
    </>
  );
}

const RULER = 20; // px
const STUDS_PER: Record<DisplayUnit, number> = { studs: 1, in: STUDS_PER_INCH, cm: 1.25 };

/** Top and left rulers in the chosen unit, measured from the level's origin (table corner). */
const Rulers = memo(function Rulers({ view, viewport, unit }: { view: View; viewport: { width: number; height: number }; unit: DisplayUnit }) {
  const unitPx = STUDS_PER[unit] * view.scale;
  const steps = unit === 'in' ? [1, 2, 6, 12, 24, 48, 120] : unit === 'cm' ? [1, 2, 5, 10, 20, 50, 100, 200] : [1, 2, 4, 8, 16, 32, 64, 128, 256];
  const step = steps.find((s) => s * unitPx >= 50) ?? steps[steps.length - 1]!;
  const minor = steps.slice().reverse().find((s) => s < step && s * unitPx >= 8);
  const ticks = (length: number, offset: number) => {
    const out: { pos: number; major: boolean; label: string }[] = [];
    const tickStep = minor ?? step;
    const first = Math.ceil(-offset / unitPx / tickStep) * tickStep;
    for (let v = first; v * unitPx + offset <= length; v += tickStep) {
      const major = Math.abs(v / step - Math.round(v / step)) < 1e-9;
      out.push({ pos: v * unitPx + offset, major, label: major ? String(+v.toFixed(2)) : '' });
    }
    return out;
  };
  const top = ticks(viewport.width, view.x);
  const left = ticks(viewport.height, view.y);
  return (
    <Group listening={false}>
      <Rect x={0} y={0} width={viewport.width} height={RULER} fill="rgba(246,246,244,0.92)" />
      <Rect x={0} y={0} width={RULER} height={viewport.height} fill="rgba(246,246,244,0.92)" />
      {top.map((t, i) => (
        <Group key={`t${i}`}>
          <Line points={[t.pos, RULER, t.pos, t.major ? 6 : 13]} stroke="#555" strokeWidth={1} />
          {t.label && <Text x={t.pos + 3} y={2} text={t.label} fontSize={10} fill="#444" />}
        </Group>
      ))}
      {left.map((t, i) => (
        <Group key={`l${i}`}>
          <Line points={[RULER, t.pos, t.major ? 6 : 13, t.pos]} stroke="#555" strokeWidth={1} />
          {t.label && <Text x={2} y={t.pos + 3} text={t.label} fontSize={10} fill="#444" rotation={0} />}
        </Group>
      ))}
      <Rect x={0} y={0} width={RULER} height={RULER} fill="#e8e8e4" />
      <Text x={2} y={5} width={RULER - 2} text={unit === 'studs' ? 'st' : unit} fontSize={9} fill="#666" align="center" />
    </Group>
  );
});

/**
 * Studs on plates and pieces, only for what's on screen. Drawn in stacking order on a layer of
 * their own: each thing first hides the studs of whatever is under it (a tile on a plate covers
 * the plate's studs), then adds its own. Jumpers get one stud in the middle; tiles a faint edge.
 */
const Studs = memo(function Studs({ items, view, viewport }: { items: Item[]; view: View; viewport: { width: number; height: number } }) {
  const a = toWorld(view, 0, 0);
  const b = toWorld(view, viewport.width, viewport.height);
  const visible = items.filter((i) => {
    const r = footprint(i);
    return r.x < b.x && r.x + r.width > a.x && r.y < b.y && r.y + r.depth > a.y;
  });
  // One pattern fill per plate (not one circle per stud) keeps big layouts fast.
  const px = Math.min(64, Math.max(8, Math.round(view.scale)));
  return (
    <Shape
      listening={false}
      perfectDrawEnabled={false}
      sceneFunc={(ctx) => {
        const c = ctx._context;
        const o = studLayer(c.canvas.width, c.canvas.height);
        o.setTransform(1, 0, 0, 1, 0, 0);
        o.clearRect(0, 0, o.canvas.width, o.canvas.height);
        o.setTransform(c.getTransform());
        const tile = studTile(px);
        const pattern = o.createPattern(tile, 'repeat');
        if (!pattern) return;
        for (const i of visible) {
          const r = footprint(i);
          // Whatever sits on top hides the studs underneath it.
          o.globalCompositeOperation = 'destination-out';
          o.fillStyle = '#000';
          shapePath(o, i, r);
          o.fill();
          o.globalCompositeOperation = 'source-over';
          const layout = studLayout(i, isModule(i) ? undefined : partByKey(i.catalogKey)?.studs);
          const base = baseRect(i);
          if (layout === 'grid') {
            // Studs line up with the piece: turned with it when it's tilted.
            const m = i.tilt ? new DOMMatrix().translate(base.x + base.width / 2, base.y + base.depth / 2).rotate(i.tilt).translate(-base.width / 2, -base.depth / 2) : new DOMMatrix().translate(base.x, base.y);
            pattern.setTransform(m.scale(1 / px));
            o.fillStyle = pattern;
            shapePath(o, i, r);
            o.fill();
          } else if (layout === 'centre') {
            o.drawImage(tile, base.x + base.width / 2 - 0.5, base.y + base.depth / 2 - 0.5, 1, 1);
          }
          if (isTile(i)) {
            // A faint lighter edge just inside the tile.
            o.save();
            shapePath(o, i, r);
            o.clip();
            o.lineWidth = 3 / view.scale;
            o.strokeStyle = 'rgba(255,255,255,0.5)';
            shapePath(o, i, r);
            o.stroke();
            o.restore();
          }
        }
        c.save();
        c.setTransform(1, 0, 0, 1, 0, 0);
        c.drawImage(o.canvas, 0, 0);
        c.restore();
      }}
    />
  );
});

/** Top-down symbols (a lamp post, a tree) over the things set to show one, at any zoom. */
const Symbols = memo(function Symbols({ items }: { items: Item[] }) {
  const marked = items.filter((i) => !isModule(i) && i.symbol);
  if (!marked.length) return null;
  return (
    <Shape
      listening={false}
      perfectDrawEnabled={false}
      sceneFunc={(ctx) => {
        const c = ctx._context;
        for (const i of marked) if (!isModule(i)) drawSymbol(c, i.symbol!, footprint(i), i.color);
      }}
    />
  );
});

/** Draw a symbol filling a footprint (studs). */
function drawSymbol(c: CanvasRenderingContext2D, symbol: string, r: R, color: string) {
  const cx = r.x + r.width / 2;
  const cy = r.y + r.depth / 2;
  const size = Math.min(r.width, r.depth);
  c.save();
  if (symbol === 'lamp') {
    // A soft pool of light, the post's top, and the lamp.
    const glow = c.createRadialGradient(cx, cy, 0, cx, cy, size * 1.6);
    glow.addColorStop(0, 'rgba(255, 214, 90, 0.5)');
    glow.addColorStop(1, 'rgba(255, 214, 90, 0)');
    c.fillStyle = glow;
    c.beginPath();
    c.arc(cx, cy, size * 1.6, 0, Math.PI * 2);
    c.fill();
    c.lineWidth = size * 0.06;
    c.strokeStyle = 'rgba(0, 0, 0, 0.55)';
    c.fillStyle = '#2f3438';
    c.beginPath();
    c.arc(cx, cy, size * 0.42, 0, Math.PI * 2);
    c.fill();
    c.stroke();
    c.fillStyle = '#fff1b8';
    c.beginPath();
    c.arc(cx, cy, size * 0.24, 0, Math.PI * 2);
    c.fill();
    c.stroke();
  } else if (symbol === 'tree') {
    // A leafy crown: overlapping lobes around the middle, darker edges, a lighter top.
    const R = size / 2;
    const lobes = 8;
    c.fillStyle = color;
    c.strokeStyle = 'rgba(0, 0, 0, 0.35)';
    c.lineWidth = Math.max(0.06, R * 0.05);
    for (let k = 0; k < lobes; k++) {
      const a = (k / lobes) * Math.PI * 2;
      c.beginPath();
      c.arc(cx + Math.cos(a) * R * 0.58, cy + Math.sin(a) * R * 0.58, R * 0.42, 0, Math.PI * 2);
      c.fill();
      c.stroke();
    }
    c.beginPath();
    c.arc(cx, cy, R * 0.6, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = 'rgba(255, 255, 255, 0.16)';
    c.beginPath();
    c.arc(cx - R * 0.18, cy - R * 0.18, R * 0.38, 0, Math.PI * 2);
    c.fill();
  }
  c.restore();
}

let studCanvas: HTMLCanvasElement | null = null;
/** The (reused) offscreen canvas studs are drawn on, the size of the layout canvas. */
function studLayer(w: number, h: number): CanvasRenderingContext2D {
  if (!studCanvas) studCanvas = document.createElement('canvas');
  if (studCanvas.width !== w || studCanvas.height !== h) {
    studCanvas.width = w;
    studCanvas.height = h;
  }
  return studCanvas.getContext('2d')!;
}

/** What is held, following the mouse: where the next click would put it. */
function HoldGhost({ store, preview }: { store: EditorStore; preview: NonNullable<EditorState['holding']>['preview'] & object }) {
  const pointer = useStore(store, (s) => s.pointer);
  const mode = useStore(store, (s) => s.project.settings.snap);
  if (!pointer) return null;
  const x = snap(pointer.x - preview.width / 2, mode);
  const y = snap(pointer.y - preview.depth / 2, mode);
  const common = { fill: preview.color, opacity: 0.55, stroke: ACCENT, strokeWidth: 1.5, strokeScaleEnabled: false, dash: [5, 3], listening: false };
  return preview.round ? (
    <Ellipse {...common} x={x + preview.width / 2} y={y + preview.depth / 2} radiusX={preview.width / 2} radiusY={preview.depth / 2} />
  ) : (
    <Rect {...common} x={x} y={y} width={preview.width} height={preview.depth} />
  );
}

/** Fill an item's box, or its outline when it is a shaped feature. */
/** The outline of a thing as a canvas path: its drawn shape, a circle when round, else its box. */
function shapePath(c: CanvasRenderingContext2D, i: Item, r: R) {
  c.beginPath();
  const pts = outlineOnTable(i);
  if (pts) {
    pts.forEach((q, k) => (k ? c.lineTo(q.x, q.y) : c.moveTo(q.x, q.y)));
    c.closePath();
  } else if (!isModule(i) && i.round) c.ellipse(r.x + r.width / 2, r.y + r.depth / 2, r.width / 2, r.depth / 2, 0, 0, Math.PI * 2);
  else c.rect(r.x, r.y, r.width, r.depth);
}

function fillShape(c: CanvasRenderingContext2D, i: Item, r: R) {
  shapePath(c, i, r);
  c.fill();
}

const studTiles = new Map<number, HTMLCanvasElement>();

/** One stud, drawn at `px` pixels per stud: a LEGO stud is 4.8 mm across on an 8 mm pitch. */
function studTile(px: number): HTMLCanvasElement {
  let tile = studTiles.get(px);
  if (!tile) {
    tile = document.createElement('canvas');
    tile.width = tile.height = px;
    const g = tile.getContext('2d')!;
    g.beginPath();
    g.arc(px / 2, px / 2, px * 0.3, 0, Math.PI * 2);
    g.fillStyle = 'rgba(255,255,255,0.3)';
    g.fill();
    g.lineWidth = Math.max(1, px / 24);
    g.strokeStyle = 'rgba(0,0,0,0.3)';
    g.stroke();
    studTiles.set(px, tile);
  }
  return tile;
}

function moduleFill(m: Extract<Item, { kind: unknown }>, plateColors: boolean): string {
  if (plateColors && m.plateColor) return m.plateColor;
  if (plateColors && !isBase(m)) return DEFAULT_PLATE_COLOR;
  return m.color ?? MILS_COLORS[m.kind];
}

/** IDs that sit at or above the height filter (none when the filter is off). */
function hiddenByHeight(project: Project, levelId: string, limit: number | null): ReadonlySet<string> {
  if (limit === null) return EMPTY;
  const hidden = new Set<string>();
  for (const [id, info] of computeStack(project, levelId)) if (info.base >= limit && info.height > 0) hidden.add(id);
  return hidden;
}

/** Cells for the current stroke, following the Draw tool's shape and brush. */
function strokeCells(store: EditorStore, points: { x: number; y: number }[]): Cell[] {
  const { project, draw } = store.getState();
  const cell = brushCell(project, draw);
  const b = { cellW: cell.width, cellD: cell.depth, width: draw.width };
  const first = points[0]!;
  const last = points[points.length - 1]!;
  if (draw.shape === 'box') return cellsForBox(first, last, b);
  if (draw.shape === 'line') return cellsForLine(first, last, b);
  return cellsForPath(points, b);
}

/** Where stamps go for the current stroke: along it, or in a grid for a box. */
function strokeSpots(store: EditorStore, points: { x: number; y: number }[]): StampSpot[] {
  const { project, draw } = store.getState();
  const sp = stampSpacing(project, draw);
  const first = points[0]!;
  const last = points[points.length - 1]!;
  if (draw.shape === 'box') return spotsInBox(first, last, sp);
  if (draw.shape === 'line') return spotsAlongPath([first, last], sp);
  if (draw.shape === 'curve') return spotsAlongPath(points.length > 1 ? splinePoints(points) : points, sp);
  return spotsAlongPath(points, sp);
}

function strokeStamps(store: EditorStore, points: { x: number; y: number }[]): StampPlan[] {
  const s = store.getState();
  return planStamps(s.project, s.levelId, itemLayerId(store), stampSource(s.project, s.draw), strokeSpots(store, points), s.draw.turn, s.draw.whenTaken);
}

/** Selector for the path being edited; stable while nothing about it changes. */
let lastEditing: { key: string; value: ReturnType<typeof editablePath> } = { key: '', value: null };
function editablePathKey(s: EditorState) {
  const ec = editablePath(s);
  const key = ec ? `${ec.id}:${ec.points.map((q) => `${q.x},${q.y}`).join(';')}` : '';
  if (key !== lastEditing.key) lastEditing = { key, value: ec };
  return lastEditing.value;
}

let lastShape: { key: string; value: ReturnType<typeof editableShape> } = { key: '', value: null };
function editableShapeKey(s: EditorState) {
  const es = editableShape(s);
  const key = es ? `${es.id}:${es.points.map((q) => `${q.x},${q.y}`).join(';')}` : '';
  if (key !== lastShape.key) lastShape = { key, value: es };
  return lastShape.value;
}

/** Editing a shape: its outline, a round handle on each corner, a small + on each side. */
function ShapeHandles({ points, scale }: { points: { x: number; y: number }[]; scale: number }) {
  return (
    <>
      <Line points={flat(points)} closed stroke={ACCENT} strokeWidth={1.5} strokeScaleEnabled={false} dash={[6 / scale, 4 / scale]} listening={false} />
      {sideMiddles(points).map((q, i) => (
        <Group key={`m${i}`} x={q.x} y={q.y} listening={false}>
          <Rect x={-5 / scale} y={-5 / scale} width={10 / scale} height={10 / scale} fill="#fff" stroke={ACCENT} strokeWidth={1} strokeScaleEnabled={false} cornerRadius={2 / scale} />
          <Line points={[-3 / scale, 0, 3 / scale, 0]} stroke={ACCENT} strokeWidth={1.5} strokeScaleEnabled={false} />
          <Line points={[0, -3 / scale, 0, 3 / scale]} stroke={ACCENT} strokeWidth={1.5} strokeScaleEnabled={false} />
        </Group>
      ))}
      {points.map((q, i) => (
        <Circle key={i} x={q.x} y={q.y} radius={7 / scale} fill="#fff" stroke={ACCENT} strokeWidth={2} strokeScaleEnabled={false} listening={false} />
      ))}
    </>
  );
}

function curveCells(points: { x: number; y: number }[], width: number, t: { width: number; depth: number }): Cell[] {
  return points.length < 2 ? [] : cellsForPath(splinePoints(points), { cellW: t.width, cellD: t.depth, width });
}

const flat = (pts: { x: number; y: number }[]) => pts.flatMap((q) => [q.x, q.y]);

/** Draw › Curve in progress: the pieces it will lay, the curve line, and the points so far. */
function CurveDraftPreview({ store, points, ctrl, scale }: { store: EditorStore; points: { x: number; y: number }[]; ctrl: { x: number; y: number }[]; scale: number }) {
  const { project, draw } = store.getState();
  if (draw.shape === 'outline') {
    // Corners land on the grid; the shape closes back to the first corner.
    const snapped = points.map((q) => ({ x: snap(q.x, project.settings.snap), y: snap(q.y, project.settings.snap) }));
    return (
      <>
        {snapped.length > 1 && <Line points={flat(snapped)} closed={snapped.length > 2} fill={snapped.length > 2 ? (draw.feature.kind === 'item' ? (draw.feature.itemColor ?? '#a0a5a9') : draw.feature.color) : undefined} opacity={0.6} stroke={ACCENT} strokeWidth={1.5} strokeScaleEnabled={false} listening={false} />}
        {snapped.slice(0, ctrl.length).map((q, i) => (
          <Circle key={i} x={q.x} y={q.y} radius={(i === 0 ? 6 : 4) / scale} fill={i === 0 ? '#fff' : ACCENT} stroke={ACCENT} strokeWidth={2} strokeScaleEnabled={false} listening={false} />
        ))}
      </>
    );
  }
  if (draw.shape === 'stairs') {
    const units = points.length > 1 ? stairUnits(points, stairSpec(store, points)) : [];
    return (
      <>
        <StairsPreview units={units} color={draw.color} scale={scale} />
        {ctrl.map((q, i) => (
          <Circle key={i} x={q.x} y={q.y} radius={4 / scale} fill={ACCENT} listening={false} />
        ))}
      </>
    );
  }
  const t = { ...paintTemplate(project, draw), ...brushCell(project, draw) };
  const stamping = isStamping(draw);
  const cells = stamping ? [] : curveCells(points, draw.width, t);
  return (
    <>
      {cells.length > 0 && <StrokePreview cells={cells} store={store} />}
      {stamping && points.length > 1 && <StampsPreview plan={strokeStamps(store, points)} store={store} />}
      {points.length > 1 && <Line points={flat(splinePoints(points))} stroke={ACCENT} strokeWidth={1.5} strokeScaleEnabled={false} listening={false} />}
      {ctrl.map((q, i) => (
        <Circle key={i} x={q.x} y={q.y} radius={4 / scale} fill={ACCENT} listening={false} />
      ))}
    </>
  );
}

/** Edit curve: the curve line and a round handle on each of its points. */
function CurveHandles({ store, points, scale, dragging }: { store: EditorStore; points: { x: number; y: number }[]; scale: number; dragging: boolean }) {
  const s = store.getState();
  const curve = s.project.curves.find((c) => c.id === s.editingPath);
  const stairs = s.project.stairs.find((c) => c.id === s.editingPath);
  const cells = dragging && curve && !curve.spacing ? curveCells(points, curve.width, curve.template) : [];
  return (
    <>
      {cells.length > 0 && <CellsPreview cells={cells} color={curve!.template.color} round={!!curve!.template.round} w={curve!.template.width} d={curve!.template.depth} />}
      {dragging && stairs && <StairsPreview units={stairUnits(points, stairs)} color={stairs.color} scale={scale} />}
      <Line points={flat(stairs ? points : splinePoints(points))} stroke={ACCENT} strokeWidth={1.5} strokeScaleEnabled={false} dash={[6 / scale, 4 / scale]} listening={false} />
      {points.map((q, i) => (
        <Circle key={i} x={q.x} y={q.y} radius={7 / scale} fill="#fff" stroke={ACCENT} strokeWidth={2} strokeScaleEnabled={false} listening={false} />
      ))}
    </>
  );
}

function CellsPreview({ cells, color, round, w, d }: { cells: Cell[]; color: string; round: boolean; w: number; d: number }) {
  return (
    <Shape
      listening={false}
      sceneFunc={(ctx) => {
        const c = ctx._context;
        c.globalAlpha = 0.75;
        c.fillStyle = color;
        c.beginPath();
        for (const cell of cells) {
          if (round) {
            c.moveTo(cell.x + w, cell.y + d / 2);
            c.ellipse(cell.x + w / 2, cell.y + d / 2, w / 2, d / 2, 0, 0, Math.PI * 2);
          } else c.rect(cell.x, cell.y, w, d);
        }
        c.fill();
        c.globalAlpha = 1;
      }}
    />
  );
}

/** Stamps about to be placed; red where something is already there (they're skipped). */
function StampsPreview({ plan, store }: { plan: StampPlan[]; store: EditorStore }) {
  const { project, draw } = store.getState();
  const src = stampSource(project, draw);
  const color = src.kind === 'piece' ? src.template.color : ACCENT;
  const round = src.kind === 'piece' && !!src.template.round;
  return (
    <Shape
      listening={false}
      sceneFunc={(ctx) => {
        const c = ctx._context;
        for (const ok of [true, false]) {
          c.globalAlpha = ok ? 0.75 : 0.45;
          c.fillStyle = ok ? color : WARN;
          c.beginPath();
          for (const { rect: r } of plan.filter((x) => x.ok === ok)) {
            if (round && ok) {
              c.moveTo(r.x + r.width, r.y + r.depth / 2);
              c.ellipse(r.x + r.width / 2, r.y + r.depth / 2, r.width / 2, r.depth / 2, 0, 0, Math.PI * 2);
            } else c.rect(r.x, r.y, r.width, r.depth);
          }
          c.fill();
        }
        c.globalAlpha = 1;
      }}
    />
  );
}

/** Stairs about to be laid: each step, with how high its top is (plates). */
function StairsPreview({ units, color, scale }: { units: StairUnit[]; color: string; scale: number }) {
  return (
    <>
      <Shape
        listening={false}
        sceneFunc={(ctx) => {
          const c = ctx._context;
          c.globalAlpha = 0.8;
          c.fillStyle = color;
          c.strokeStyle = 'rgba(0,0,0,0.6)';
          c.lineWidth = 1 / scale;
          for (const u of units) {
            c.fillRect(u.rect.x, u.rect.y, u.rect.width, u.rect.depth);
            c.strokeRect(u.rect.x, u.rect.y, u.rect.width, u.rect.depth);
          }
          c.globalAlpha = 1;
        }}
      />
      {scale * 2 > 9 &&
        units.map((u, i) => {
          const size = Math.min(u.rect.width, u.rect.depth) * 0.5;
          return <Text key={i} x={u.rect.x} y={u.rect.y + u.rect.depth / 2 - size / 2} width={u.rect.width} align="center" text={String(u.top)} fontSize={size} fill="#111" listening={false} />;
        })}
    </>
  );
}

/** What the stroke will paint (or, red, what it will erase). */
function StrokePreview({ cells, store }: { cells: Cell[]; store: EditorStore }) {
  const { project, draw } = store.getState();
  const t = { ...paintTemplate(project, draw), ...brushCell(project, draw) };
  return (
    <Shape
      listening={false}
      sceneFunc={(ctx) => {
        const c = ctx._context;
        c.globalAlpha = draw.erase ? 0.35 : 0.75;
        c.fillStyle = draw.erase ? '#d1242f' : t.color;
        c.beginPath();
        for (const cell of cells) {
          if (t.round && !draw.erase) {
            c.moveTo(cell.x + t.width, cell.y + t.depth / 2);
            c.ellipse(cell.x + t.width / 2, cell.y + t.depth / 2, t.width / 2, t.depth / 2, 0, 0, Math.PI * 2);
          } else c.rect(cell.x, cell.y, t.width, t.depth);
        }
        c.fill();
        c.globalAlpha = 1;
      }}
    />
  );
}

/** Heights: tint everything by how high its top is (a relief map, read from above). */
const HeightShading = memo(function HeightShading({ items, stack, max }: { items: Item[]; stack: Map<string, StackInfo>; max: number }) {
  return (
    <Shape
      listening={false}
      perfectDrawEnabled={false}
      sceneFunc={(ctx) => {
        const c = ctx._context;
        c.globalAlpha = 0.6;
        for (const i of items) {
          const info = stack.get(i.id);
          if (!info || info.top <= 0) continue;
          c.fillStyle = heightColor(info.top, max);
          const r = footprint(i);
          if (!isModule(i) && i.round) {
            c.beginPath();
            c.ellipse(r.x + r.width / 2, r.y + r.depth / 2, r.width / 2, r.depth / 2, 0, 0, Math.PI * 2);
            c.fill();
          } else fillShape(c, i, r);
        }
        c.globalAlpha = 1;
      }}
    />
  );
});

