import { describe, expect, it } from 'vitest';
import { partNoOf, studLayout, isTile } from '../../src/domain/pieceLook';
import type { Item } from '../../src/domain/edits';

const piece = (extra: Record<string, unknown>) => ({ id: 'x', levelId: 'l', layerId: 'y', type: 'piece', name: 'P', x: 0, y: 0, width: 2, depth: 2, rotation: 0, color: '#fff', ...extra }) as unknown as Item;

describe('how pieces look from above', () => {
  it('jumpers have one stud in the middle', () => {
    expect(studLayout(piece({ catalogKey: 'rb:87580' }))).toBe('centre');
    expect(studLayout(piece({ catalogKey: 'rb:3794b', width: 2, depth: 1 }))).toBe('centre');
    expect(studLayout(piece({ catalogKey: 'rb:15573', width: 2, depth: 1 }))).toBe('centre');
    expect(partNoOf(piece({ catalogKey: 'rb:87580' }))).toBe('87580');
    expect(studLayout(piece({ catalogKey: 'bl:87580' }))).toBe('centre');
  });
  it('plates have a stud on every square; tiles have none and get the tile edge', () => {
    expect(studLayout(piece({ catalogKey: 'rb:3022' }))).toBe('grid');
    expect(studLayout(piece({ catalogKey: 'rb:3068b', smooth: true }))).toBe('none');
    expect(isTile(piece({ smooth: true }))).toBe(true);
    expect(isTile(piece({}))).toBe(false);
    // Small items: no studs.
    expect(studLayout(piece({ type: 'item' }))).toBe('none');
  });
});
