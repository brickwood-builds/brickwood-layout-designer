import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useStore } from 'zustand';
import { addLevel, canDeleteLevel, deleteLevel, setLevelTableShape, toggleTableJoin, updateLevel } from '../domain/edits';
import { L_CORNERS, SHAPE_LABEL, TABLE_SHAPES, U_OPENINGS, shapeProblem, surfaceEdges, tableCount, tablePieces, type TableShape, type TableShapeKind } from '../domain/tableShape';
import { duplicateProject } from '../domain/project';
import { isBase, type Project } from '../domain/schema';
import { studsToInches, inchesToStuds, formatLength } from '../domain/units';
import { footprint } from '../domain/geometry';
import { checkLayout } from '../domain/validation';
import { acknowledge, canAcknowledge, splitWarnings, unacknowledge, warningKey } from '../domain/objects';
import type { ProjectRepository } from '../storage/repository';
import { Modal } from '../ui/Modal';
import {
  copySelection,
  turnSelection,
  deleteSelection,
  duplicateSelection,
  finishCurve,
  fitToLevel,
  groupSelection,
  ungroupSelection,
  nudgeSelection,
  paste,
  rotateSelection,
  selectAll,
  zoomBy,
} from './actions';
import { startAutosave, type Autosave } from './autosave';
import { useFileSync } from './fileSync';
import type { FileLinks } from '../storage/fileLink';
import { Canvas } from './Canvas';
import { Properties } from './Panels';
import { Palette } from './Palette';
import { LayersMenu } from './LayersMenu';
import { HeightFilter, HeightShadingToggle, OptionsMenu } from './OptionsMenu';
import { PartsListButton } from './PartsList';
import { cloud } from '../cloud/service';
import { CloudChip } from '../ui/CloudBar';
import { BuildsButton, BuildsDialog } from './Builds';
import { VersionsButton } from './Versions';
import { PackingButton, PackingDialog } from './Packing';
import { ShowsButton, ShowsDialog } from './Shows';
import { SetupButton, SetupDialog } from './Setup';
import { computeStack } from '../domain/heights';
import { HelpButton } from '../help/HelpDialog';
import { createEditorStore, type EditorStore } from './store';
import { ERASE_SHAPES } from './drawTool';
import { toScreen } from './view';

type OnSaved = (p: Project) => void;

export function Editor({ repo, links, id, box, onBack }: { repo: ProjectRepository; links: FileLinks; id: string; box?: string; onBack: () => void }) {
  const [loaded, setLoaded] = useState<{ store: EditorStore; autosave: Autosave; registerOnSaved: (fn: OnSaved) => void } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    let autosave: Autosave | undefined;
    repo.getProject(id).then(
      (p) => {
        if (cancelled) return;
        const store = createEditorStore(p);
        // Lets the linked-file sync hear about each successful save.
        let onSaved: OnSaved | undefined;
        autosave = startAutosave(store, repo, 600, (saved) => {
          onSaved?.(saved);
          cloud()?.syncSoon(); // OneDrive: send it shortly after
        });
        setLoaded({ store, autosave, registerOnSaved: (fn) => (onSaved = fn) });
      },
      (e: Error) => setError(e.message),
    );
    return () => {
      cancelled = true;
      if (autosave) {
        autosave.flush().finally(() => autosave!.stop());
      }
    };
  }, [repo, id]);

  // A box label's QR code: show that box (lookup only — nothing is ticked off).
  useEffect(() => {
    if (!loaded || !box) return;
    const s = loaded.store.getState();
    const c = s.project.containers.find((x) => x.code.toLowerCase() === box.toLowerCase());
    s.set({ packingDialog: c ? c.id : 'list' });
  }, [loaded, box]);

  if (error)
    return (
      <div className="page">
        <p className="banner error" role="alert">{error}</p>
        <button type="button" onClick={onBack}>← Projects</button>
      </div>
    );
  if (!loaded) return null;
  return <EditorScreen store={loaded.store} autosave={loaded.autosave} repo={repo} links={links} registerOnSaved={loaded.registerOnSaved} onBack={onBack} />;
}

function EditorScreen({
  store,
  autosave,
  repo,
  links,
  registerOnSaved,
  onBack,
}: {
  store: EditorStore;
  autosave: Autosave;
  repo: ProjectRepository;
  links: FileLinks;
  registerOnSaved: (fn: OnSaved) => void;
  onBack: () => void;
}) {
  useKeyboard(store);
  useFlushWhenHidden(autosave);
  const file = useFileSync(store, repo, links, autosave, registerOnSaved);
  const saveState = useStore(store, (s) => s.saveState);
  const saveError = useStore(store, (s) => s.saveError);
  const project = useStore(store, (s) => s.project);

  const back = async () => {
    await autosave.flush();
    onBack();
  };

  // OneDrive: save before each sync; notice when the other device's newer copy was taken.
  const [updatedElsewhere, setUpdatedElsewhere] = useState(false);
  useEffect(() => {
    const c = cloud();
    if (!c) return;
    const offBefore = c.addBeforeSync(() => autosave.flush());
    const offTaken = c.onTaken((ids) => ids.includes(store.getState().project.id) && setUpdatedElsewhere(true));
    return () => {
      offBefore();
      offTaken();
    };
  }, [autosave, store]);

  return (
    <div className="editor">
      <Toolbar
        store={store}
        onBack={back}
        onPrint={async () => {
          await autosave.flush();
          window.location.hash = `#/project/${project.id}/print`;
        }}
      />
      {updatedElsewhere && (
        <div className="banner" role="alert">
          <span>This layout was updated from your other device (OneDrive). Your copy from before is kept as a checkpoint.</span>
          <button type="button" className="primary" onClick={() => window.location.reload()}>
            Load the update
          </button>
        </div>
      )}
      {saveState === 'conflict' && (
        <div className="banner error" role="alert">
          <span>This project was changed in another tab or window, so your latest changes here were not saved.</span>
          <span className="banner-actions">
            <button
              type="button"
              onClick={async () => {
                const copy = duplicateProject(project, `${project.name} (my changes)`);
                await repo.createProject(copy);
                window.location.hash = `#/project/${copy.id}`;
              }}
            >
              Save mine as a copy
            </button>
            <button type="button" onClick={() => window.location.reload()}>Reload latest</button>
          </span>
        </div>
      )}
      {file.state.kind === 'changed' && (
        <div className="banner error" role="alert">
          <span>
            <strong>{file.state.link.fileName}</strong> was changed somewhere else (probably on another computer), so this version wasn’t saved to it.
            Whichever you don’t pick is kept as a checkpoint.
          </span>
          <span className="banner-actions">
            <button type="button" onClick={() => file.useFileVersion()}>Use the file’s version</button>
            <button type="button" onClick={() => file.keepThisVersion()}>Keep this version</button>
          </span>
        </div>
      )}
      {file.state.kind === 'error' && (
        <div className="banner error" role="alert">
          <span>
            Couldn’t save to <strong>{file.state.link.fileName}</strong>: {file.state.message}
          </span>
          <span className="banner-actions">
            <button type="button" onClick={() => file.writeNow()}>Try again</button>
            <button type="button" onClick={() => file.stop()}>Stop saving to the file</button>
          </span>
        </div>
      )}
      {saveState === 'error' && (
        <div className="banner error" role="alert">
          <span>Could not save: {saveError}. Your next change will try again; export a copy if this keeps happening.</span>
        </div>
      )}
      <div className="workspace">
        <Palette store={store} />
        <Canvas store={store} />
        <Properties store={store} />
      </div>
      <StatusBar store={store} file={<FileStatus file={file} />} parts={<PartsListButton store={store} repo={repo} />} builds={<BuildsButton store={store} />} versions={<VersionsButton store={store} repo={repo} autosave={autosave} />} packing={<PackingButton store={store} />} shows={<ShowsButton store={store} />} setup={<SetupButton store={store} />} />
      <SetupDialog store={store} />
      <PackingDialog store={store} />
      <ShowsDialog store={store} repo={repo} />
      <BuildsDialog store={store} repo={repo} />
    </div>
  );
}

function Toolbar({ store, onBack, onPrint }: { store: EditorStore; onBack: () => void; onPrint: () => void }) {
  const project = useStore(store, (s) => s.project);
  const canUndo = useStore(store, (s) => s.past.length > 0);
  const canRedo = useStore(store, (s) => s.future.length > 0);
  const mode = useStore(store, (s) => s.mode);
  const saveState = useStore(store, (s) => s.saveState);
  const holding = useStore(store, (s) => s.holding);
  const erasing = useStore(store, (s) => s.draw.erase);
  const hasSelection = useStore(store, (s) => s.selection.length > 0);
  const hasCopy = useStore(store, (s) => s.clipboard.length > 0);
  const pasting = holding?.key === 'paste';
  const s = store.getState();
  return (
    <header className="topbar toolbar">
      <button type="button" className="back-btn" onClick={onBack} title="Back to your projects" aria-label="← Projects">←<span className="back-word"> Projects</span></button>
      {/* While placing, the chip sits exactly over the name and save time (which stay, unseen),
          so the toolbar's layout never changes and the table never moves under the pointer. */}
      <div className={`title-box${holding ? ' holding' : ''}`}>
      <h1 title={project.name}>{project.name}</h1>
      <span className="save-state" role="status" data-state={saveState} title={`Every change saves automatically within a second. Last saved ${new Date(project.updatedAt).toLocaleString()}`}>
        {saveState === 'saved'
          ? `Saved ${savedWhen(project.updatedAt)}`
          : { pending: 'Saving…', saving: 'Saving…', error: 'Not saved', conflict: 'Not saved' }[saveState]}
      </span>
      {holding && (
        // Up here rather than over the table, so it never covers where pieces go.
        <span className="hold-chip" role="status" title={`Placing ${holding.label}: click (or tap) on the table where each one goes. Done or Escape to stop.`}>
          <span className="hold-label">
            <span className="hold-word">Placing </span>
            <strong>{holding.label}</strong>
          </span>
          <button type="button" className="primary" onClick={() => s.set({ holding: null })}>
            Done
          </button>
        </span>
      )}
      </div>
      <div className="tool-group">
        <button type="button" onClick={s.undo} disabled={!canUndo} title="Undo (Ctrl+Z)" aria-label="Undo">↶</button>
        <button type="button" onClick={s.redo} disabled={!canRedo} title="Redo (Ctrl+Shift+Z)" aria-label="Redo">↷</button>
      </div>
      <div className="tool-group">
        <button type="button" onClick={() => copySelection(store)} disabled={!hasSelection} title="Copy what’s selected (Ctrl+C)">Copy</button>
        <button type="button" aria-pressed={pasting} onClick={() => (pasting ? s.set({ holding: null }) : paste(store))} disabled={!hasCopy} title="Paste: then click (or tap) on the table where each copy goes (Ctrl+V)">Paste</button>
      </div>
      <div className="tool-group" role="group" aria-label="Pointer mode">
        <button type="button" aria-pressed={mode === 'select'} onClick={() => s.set({ mode: 'select', measure: null })} title="Select and move (V)">Select</button>
        <button type="button" aria-pressed={mode === 'pan'} onClick={() => s.set({ mode: 'pan', measure: null })} title="Pan (H, or hold Space)">Pan</button>
        <button type="button" aria-pressed={mode === 'draw' && !erasing} onClick={() => startDraw(store, false)} title="Draw: paint pieces, e.g. a walkway of 1×1 round plates (B)">Draw</button>
        <button type="button" aria-pressed={mode === 'draw' && erasing} onClick={() => startDraw(store, true)} title="Erase: drag over pieces, items and markers to remove them (E)">Erase</button>
        <button type="button" aria-pressed={mode === 'measure'} onClick={() => s.set({ mode: 'measure' })} title="Measure: drag between two points (M)">Measure</button>
      </div>
      <div className="tool-group">
        <button type="button" onClick={() => zoomBy(store, 1 / 1.25)} className="zoom-step" title="Zoom out (−)" aria-label="Zoom out">−</button>
        <button type="button" onClick={() => fitToLevel(store)} title="Fit to table (F)">Fit</button>
        <button type="button" onClick={() => zoomBy(store, 1.25)} className="zoom-step" title="Zoom in (+)" aria-label="Zoom in">+</button>
      </div>
      <LevelControls store={store} />
      <LayersMenu store={store} />
      <button type="button" onClick={onPrint} title="Printable plan, PDF and picture downloads">Print…</button>
      <OptionsMenu store={store} />
      <HelpButton context={mode === 'measure' ? 'measure' : mode === 'draw' ? 'draw' : 'editor'} />
    </header>
  );
}

export function LevelControls({ store }: { store: EditorStore }) {
  const project = useStore(store, (s) => s.project);
  const levelId = useStore(store, (s) => s.levelId);
  const showOther = useStore(store, (s) => s.showOtherLevels);
  const [dialog, setDialog] = useState<'add' | 'edit' | null>(null);
  const levels = [...project.levels].sort((a, b) => a.order - b.order);
  const switchTo = (id: string) => {
    store.getState().set({ levelId: id });
    store.getState().select([]);
    fitToLevel(store);
  };
  return (
    <div className="tool-group">
      {levels.length > 1 && (
        <label className="tool-select">
          Level
          <select aria-label="Level" value={levelId} onChange={(e) => switchTo(e.target.value)}>
            {levels.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <button type="button" onClick={() => setDialog('edit')} title="Table size and display levels">Table…</button>
      {levels.length > 1 && (
        <label className="check" title="Show the other levels faintly, for alignment">
          <input type="checkbox" checked={showOther} onChange={(e) => store.getState().set({ showOtherLevels: e.target.checked })} />
          Others
        </label>
      )}
      {dialog && (
        <LevelDialog
          key={dialog}
          store={store}
          levelId={dialog === 'edit' ? levelId : null}
          onAddLevel={() => setDialog('add')}
          onClose={() => setDialog(null)}
          onCreated={(id) => {
            setDialog(null);
            switchTo(id);
          }}
        />
      )}
    </div>
  );
}

export function LevelDialog({
  store,
  levelId,
  onAddLevel,
  onClose,
  onCreated,
}: {
  store: EditorStore;
  levelId: string | null;
  onAddLevel: () => void;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const project = store.getState().project;
  const level = levelId ? project.levels.find((l) => l.id === levelId) : undefined;
  const pieces = level ? project.tables.filter((t) => t.levelId === level.id) : [];
  const table = pieces[0];
  const round1 = (n: number) => Math.round(n * 10) / 10;
  // The whole surface's size (all of its table pieces).
  const spanW = pieces.length ? Math.max(...pieces.map((t) => t.x + t.width)) - Math.min(...pieces.map((t) => t.x)) : 0;
  const spanD = pieces.length ? Math.max(...pieces.map((t) => t.y + t.depth)) - Math.min(...pieces.map((t) => t.y)) : 0;
  const [name, setName] = useState(level?.name ?? `Shelf ${project.levels.length}`);
  const [tableName, setTableName] = useState(table?.name ?? 'Table');
  const [elevation, setElevation] = useState(level?.elevationIn ?? 30);
  const [width, setWidth] = useState(level?.tableShape?.widthIn ?? (table ? round1(studsToInches(spanW)) : 96));
  const [depth, setDepth] = useState(level?.tableShape?.depthIn ?? (table ? round1(studsToInches(spanD)) : 18));
  const [kind, setKind] = useState<TableShapeKind>(level?.tableShape?.kind ?? 'rect');
  const [arm, setArm] = useState(level?.tableShape?.armIn ?? 30);
  const [side, setSide] = useState<NonNullable<TableShape['side']>>(level?.tableShape?.side ?? 'back-left');
  const shape: TableShape = kind === 'rect' ? { kind, widthIn: width, depthIn: depth } : { kind, widthIn: width, depthIn: depth, armIn: arm, ...(kind === 'ring' ? {} : { side }) };
  const problem = width > 0 && depth > 0 ? shapeProblem(shape) : 'Enter the size.';
  const pickKind = (k: TableShapeKind) => {
    setKind(k);
    // Each shape has its own choice of sides; start from a sensible one.
    if (k === 'L' && !(L_CORNERS as readonly string[]).includes(side)) setSide('back-left');
    if (k === 'U' && !(U_OPENINGS as readonly string[]).includes(side)) setSide('front');
    // An L, U or ring of 8 ft folding tables: about 30 in deep, unless the shape is smaller.
    if (k !== 'rect' && !(arm > 0)) setArm(30);
  };
  const [offX, setOffX] = useState(level ? round1(studsToInches(level.offsetX)) : 0);
  const [offY, setOffY] = useState(level ? round1(studsToInches(level.offsetY)) : 0);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const s = store.getState();
    if (!level) {
      let id = '';
      if (problem) return;
      s.commit((p) => {
        const r = addLevel(p, { name, elevationIn: elevation, tableWidthIn: width, tableDepthIn: depth, tableShape: shape });
        id = r.id;
        return updateLevel(r.project, id, { offsetX: inchesToStuds(offX), offsetY: inchesToStuds(offY) });
      });
      onCreated(id);
      return;
    }
    if (problem) return;
    s.commit((p) =>
      setLevelTableShape(
        updateLevel(p, level.id, { name: name.trim() || level.name, elevationIn: elevation, offsetX: inchesToStuds(offX), offsetY: inchesToStuds(offY) }),
        level.id,
        tableName,
        shape,
      ),
    );
    onClose();
  };

  const multi = project.levels.length > 1 || !level;
  return (
    <Modal title={level ? 'Table & level' : 'Add level'} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        {multi && (
          <label>
            Level name
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
          </label>
        )}
        {level && (
          <label>
            Table name
            <input value={tableName} onChange={(e) => setTableName(e.target.value)} maxLength={80} />
          </label>
        )}
        <div className="field">
          <span>Shape</span>
          <div className="seg" role="group" aria-label="Table shape">
            {TABLE_SHAPES.map((k) => (
              <button key={k} type="button" aria-pressed={kind === k} onClick={() => pickKind(k)}>
                {SHAPE_LABEL[k]}
              </button>
            ))}
          </div>
        </div>
        <div className="row">
          <label>
            {kind === 'rect' ? 'Table width (in)' : 'Overall width (in)'}
            <input aria-label="Table width (in)" type="number" min={1} step="any" value={width} onChange={(e) => setWidth(Number(e.target.value))} required />
          </label>
          <label>
            {kind === 'rect' ? 'Table depth (in)' : 'Overall depth, back to front (in)'}
            <input aria-label="Table depth (in)" type="number" min={1} step="any" value={depth} onChange={(e) => setDepth(Number(e.target.value))} required />
          </label>
        </div>
        {kind !== 'rect' && (
          <div className="row">
            <label>
              Depth of the tables (in)
              <input aria-label="Depth of the tables (in)" type="number" min={1} step="any" value={arm} onChange={(e) => setArm(Number(e.target.value))} required />
            </label>
            {kind !== 'ring' && (
              <label>
                {kind === 'L' ? 'Corner' : 'Open side'}
                <select aria-label={kind === 'L' ? 'Corner' : 'Open side'} value={side} onChange={(e) => setSide(e.target.value as NonNullable<TableShape['side']>)}>
                  {(kind === 'L' ? L_CORNERS : U_OPENINGS).map((v) => (
                    <option key={v} value={v}>
                      {SIDE_LABEL[v]}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )}
        <TableShapePreview shape={shape} ok={!problem} />
        {level && (
          <div className="joins-row">
            <span className="muted small">
              {(level.tableJoins?.length ?? 0) === 0
                ? 'No joins marked: shown as one table.'
                : `${level.tableJoins!.length} join${level.tableJoins!.length === 1 ? '' : 's'} marked: ${tableCount(pieces.map(footprint), level.tableJoins!)} tables.`}
            </span>
            <button
              type="button"
              onClick={() => {
                onClose();
                startMarkingJoins(store);
              }}
              title="Show where one table ends and the next begins: click on the table at each join"
            >
              Mark table joins…
            </button>
          </div>
        )}
        {problem ? (
          <p className="small" role="alert">
            {problem}
          </p>
        ) : (
          <p className="muted small">
            About {Math.round(inchesToStuds(width))} × {Math.round(inchesToStuds(depth))} studs
            {kind !== 'rect' && ` overall, tables ${Math.round(inchesToStuds(arm))} studs deep`}. The back is at the top, as on the layout.
          </p>
        )}
        {multi && (
          <>
            <label>
              Height above floor (in)
              <input type="number" min={0} step="any" value={elevation} onChange={(e) => setElevation(Number(e.target.value))} />
            </label>
            <div className="row">
              <label>
                Overview offset right (in)
                <input type="number" step="any" value={offX} onChange={(e) => setOffX(Number(e.target.value))} />
              </label>
              <label>
                Overview offset back→front (in)
                <input type="number" step="any" value={offY} onChange={(e) => setOffY(Number(e.target.value))} />
              </label>
            </div>
          </>
        )}
        <footer className="modal-actions">
          {level && (
            <button type="button" className="footer-left" onClick={onAddLevel} title="Another surface, e.g. a shelf above this table">
              Add a level…
            </button>
          )}
          {level && canDeleteLevel(project, level.id) && (
            <button
              type="button"
              className="danger"
              onClick={() => {
                const s = store.getState();
                const remaining = project.levels.filter((l) => l.id !== level.id).sort((a, b) => a.order - b.order)[0]!;
                s.set({ levelId: remaining.id });
                s.commit((p) => deleteLevel(p, level.id));
                onClose();
              }}
            >
              Delete empty level
            </button>
          )}
          <button type="button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary" disabled={!!problem}>{level ? 'Save' : 'Add level'}</button>
        </footer>
      </form>
    </Modal>
  );
}

/** Pick up the join marker: each click on the table adds a join there, or removes one. */
function startMarkingJoins(store: EditorStore) {
  store.getState().set({
    mode: 'select',
    measure: null,
    holding: {
      key: 'joins',
      label: 'table joins',
      hint: 'Click across the table where one table ends and the next begins · click a join to remove it · Shift-click turns it · Esc when done',
      place: (at, opts) => {
        const s = store.getState();
        s.commit((p) => toggleTableJoin(p, s.levelId, at.x, at.y, 6 / s.view.scale, opts?.shift));
      },
    },
  });
}

const SIDE_LABEL: Record<NonNullable<TableShape['side']>, string> = {
  'back-left': 'Back left',
  'back-right': 'Back right',
  'front-left': 'Front left',
  'front-right': 'Front right',
  front: 'Front',
  back: 'Back',
  left: 'Left',
  right: 'Right',
};

/** A small drawing of the table shape as it will be (back at the top). */
function TableShapePreview({ shape, ok }: { shape: TableShape; ok: boolean }) {
  const rects = tablePieces(shape);
  const w = Math.max(...rects.map((r) => r.x + r.width));
  const d = Math.max(...rects.map((r) => r.y + r.depth));
  const pad = Math.max(w, d) * 0.04;
  return (
    <svg className="table-preview" viewBox={`${-pad} ${-pad} ${w + pad * 2} ${d + pad * 2}`} role="img" aria-label={`Preview: ${SHAPE_LABEL[shape.kind]}`} style={{ opacity: ok ? 1 : 0.35 }}>
      {rects.map((r, i) => (
        <rect key={i} x={r.x} y={r.y} width={r.width} height={r.depth} className="pv-table-fill" shapeRendering="crispEdges" />
      ))}
      <path className="pv-table-edge" vectorEffect="non-scaling-stroke" d={surfaceEdges(rects).map((e) => `M${e.x1} ${e.y1}L${e.x2} ${e.y2}`).join('')} style={{ strokeWidth: 2 }} />
    </svg>
  );
}

/** Status-bar control for "Save to a file" (Chrome/Edge on a computer). */
export function FileStatus({ file }: { file: ReturnType<typeof useFileSync> }) {
  const s = file.state;
  const [menu, setMenu] = useState(false);
  switch (s.kind) {
    case 'unsupported':
    case 'loading':
      return null;
    case 'none':
      return (
        <button type="button" className="file-btn" onClick={() => file.linkNow()} title="Pick a file (for example in your OneDrive folder); the project then keeps saving there too">
          Save to a file…
        </button>
      );
    case 'paused':
      return (
        <button type="button" className="file-btn warn" onClick={() => file.resume()} title="The browser needs your OK again after a restart">
          Resume saving to {s.link.fileName}
        </button>
      );
    default:
      return (
        <span className="popover-wrap">
          <button type="button" className={s.kind === 'ok' ? 'file-btn ok' : 'file-btn warn'} onClick={() => setMenu(!menu)} aria-expanded={menu}>
            {s.kind === 'ok' ? '✓' : '⚠'} {s.link.fileName}
          </button>
          {menu && (
            <span className="popover file-menu" role="dialog" aria-label="Linked file">
              <span className="small muted">Every save also goes to this file. Keep it in your OneDrive folder and OneDrive copies it to the cloud.</span>
              <button
                type="button"
                onClick={() => {
                  setMenu(false);
                  file.stop();
                }}
              >
                Stop saving to this file
              </button>
            </span>
          )}
        </span>
      );
  }
}

/** What the pointer does right now, and how to get out: always in view, never wraps. */
function ToolHint({ store }: { store: EditorStore }) {
  const mode = useStore(store, (s) => s.mode);
  const erase = useStore(store, (s) => s.draw.erase);
  const holding = useStore(store, (s) => s.holding?.label);
  const holdHint = useStore(store, (s) => s.holding?.hint);
  const selected = useStore(store, (s) => s.selection.length);
  const editingShape = useStore(store, (s) => !!s.editingPath && s.selection.includes(s.editingPath));
  const [tool, hint] = holding
    ? ['Placing', holdHint ?? `${holding}: click where each one goes · Esc to stop`]
    : mode === 'draw'
      ? erase
        ? ['Erase', 'Drag over pieces and items to remove them · Esc for Select']
        : ['Draw', 'Drag to paint pieces · Esc for Select']
      : mode === 'measure'
        ? ['Measure', 'Drag between two points · Esc for Select']
        : mode === 'pan'
          ? ['Pan', 'Drag to move the view · Esc for Select']
          : selected
            ? editingShape
              ? ['Edit shape', 'Drag a corner to move it · drag a + to add one · double-click a corner to remove it · Esc when done']
              : ['Select', 'Drag what’s selected to move it · Delete removes · R turns · Esc lets go']
            : ['Select', 'Click to pick something, then drag it to move · drag over things to box them · drag empty table to move the view'];
  return (
    <span className="tool-hint" data-testid="tool-hint" title={`${tool}: ${hint}`}>
      <strong>{tool}</strong> <span className="muted">{hint}</span>
    </span>
  );
}

function StatusBar({ store, file, parts, builds, versions, packing, shows, setup }: { store: EditorStore; file: ReactNode; parts: ReactNode; builds: ReactNode; versions: ReactNode; packing: ReactNode; shows: ReactNode; setup: ReactNode }) {
  const project = useStore(store, (s) => s.project);
  const levelId = useStore(store, (s) => s.levelId);
  const pointer = useStore(store, (s) => s.pointer);
  const view = useStore(store, (s) => s.view);
  const [open, setOpen] = useState(false);
  const { open: warnings, acknowledged } = useMemo(() => splitWarnings(project, checkLayout(project).filter((w) => w.levelId === levelId)), [project, levelId]);
  const [showAck, setShowAck] = useState(false);
  const unit = project.settings.displayUnit;
  const maxTop = useMemo(
    () => (project.features.heights ? Math.max(0, ...[...computeStack(project, levelId).values()].map((i) => i.top)) : 0),
    [project, levelId],
  );
  const counts = useMemo(() => {
    const onLevel = project.modules.filter((m) => m.levelId === levelId);
    const mods = onLevel.filter((m) => !isBase(m)).length;
    const bases = onLevel.filter(isBase).length + project.objects.filter((o) => o.levelId === levelId && o.type === 'footprint').length;
    const items = project.objects.filter((o) => o.levelId === levelId && o.type !== 'footprint').length;
    const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
    return [plural(mods, 'module'), bases ? plural(bases, 'feature') : '', items ? plural(items, 'item') : ''].filter(Boolean).join(' · ');
  }, [project, levelId]);

  const show = (ids: string[]) => {
    const s = store.getState();
    s.select(ids);
    const item = [...s.project.modules, ...s.project.objects].find((i) => i.id === ids[0]);
    if (item) {
      // Centre the first item in view without changing zoom.
      const p = toScreen(s.view, item.x + item.width / 2, item.y + item.depth / 2);
      s.setView({ ...s.view, x: s.view.x + s.viewport.width / 2 - p.x, y: s.view.y + s.viewport.height / 2 - p.y });
    }
    setOpen(false);
  };

  return (
    <footer className="statusbar">
      <ToolHint store={store} />
      <span>{counts}</span>
      <span className="muted" data-testid="pointer">
        {pointer ? `${formatLength(Math.floor(pointer.x), unit)}, ${formatLength(Math.floor(pointer.y), unit)}` : ' '}
      </span>
      <span className="muted">{Math.round(view.scale * 10) / 10} px/stud</span>
      <label className="tool-select">
        Units
        <select
          value={unit}
          onChange={(e) => store.getState().commit((p) => ({ ...p, settings: { ...p.settings, displayUnit: e.target.value as typeof unit } }))}
        >
          <option value="in">inches</option>
          <option value="cm">cm</option>
          <option value="studs">studs</option>
        </select>
      </label>
      {file}
      <CloudChip />
      {project.features.exhibitions && shows}
      {project.features.helpers && setup}
      {project.features.transport && packing}
      {project.features.versions && versions}
      {project.features.builds && builds}
      {project.features.inventory && parts}
      {project.features.heights && <HeightFilter store={store} maxTop={maxTop} />}
      {project.features.heights && <HeightShadingToggle store={store} maxTop={maxTop} />}
      <span className="spacer" />
      <div className="warnings">
        <button
          type="button"
          className={warnings.length ? 'warn-btn has' : 'warn-btn'}
          onClick={() => setOpen(!open)}
          disabled={!warnings.length && !acknowledged.length}
        >
          {warnings.length ? `⚠ ${warnings.length} warning${warnings.length === 1 ? '' : 's'}` : 'No warnings'}
          {acknowledged.length > 0 && ` (${acknowledged.length} intended)`}
        </button>
        {open && (warnings.length > 0 || acknowledged.length > 0) && (
          <ul className="warn-list" role="list" aria-label="Warnings">
            {warnings.map((w) => (
              <li key={warningKey(w)}>
                <button type="button" className="link" onClick={() => show(w.ids)}>
                  {w.message}
                </button>
                {canAcknowledge(w) && (
                  <button
                    type="button"
                    title="Mark as intended: it stays recorded but stops counting as a warning"
                    onClick={() => store.getState().commit((p) => acknowledge(p, w))}
                  >
                    Intended
                  </button>
                )}
              </li>
            ))}
            {acknowledged.length > 0 && (
              <li className="ack-list">
                <button type="button" className="link" onClick={() => setShowAck(!showAck)}>
                  {showAck ? 'Hide' : 'Show'} {acknowledged.length} marked as intended
                </button>
              </li>
            )}
            {showAck &&
              acknowledged.map((w) => {
                const ack = project.acknowledgements.find((a) => a.key === warningKey(w));
                return (
                  <li key={warningKey(w)}>
                    <button type="button" className="link muted" onClick={() => show(w.ids)} title={ack ? `Marked ${new Date(ack.at).toLocaleString()}` : undefined}>
                      {w.message}
                    </button>
                    <button type="button" onClick={() => store.getState().commit((p) => unacknowledge(p, warningKey(w)))}>
                      Undo
                    </button>
                  </li>
                );
              })}
          </ul>
        )}
      </div>
    </footer>
  );
}

/** Keyboard shortcuts. Ignored while typing in a field or when a dialog is open. */
export function useKeyboard(store: EditorStore) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, textarea, select') || document.querySelector('dialog[open], .nx-scrim')) return;
      const s = store.getState();
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      const big = e.shiftKey ? 10 : 1;
      const handled = () => e.preventDefault();
      if (mod && key === 'z') return handled(), e.shiftKey ? s.redo() : s.undo();
      if (mod && key === 'y') return handled(), s.redo();
      if (mod && key === 'a') return handled(), selectAll(store);
      if (mod && key === 'd') return handled(), duplicateSelection(store);
      if (mod && key === 'c') return handled(), copySelection(store);
      if (mod && key === 'v') return handled(), paste(store);
      if (mod && key === 'g') return handled(), e.shiftKey ? ungroupSelection(store) : groupSelection(store);
      if (mod) return;
      switch (e.key) {
        case 'ArrowLeft': return handled(), nudgeSelection(store, -big, 0);
        case 'ArrowRight': return handled(), nudgeSelection(store, big, 0);
        case 'ArrowUp': return handled(), nudgeSelection(store, 0, -big);
        case 'ArrowDown': return handled(), nudgeSelection(store, 0, big);
        case 'Delete':
        case 'Backspace': return handled(), deleteSelection(store);
        case 'Enter': return s.curveDraft ? (handled(), finishCurve(store)) : undefined;
        case 'Escape':
          if (s.holding) return s.set({ holding: null });
          if (s.curveDraft) return s.set({ curveDraft: null });
          if (s.editingPath) return s.set({ editingPath: null });
          if (s.drag) return s.set({ drag: null });
          if (s.measure) return s.set({ measure: null });
          // Escape always gets you back to Select.
          if (s.mode !== 'select') return s.set({ mode: 'select' });
          return s.select([]);
      }
      if (key === 'r') return handled(), rotateSelection(store, e.shiftKey ? -1 : 1);
      // Turn by hand: [ and ] a degree at a time, with Shift 5°.
      if ((e.key === '[' || e.key === ']' || e.key === '{' || e.key === '}') && s.selection.length) {
        handled();
        const deg = (e.key === '[' || e.key === '{' ? -1 : 1) * (e.shiftKey || e.key === '{' || e.key === '}' ? 5 : 1);
        return turnSelection(store, deg);
      }
      if (key === 'f') return handled(), fitToLevel(store);
      if (key === 'v') return s.set({ mode: 'select', measure: null });
      if (key === 'h') return s.set({ mode: 'pan', measure: null });
      if (key === 'm') return s.set({ mode: 'measure' });
      if (key === 'b') return startDraw(store, false);
      if (key === 'e') return startDraw(store, true);
      if (e.key === '+' || e.key === '=') return handled(), zoomBy(store, 1.25);
      if (e.key === '-' || e.key === '_') return handled(), zoomBy(store, 1 / 1.25);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [store]);
}

/** Draw or Erase (the same brush tool; Erase removes instead of painting). */
function startDraw(store: EditorStore, erase: boolean) {
  const s = store.getState();
  // The eraser has no stairs or building outline: go back to freehand for those.
  const shape = erase && !ERASE_SHAPES.includes(s.draw.shape) ? 'free' : s.draw.shape;
  s.set({ mode: 'draw', measure: null, draw: { ...s.draw, erase, shape } });
}

/** iPad Safari may kill a backgrounded tab: save as soon as the page is hidden. */
export function useFlushWhenHidden(autosave: Autosave) {
  const ref = useRef(autosave);
  useEffect(() => {
    ref.current = autosave;
  }, [autosave]);
  useEffect(() => {
    const onHide = (e: Event) => {
      if (e.type === 'pagehide' || document.visibilityState === 'hidden') ref.current.flush();
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onHide);
    };
  }, []);
}

/** "2:41 PM" for today, otherwise "Oct 30", so an old save never looks fresh. */
function savedWhen(iso: string): string {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}
