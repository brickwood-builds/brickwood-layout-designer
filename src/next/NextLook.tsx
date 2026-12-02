// "Shows as" (a lamp, a tree…) and "use this look for every <part>": in the Details card.
import { useStore } from 'zustand';
import type { EditorStore } from '../editor/store';
import { isModule, type Item } from '../domain/edits';
import { SYMBOLS, partNoOf, sameOutline, setSymbol } from '../domain/pieceLook';
import { rememberLook, rememberedLook, usePieceLooks } from '../editor/pieceLooks';

/** Symbol picker for one or more selected things (plates and buildings don't take one). */
export function SymbolField({ store, ids }: { store: EditorStore; ids: string[] }) {
  const project = useStore(store, (s) => s.project);
  const things = project.objects.filter((o) => ids.includes(o.id));
  if (!things.length) return null;
  const symbols = new Set(things.map((o) => o.symbol ?? ''));
  const value = symbols.size === 1 ? [...symbols][0]! : 'mixed';
  return (
    <label className="nx-field">
      <span>{things.length > 1 ? `Show these ${things.length} as` : 'Shows as'}</span>
      <select
        aria-label="Shows as"
        value={value}
        onChange={(e) => e.target.value !== 'mixed' && store.getState().commit((p) => setSymbol(p, things.map((o) => o.id), e.target.value || null))}
      >
        {value === 'mixed' && <option value="mixed">(different)</option>}
        <option value="">Its own shape</option>
        {SYMBOLS.map((s) => (
          <option key={s.key} value={s.key}>
            {s.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/**
 * For a LEGO piece with a part number: keep its shape or symbol for every one of that part,
 * in all layouts, and bring others of it in this layout into line.
 */
export function RememberLook({ store, item }: { store: EditorStore; item: Item }) {
  const project = useStore(store, (s) => s.project);
  usePieceLooks();
  const no = partNoOf(item);
  if (!no || isModule(item)) return null;
  const look = { ...(item.outline ? { outline: item.outline } : {}), ...(item.symbol ? { symbol: item.symbol } : {}) };
  const has = !!(look.outline || look.symbol);
  const kept = rememberedLook(no);
  const same = (x: { outline?: Item['outline']; symbol?: string }) => (x.outline ? sameOutline(x.outline, look.outline) : !look.outline) && (x.symbol ?? '') === (look.symbol ?? '');
  const keptHere = !!kept && same(kept);
  // Others of the same part (same size) in this layout that look different.
  const others = project.objects.filter((o) => o.id !== item.id && partNoOf(o) === no && o.width === item.width && o.depth === item.depth && !same(o));
  if (!has && !kept && !others.length) return null;
  return (
    <div className="nx-look">
      {has && !keptHere && (
        <button type="button" className="nx-btn" onClick={() => void rememberLook(no, look)} title="New ones of this part come in looking like this one, in every layout (and on your other devices with OneDrive)">
          Use this look for every {no}
        </button>
      )}
      {kept && keptHere && (
        <p className="nx-muted">
          Every {no} comes in like this, in all your layouts.{' '}
          <button type="button" className="nx-link" onClick={() => void rememberLook(no, null)}>
            Forget
          </button>
        </p>
      )}
      {kept && !keptHere && !has && (
        <p className="nx-muted">
          New {no}s come in with a remembered look.{' '}
          <button type="button" className="nx-link" onClick={() => void rememberLook(no, null)}>
            Forget it
          </button>
        </p>
      )}
      {others.length > 0 && (
        <button
          type="button"
          className="nx-btn"
          onClick={() =>
            store.getState().commit((p) => ({
              ...p,
              objects: p.objects.map((o) => {
                if (!others.some((x) => x.id === o.id)) return o;
                const { outline: _o, symbol: _s, ...rest } = o;
                void _o;
                void _s;
                return { ...rest, ...(look.outline ? { outline: look.outline.map((q) => ({ ...q })) } : {}), ...(look.symbol ? { symbol: look.symbol } : {}) };
              }),
            }))
          }
        >
          Make the other {others.length} {no} here look the same
        </button>
      )}
    </div>
  );
}
