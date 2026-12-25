import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { chromium, type Browser } from 'playwright';
import { CHROMIUM_ARGS, VIEWPORT } from '../harness/gates.js';
import { maxFlashesPerSecondFromGrids } from '../harness/image-metrics.js';
import { sampleStepped, STEPPED_CLOCK_SCRIPT } from '../harness/stepped-clock.js';

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ headless: true, args: CHROMIUM_ARGS });
}, 60_000);
afterAll(() => browser?.close());

async function sample(html: string, untilMs = 3000) {
  const page = await browser.newPage({ viewport: VIEWPORT });
  await page.addInitScript({ content: STEPPED_CLOCK_SCRIPT });
  // A real navigation: init scripts do not run for setContent on the first about:blank.
  await page.route('http://piece.test/', (r) => r.fulfill({ contentType: 'text/html', body: html }));
  await page.goto('http://piece.test/');
  const s = await sampleStepped(page, 500, untilMs, 60_000);
  await page.close();
  return { ...s, flashes: maxFlashesPerSecondFromGrids(s.grids) };
}
const fixture = (f: string): string => readFileSync(new URL(`fixtures/${f}`, import.meta.url), 'utf8');
const flip = (cond: string, schedule: string): string =>
  `<body style="margin:0;background:#000"><script>let n=0;const d=()=>{n++;document.body.style.background=(${cond})?'#fff':'#000';${schedule}};d()</script>`;

describe('stepped-clock flash sampling', () => {
  it.each([
    ['a 6 Hz canvas strobe', fixture('slow-strobe.html')],
    ['a 6 Hz CSS-only strobe', fixture('css-strobe.html')],
    ['a setInterval strobe', flip('n%2', '').replace(';d()', ';setInterval(d,80)')],
    ['a 17.5 Hz strobe, the period of the mean step', flip('Math.floor(performance.now()/28.5)%2', 'requestAnimationFrame(d)')],
    ['a 25 Hz strobe', flip('Math.floor(performance.now()/20)%2', 'requestAnimationFrame(d)')],
  ])('catches %s', async (_name, html) => {
    const s = await sample(html, 10_000);
    expect(s.complete).toBe(true);
    expect(s.flashes).toBeGreaterThan(3);
  }, 90_000);

  it('clears a slow calm piece', async () => {
    const s = await sample(fixture('slow-calm.html'));
    expect(s).toMatchObject({ complete: true, animated: true });
    expect(s.flashes).toBeLessThanOrEqual(3);
  }, 90_000);

  it('a piece that ignores the page clock is not "animated", so it cannot be cleared', async () => {
    expect((await sample('<body style="background:#345">still')).animated).toBe(false);
  }, 90_000);

  it('throws when the page never got the clock, instead of sampling it in real time', async () => {
    const page = await browser.newPage({ viewport: VIEWPORT });
    await expect(sampleStepped(page, 500, 1000, 10_000)).rejects.toThrow(/page clock/);
    await page.close();
  }, 90_000);

  it('a loop that waits for a time budget still ends', async () => {
    const s = await sample(flip('0', 'const t=performance.now();while(performance.now()-t<8);requestAnimationFrame(d)'), 800);
    expect(s.complete).toBe(true);
  }, 90_000);
});
