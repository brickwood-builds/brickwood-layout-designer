// Overhead drawing of one level as an SVG string (studs as user units).
// Used for dashboard thumbnails, the print page and picture downloads.
import { footprint, levelBounds } from '../domain/geometry';
import { allItems, dimensionLength, isModule } from '../domain/edits';
import { drawOrder } from '../domain/hit';
import { labelSpot, outlineOnTable } from '../domain/outline';
import { surfaceEdges } from '../domain/tableShape';
import { MILS_COLORS, isBase, moduleDisplayName, type Project } from '../domain/schema';
import { DEFAULT_PLATE_COLOR } from '../domain/legoColors';
import { formatLength } from '../domain/units';

export interface SvgOptions {
  levelId?: string;
  /** Show MILS IDs, ride names and saved dimensions. */
  labels?: boolean;
  /** Embed styles so the file looks right outside the app. */
  standalone?: boolean;
  /** Pixel width/height attributes for standalone files. */
  pixelsPerStud?: number;
  /** Hover/tap details for each thing (read-only viewer): an id and a <title>. */
  titles?: boolean;
  /** Name markers and small items (setup maps). */
  itemLabels?: boolean;
  /** Draw only this area (studs), e.g. one module for a setup map. */
  bounds?: { x: number; y: number; width: number; depth: number };
}

const MARGIN = 4;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const n = (v: number) => +v.toFixed(3);

/** Font size (studs) that keeps a one-line label inside its rectangle. */
function fitText(text: string, width: number, depth: number, max: number) {
  return Math.min(max, depth * 0.45, (width * 0.9) / Math.max(1, text.length * 0.6));
}

export const STANDALONE_STYLE = `
.pv-table{fill:#d9b27c;stroke:#a67c45;stroke-width:.6}
.pv-table-fill{fill:#d9b27c}
.pv-table-edge{fill:none;stroke:#a67c45;stroke-width:.6}
.pv-table-join{fill:none;stroke:#7a5a2f;stroke-width:.5;stroke-dasharray:2 1.5}
.pv-module{stroke:rgba(0,0,0,.45);stroke-width:.35}
.pv-footprint{fill-opacity:.85;stroke:#7a2a24;stroke-width:.5}
.pv-item{stroke:rgba(0,0,0,.45);stroke-width:.15}
.pv-label,.pv-name{text-anchor:middle;dominant-baseline:central;font-family:system-ui,-apple-system,'Segoe UI',sans-serif}
.pv-label{fill:#1b1b1b}
.pv-name{fill:#fff;font-weight:600;paint-order:stroke;stroke:rgba(0,0,0,.55);stroke-width:.6}
.pv-dim{stroke:#6639ba;stroke-width:.4;stroke-dasharray:1.5 1}
.pv-dim-text{fill:#6639ba;font-family:system-ui,sans-serif;text-anchor:middle}`;

export function overheadSvg(project: Project, opts: SvgOptions = {}): string {
  const level = project.levels.find((l) => l.id === opts.levelId) ?? project.levels.find((l) => l.visible) ?? project.levels[0]!;
  const b = opts.bounds ?? levelBounds(project, level.id) ?? { x: 0, y: 0, width: 64, depth: 32 };
  const vb = { x: b.x - MARGIN, y: b.y - MARGIN, w: b.width + MARGIN * 2, h: b.depth + MARGIN * 2 };
  const visible = new Set(project.layers.filter((l) => l.visible).map((l) => l.id));
  // Names of small items: about 1/70 of the picture's width, at least 1.6 studs.
  const nameSize = Math.max(1.6, vb.w / 70);
  const out: string[] = [];
  const size = opts.pixelsPerStud ? ` width="${Math.round(vb.w * opts.pixelsPerStud)}" height="${Math.round(vb.h * opts.pixelsPerStud)}"` : '';
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${n(vb.x)} ${n(vb.y)} ${n(vb.w)} ${n(vb.h)}"${size} preserveAspectRatio="xMidYMid meet" role="img" aria-label="Overhead view of ${esc(project.name)}">`);
  if (opts.standalone) out.push(`<style>${STANDALONE_STYLE}</style><rect x="${n(vb.x)}" y="${n(vb.y)}" width="${n(vb.w)}" height="${n(vb.h)}" fill="#ffffff"/>`);

  // The table: its pieces filled, one outline around the whole shape (no seams at the joins).
  const tableRects = project.tables.filter((t) => t.levelId === level.id).map(footprint);
  if (tableRects.length === 1) {
    const r = tableRects[0]!;
    out.push(`<rect class="pv-table" x="${n(r.x)}" y="${n(r.y)}" width="${n(r.width)}" height="${n(r.depth)}" rx="1.5"/>`);
  } else if (tableRects.length > 1) {
    for (const r of tableRects) out.push(`<rect class="pv-table-fill" x="${n(r.x)}" y="${n(r.y)}" width="${n(r.width)}" height="${n(r.depth)}" shape-rendering="crispEdges"/>`);
    out.push(`<path class="pv-table-edge" d="${surfaceEdges(tableRects).map((e) => `M${n(e.x1)} ${n(e.y1)}L${n(e.x2)} ${n(e.y2)}`).join('')}"/>`);
  }
  // Where one table ends and the next begins.
  if (level.tableJoins?.length) out.push(`<path class="pv-table-join" d="${level.tableJoins.map((j) => `M${n(j.x1)} ${n(j.y1)}L${n(j.x2)} ${n(j.y2)}`).join('')}"/>`);
  const items = drawOrder(
    project,
    allItems(project).filter((i) => i.levelId === level.id && visible.has(i.layerId)),
  );
  for (const i of items) {
    const r = footprint(i);
    if (opts.titles) {
      const what = isModule(i) ? [i.label, i.name].filter(Boolean).join(' — ') || 'Module' : i.name || 'Item';
      const size = `${i.rotation % 180 ? i.depth : i.width}×${i.rotation % 180 ? i.width : i.depth} studs`;
      out.push(`<g class="pv-thing" data-find="${esc(`${isModule(i) ? `${i.label} ${i.name}` : i.name}`.toLowerCase())}"><title>${esc(`${what} · ${size}${i.notes ? ` · ${i.notes}` : ''}`)}</title>`);
    }
    const pts = outlineOnTable(i);
    if (pts) {
      // A shaped feature: its outline, and its name at a spot inside it.
      // (Also a tilted piece: its turned corners.)
      const fill = isModule(i) ? (project.settings.moduleColors === 'plate' && (i.plateColor || !isBase(i)) ? (i.plateColor ?? DEFAULT_PLATE_COLOR) : (i.color ?? MILS_COLORS[i.kind])) : i.color;
      const cls = isModule(i) ? 'pv-module' : i.type === 'footprint' ? 'pv-footprint' : 'pv-item';
      out.push(`<polygon class="${cls}" data-label="${esc(isModule(i) ? i.label : '')}" points="${pts.map((q) => `${n(q.x)},${n(q.y)}`).join(' ')}" fill="${fill}"/>`);
      const text = isModule(i) ? moduleDisplayName(i) : i.type === 'footprint' ? i.name : '';
      const at = labelSpot(pts);
      if (opts.labels && text) out.push(`<text class="${isModule(i) ? 'pv-label' : 'pv-name'}" x="${n(at.x)}" y="${n(at.y)}" font-size="${n(fitText(text, r.width * 0.6, r.depth * 0.3, 5))}">${esc(text)}</text>`);
    } else if (isModule(i)) {
      out.push(`<rect class="pv-module" data-label="${esc(i.label)}" x="${n(r.x)}" y="${n(r.y)}" width="${n(r.width)}" height="${n(r.depth)}" fill="${project.settings.moduleColors === 'plate' && (i.plateColor || !isBase(i)) ? (i.plateColor ?? DEFAULT_PLATE_COLOR) : (i.color ?? MILS_COLORS[i.kind])}"/>`);
      const text = moduleDisplayName(i);
      if (opts.labels && text) out.push(`<text class="pv-label" x="${n(r.x + r.width / 2)}" y="${n(r.y + r.depth / 2)}" font-size="${n(fitText(text, r.width, r.depth, 5))}">${esc(text)}</text>`);
    } else if (i.round) {
      out.push(`<ellipse class="pv-item" cx="${n(r.x + r.width / 2)}" cy="${n(r.y + r.depth / 2)}" rx="${n(r.width / 2)}" ry="${n(r.depth / 2)}" fill="${i.color}"/>`);
    } else {
      out.push(`<rect class="${i.type === 'footprint' ? 'pv-footprint' : 'pv-item'}" x="${n(r.x)}" y="${n(r.y)}" width="${n(r.width)}" height="${n(r.depth)}" fill="${i.color}"/>`);
      if (opts.labels && i.type === 'footprint' && i.name) {
        out.push(`<text class="pv-name" x="${n(r.x + r.width / 2)}" y="${n(r.y + r.depth / 2)}" font-size="${n(fitText(i.name, r.width, r.depth, 6))}">${esc(i.name)}</text>`);
      }
    }
    if (!isModule(i) && i.symbol) out.push(symbolSvg(i.symbol, r, i.color));
    if (opts.itemLabels && !isModule(i) && (i.type === 'setupMarker' || i.type === 'item') && i.name) {
      out.push(`<text class="pv-name" x="${n(r.x + r.width / 2)}" y="${n(r.y - 0.6)}" font-size="1.6">${esc(i.name)}</text>`);
    } else if (opts.labels && !isModule(i) && i.showName && i.name) {
      // A small item set to show its name: readable on the whole-layout picture.
      out.push(`<text class="pv-name" x="${n(r.x + r.width / 2)}" y="${n(r.y + r.depth / 2)}" font-size="${n(nameSize)}">${esc(i.name)}</text>`);
    }
    if (opts.titles) out.push('</g>');
  }
  if (opts.labels) {
    for (const d of project.dimensions.filter((d) => d.levelId === level.id)) {
      const text = `${d.label ? `${d.label}: ` : ''}${formatLength(dimensionLength(d), project.settings.displayUnit)}`;
      out.push(`<line class="pv-dim" x1="${n(d.x1)}" y1="${n(d.y1)}" x2="${n(d.x2)}" y2="${n(d.y2)}"/>`);
      out.push(`<text class="pv-dim-text" x="${n((d.x1 + d.x2) / 2)}" y="${n((d.y1 + d.y2) / 2 - 1)}" font-size="3">${esc(text)}</text>`);
    }
  }
  out.push('</svg>');
  return out.join('');
}

/** Render the standalone SVG to a PNG blob (browser only). */
export async function svgToPng(svg: string): Promise<Blob> {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext('2d')!.drawImage(img, 0, 0);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not create picture'))), 'image/png'));
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A top-down symbol over a thing (the same look as on screen): a lamp post with its light, a tree crown. */
function symbolSvg(symbol: string, r: { x: number; y: number; width: number; depth: number }, color: string): string {
  const cx = r.x + r.width / 2;
  const cy = r.y + r.depth / 2;
  const size = Math.min(r.width, r.depth);
  if (symbol === 'lamp') {
    return (
      `<circle cx="${n(cx)}" cy="${n(cy)}" r="${n(size * 1.6)}" fill="#ffd65a" fill-opacity="0.22"/>` +
      `<circle cx="${n(cx)}" cy="${n(cy)}" r="${n(size * 0.42)}" fill="#2f3438" stroke="#000" stroke-opacity="0.55" stroke-width="${n(size * 0.06)}"/>` +
      `<circle cx="${n(cx)}" cy="${n(cy)}" r="${n(size * 0.24)}" fill="#fff1b8" stroke="#000" stroke-opacity="0.55" stroke-width="${n(size * 0.06)}"/>`
    );
  }
  if (symbol === 'tree') {
    const R = size / 2;
    const lobes = Array.from({ length: 8 }, (_, k) => {
      const a = (k / 8) * Math.PI * 2;
      return `<circle cx="${n(cx + Math.cos(a) * R * 0.58)}" cy="${n(cy + Math.sin(a) * R * 0.58)}" r="${n(R * 0.42)}"/>`;
    }).join('');
    return (
      `<g fill="${color}" stroke="#000" stroke-opacity="0.35" stroke-width="${n(Math.max(0.06, R * 0.05))}">${lobes}</g>` +
      `<circle cx="${n(cx)}" cy="${n(cy)}" r="${n(R * 0.6)}" fill="${color}"/>` +
      `<circle cx="${n(cx - R * 0.18)}" cy="${n(cy - R * 0.18)}" r="${n(R * 0.38)}" fill="#fff" fill-opacity="0.16"/>`
    );
  }
  return '';
}
