import type { RampName } from '../types.ts';

/** Evenly spaced colour stops, low to high. */
export const RAMPS: Record<RampName, readonly string[]> = {
  viridis: ['#440154', '#3b528b', '#21918c', '#5ec962', '#fde725'],
  magma: ['#000004', '#51127c', '#b73779', '#fc8961', '#fcfdbf'],
  terrain: ['#2c6e8f', '#5f9e6e', '#c9c27a', '#a9764a', '#f2efe9'],
  vegetation: ['#8c510a', '#d8b365', '#f6e8c3', '#7fbf7b', '#1b7837'],
  water: ['#a6611a', '#dfc27d', '#f5f5f5', '#67a9cf', '#02558b'],
  gray: ['#000000', '#404040', '#808080', '#bfbfbf', '#ffffff'],
};

export const CATEGORICAL = [
  '#6fb7c9', '#e6c477', '#d9668f', '#8fbf7a', '#a58ad0', '#e08a5b', '#5b8fd6', '#c9d3a1',
] as const;

export function hexToRgb(hex: string): [number, number, number] {
  let h = hex.replace('#', '');
  if (h.length === 3) h = [...h].map((c) => c + c).join('');
  const n = Number.parseInt(h.slice(0, 6), 16);
  return Number.isNaN(n) ? [111, 183, 201] : [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** 256 RGB triplets, for per-pixel lookups. */
export function rampTable(name: RampName): Uint8ClampedArray {
  const stops = RAMPS[name].map(hexToRgb);
  const out = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = (i / 255) * (stops.length - 1);
    const k = Math.min(Math.floor(t), stops.length - 2);
    for (let c = 0; c < 3; c++) {
      out[i * 3 + c] = stops[k]![c]! + (stops[k + 1]![c]! - stops[k]![c]!) * (t - k);
    }
  }
  return out;
}

export const rampCss = (name: RampName) => `linear-gradient(90deg, ${RAMPS[name].join(', ')})`;
