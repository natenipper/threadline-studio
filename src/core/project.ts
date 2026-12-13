import { Polyline, Vec } from './geometry';
import { Pattern } from './patterns';
import { DEFAULT_BASTE, RowsParams } from './rows';

export interface QuiltSpec {
  width: number; // inches, across the frame
  height: number; // inches, the direction the quilt rolls
  fabric: string; // canvas colour of the quilt top
  /** Optional custom sewing boundary in quilt coordinates (e.g. captured with the machine). */
  boundary: Vec[] | null;
}

export interface E2EParams {
  patternId: string;
  repeatWidth: number;
  rowHeight: number;
  rowPitch: number; // centre-to-centre spacing; smaller than rowHeight = interlocking rows
  startY: number;
  startX: number;
  stagger: number; // 0..1 of a repeat, applied on alternate rows
  flipAltH: boolean;
  flipAltV: boolean;
  serpentine: boolean;
  overhang: number; // how far past the quilt edge to sew
  connect: boolean;
  lockAspect: boolean;
}

export interface BlockParams {
  patternId: string;
  originX: number;
  originY: number;
  cols: number;
  rows: number;
  blockW: number;
  blockH: number;
  sashing: number;
  inset: number;
  keepAspect: boolean;
  rotateAlt: boolean;
  serpentine: boolean;
}

export interface BorderParams {
  patternId: string;
  inset: number;
  width: number;
  repeatLength: number; // target; snapped so every side holds whole repeats
  top: boolean;
  right: boolean;
  bottom: boolean;
  left: boolean;
}

export interface MotifParams {
  patternId: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number; // degrees
  mirror: boolean;
  /** Keep other designs out of the motif's area so they stop around it. */
  knockout: 'none' | 'box' | 'oval';
  knockoutMargin: number;
  /** Stitch around the knockout's edge instead of tying off at it. */
  knockoutEcho: boolean;
}

export interface FreehandParams {
  paths: Polyline[];
  origin: 'drawn' | 'taught' | 'ditch' | 'imported' | 'baste';
  /** Own stitch length, e.g. long basting stitches. Sewn first in its pass. */
  spi?: number;
}

/**
 * An area marked on the quilt (by needle or on screen), for custom quilting.
 * 'keepout' keeps every other design out so it can be quilted separately;
 * 'fill' also fills it with its own pattern.
 */
export interface AreaParams {
  points: Vec[];
  mode: 'keepout' | 'fill';
  patternId: string;
  repeatWidth: number;
  rowHeight: number;
  /** Stitch around the edge of the area. */
  outline: boolean;
  /** Where other designs are cut by the area, travel along its edge instead of tying off. */
  echo: boolean;
}

interface ElementBase {
  id: string;
  name: string;
  visible: boolean;
  color: string;
}

export type Element =
  | (ElementBase & { type: 'e2e'; params: E2EParams })
  | (ElementBase & { type: 'block'; params: BlockParams })
  | (ElementBase & { type: 'border'; params: BorderParams })
  | (ElementBase & { type: 'motif'; params: MotifParams })
  | (ElementBase & { type: 'freehand'; params: FreehandParams })
  | (ElementBase & { type: 'rows'; params: RowsParams })
  | (ElementBase & { type: 'area'; params: AreaParams });

export type ElementType = Element['type'];

export interface Project {
  version: 1;
  name: string;
  quilt: QuiltSpec;
  elements: Element[];
  customPatterns: Pattern[];
  /** Sewing progress so work can be resumed after closing the app. */
  progress: { completedPasses: number[] };
}

const PALETTE = ['#7c5cff', '#ff6b8b', '#1fb6a6', '#f0a030', '#3d8bfd', '#c45ad6', '#5fbf4a'];
let colorIdx = 0;
export const nextColor = () => PALETTE[colorIdx++ % PALETTE.length];
export const uid = () => Math.random().toString(36).slice(2, 10);

export function newProject(): Project {
  const quilt: QuiltSpec = { width: 60, height: 72, fabric: '#f4efe6', boundary: null };
  return {
    version: 1,
    name: 'Untitled quilt',
    quilt,
    // row by row is how quilts are normally sewn on the frame
    elements: [defaultElement('rows', quilt)],
    customPatterns: [],
    progress: { completedPasses: [] },
  };
}

export function defaultElement(type: ElementType, q: QuiltSpec): Element {
  const base = { id: uid(), visible: true, color: nextColor() };
  switch (type) {
    case 'e2e':
      return {
        ...base,
        type,
        name: 'Edge-to-edge rows',
        params: {
          patternId: 'meander',
          repeatWidth: 12,
          rowHeight: 6,
          rowPitch: 6,
          startY: 0,
          startX: 0,
          stagger: 0.5,
          flipAltH: false,
          flipAltV: false,
          serpentine: true,
          overhang: 1,
          connect: true,
          lockAspect: false,
        },
      };
    case 'block': {
      const size = 12;
      const cols = Math.max(1, Math.floor(q.width / size));
      const rows = Math.max(1, Math.floor(q.height / size));
      return {
        ...base,
        type,
        name: 'Block-by-block',
        params: {
          patternId: 'orange-peel',
          originX: (q.width - cols * size) / 2,
          originY: (q.height - rows * size) / 2,
          cols,
          rows,
          blockW: size,
          blockH: size,
          sashing: 0,
          inset: 0.25,
          keepAspect: false,
          rotateAlt: false,
          serpentine: true,
        },
      };
    }
    case 'border':
      return {
        ...base,
        type,
        name: 'Border',
        params: { patternId: 'vine', inset: 0.5, width: 5, repeatLength: 10, top: true, right: true, bottom: true, left: true },
      };
    case 'motif':
      return {
        ...base,
        type,
        name: 'Placed motif',
        params: { patternId: 'wreath', x: q.width / 2 - 8, y: q.height / 2 - 8, w: 16, h: 16, rotation: 0, mirror: false, knockout: 'oval', knockoutMargin: 0.5, knockoutEcho: true },
      };
    case 'freehand':
      return { ...base, type, name: 'Freehand', params: { paths: [], origin: 'drawn' } };
    case 'rows':
      return {
        ...base,
        type,
        name: 'Row by row',
        params: {
          patternId: 'meander',
          repeats: 0,
          depth: 12,
          stagger: 0,
          flipAltH: false,
          flipAltV: false,
          serpentine: true,
          lastRow: 'clip',
          baste: { ...DEFAULT_BASTE },
          marks: [],
        },
      };
    case 'area':
      return {
        ...base,
        type,
        name: 'Custom area',
        params: { points: [], mode: 'keepout', patternId: 'pebbles', repeatWidth: 4, rowHeight: 4, outline: true, echo: true },
      };
  }
}

export const ELEMENT_LABELS: Record<ElementType, string> = {
  e2e: 'Edge-to-edge',
  block: 'Blocks',
  border: 'Border',
  motif: 'Motif',
  freehand: 'Freehand',
  rows: 'Row by row',
  area: 'Custom area',
};
