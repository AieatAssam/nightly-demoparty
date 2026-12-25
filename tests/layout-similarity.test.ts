// The look-alike comparison on real archived screenshots: copies must match, different pieces must not.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { decodePng, layoutMap, layoutSimilarity, type DecodedImage } from '../harness/image-metrics.js';
import { loadAllConfig } from '../harness/config.js';

const REPO = new URL('..', import.meta.url).pathname;
const max = loadAllConfig(REPO).thresholds.novelty_b.layout_similarity_max;
const shot = (date: string): DecodedImage => decodePng(readFileSync(`${REPO}/site/pieces/${date}/shot-08s.png`));
const map = (img: DecodedImage, f: (r: number, g: number, b: number) => number[]): DecodedImage => {
  const data = new Uint8Array(img.data);
  for (let i = 0; i < data.length; i += 4) data.set(f(data[i]!, data[i + 1]!, data[i + 2]!), i);
  return { ...img, data };
};
const shift = (img: DecodedImage, dx: number): DecodedImage => {
  const data = new Uint8Array(img.data);
  for (let y = 0; y < img.height; y++) {
    const row = y * img.width * 4;
    data.set(img.data.subarray(row, row + (img.width - dx) * 4), row + dx * 4);
  }
  return { ...img, data };
};

describe('layout similarity', () => {
  const ring = shot('2026-12-03');
  const ringMap = layoutMap(ring);

  it.each([
    ['an exact copy', ring],
    ['a copy with the colours swapped', map(ring, (r, g, b) => [b, r, g])],
    ['a copy at half brightness', map(ring, (r, g, b) => [r / 2, g / 2, b / 2])],
    ['an inverted copy', map(ring, (r, g, b) => [255 - r, 255 - g, 255 - b])],
    ['a copy moved 30 px sideways', shift(ring, 30)],
  ])('matches %s', (_name, copy) => {
    expect(layoutSimilarity(layoutMap(copy), ringMap)).toBeGreaterThan(max);
  });

  it('tells two different pieces apart', () => {
    expect(layoutSimilarity(layoutMap(shot('2026-11-26')), ringMap)).toBeLessThan(max);
  });

  it('a picture too flat to compare counts as a match, so the hash verdict stands', () => {
    const flat = map(ring, () => [40, 40, 40]);
    expect(layoutSimilarity(layoutMap(flat), ringMap)).toBe(1);
  });
});
