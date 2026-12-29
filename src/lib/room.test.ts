import { describe, expect, it } from 'vitest';
import { roomFor } from './room';

describe('roomFor', () => {
  it('folds the list only when it and the panel would squeeze the story', () => {
    expect(roomFor({ width: 1024, panelOpen: true }).folded).toBe(true);
    expect(roomFor({ width: 1024, panelOpen: false }).folded).toBe(false);
    expect(roomFor({ width: 1120, panelOpen: true }).folded).toBe(false);
    expect(roomFor({ width: 1119, panelOpen: true }).folded).toBe(true);
    expect(roomFor({ width: 1440, panelOpen: true }).folded).toBe(false);
  });
  it('counts a dragged or half-window panel', () => {
    expect(roomFor({ width: 1280, panelOpen: true, panelWidth: 600 }).folded).toBe(true);
    expect(roomFor({ width: 1440, panelOpen: true, panelWide: true }).folded).toBe(true);
    expect(roomFor({ width: 1600, panelOpen: true, panelWide: true }).folded).toBe(false);
  });
  it('leaves phones to their own drawer, with the slim top bar', () => {
    expect(roomFor({ width: 390, panelOpen: true })).toEqual({ folded: false, slim: true });
  });
  it('uses the slim top bar only when the story column is narrow', () => {
    expect(roomFor({ width: 1440, panelOpen: true }).slim).toBe(false);
    expect(roomFor({ width: 1120, panelOpen: true }).slim).toBe(true);
    expect(roomFor({ width: 1180, panelOpen: true, sidebarHidden: true }).slim).toBe(false);
  });
});
