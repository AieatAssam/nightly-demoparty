// Stepped-clock flash sampling. On a slow software renderer the live screencast sees only about half of a heavy
// piece's frames, too few to rule out a strobe. Here the page's clock only moves when we say so: step the time, let the
// piece draw, capture, repeat. Every step is captured, however long it takes to draw.
import type { Page } from 'playwright';
import { decodePng, flashGrid, gridMaxLumDelta, type FlashGrid } from './image-metrics.js';

/**
 * Step sizes in ms: 36 to 78, mean 57 (17.5 samples per second, above STROBE_MIN_FPS). Pseudo-random, but the same on every
 * run: with a fixed step, or a short repeating pattern, a strobe at a matching rate lands on the same phase every time and
 * looks like a still picture. Over 20 s this sequence counts more than 3 flashes for every square wave from 4.5 to 60 Hz.
 */
export function* stepSizes(): Generator<number, never> {
  for (let s = 1; ; ) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    yield 36 + Math.floor(((s >>> 16) / 65536) * 43);
  }
}

/**
 * Init script, added before any other. Replaces performance.now, Date, requestAnimationFrame and the timers with one
 * virtual clock. `__demopartyStep(ms)` advances it: due timers first, then one round of animation-frame callbacks, and
 * CSS/WAAPI animations and SVG clocks are paused and set to the same time.
 */
export const STEPPED_CLOCK_SCRIPT = `(() => {
  const w = window;
  const realRaf = w.requestAnimationFrame.bind(w);
  const RealDate = Date;
  const base = RealDate.now();
  let now = 0;
  let id = 1;
  let frames = new Map();
  const timers = new Map();
  // Each read moves the clock a hair (never past the next step), so a loop that works until a time budget is spent ends.
  let reads = 0;
  const read = () => now + Math.min(++reads * 0.02, 25);
  Performance.prototype.now = read;
  w.Date = class extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(base + read()); }
    static now() { return base + Math.floor(read()); }
  };
  w.requestAnimationFrame = (f) => { frames.set(id, f); return id++; };
  w.cancelAnimationFrame = (k) => { frames.delete(k); };
  const timer = (every) => (f, ms, ...a) => {
    const d = Math.max(every ? 1 : 0, Number(ms) || 0);
    timers.set(id, { at: now + d, d, every, run: typeof f === 'function' ? () => f(...a) : () => {} });
    return id++;
  };
  w.setTimeout = timer(false);
  w.setInterval = timer(true);
  w.clearTimeout = w.clearInterval = (k) => { timers.delete(k); };
  const guard = (f, ...a) => { try { f(...a); } catch (e) { w.reportError(e); } };
  const seen = new Map();
  Object.defineProperty(document.timeline, 'currentTime', { configurable: true, get: () => now });
  const step = (ms) => {
    const end = now + ms;
    for (let n = 0; n < 2000; n++) {
      let next = null;
      for (const [k, t] of timers) if (t.at <= end && (!next || t.at < next[1].at)) next = [k, t];
      if (!next) break;
      now = Math.max(now, next[1].at);
      if (next[1].every) next[1].at = now + next[1].d; else timers.delete(next[0]);
      guard(next[1].run);
    }
    now = end;
    reads = 0;
    const due = frames;
    frames = new Map();
    for (const f of due.values()) guard(f, now);
    for (const a of document.getAnimations()) {
      if (!seen.has(a)) { seen.set(a, now - ms); a.pause(); }
      a.currentTime = (now - seen.get(a)) * (a.playbackRate || 1);
    }
    for (const s of document.querySelectorAll('svg')) if (s.setCurrentTime) { s.pauseAnimations(); s.setCurrentTime(now / 1000); }
  };
  // Runs inside a real animation frame, so canvas and WebGL drawing is presented like any other frame.
  w.__demopartyStep = (ms) => new Promise((done) => realRaf(() => { step(ms); done(now); }));
})();`;

export interface SteppedSample {
  grids: FlashGrid[];
  /** The whole timeline was stepped inside the wall-clock budget. */
  complete: boolean;
  /** Some captured frame differed from the one before it, in each half of the timeline: the virtual clock drives the piece. */
  animated: boolean;
}

/** Steps `page` (opened with STEPPED_CLOCK_SCRIPT) to `untilMs` of virtual time and captures every step from `fromMs` on. */
export async function sampleStepped(page: Page, fromMs: number, untilMs: number, budgetMs: number): Promise<SteppedSample> {
  const cdp = await page.context().newCDPSession(page);
  const grids: FlashGrid[] = [];
  const deadline = Date.now() + budgetMs;
  // A piece stuck in a loop never answers: give up on that call, and the caller closes the page.
  const within = <T>(p: Promise<T>): Promise<T> => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, rej) => (timer = setTimeout(() => rej(new Error('stepped frame timed out')), 15_000)));
    return Promise.race([p, late]).finally(() => clearTimeout(timer));
  };
  const steps = stepSizes();
  let t = 0;
  while (t < untilMs && Date.now() < deadline) {
    const ms = steps.next().value;
    const r = await within(cdp.send('Runtime.evaluate', { expression: `__demopartyStep(${ms})`, awaitPromise: true, returnByValue: true }));
    t += ms;
    // An evaluation error does not reject. Without this, a page that never got the clock would be sampled in real time and pass.
    if (r.exceptionDetails || r.result.value !== t) throw new Error(`the page clock did not follow (at ${t} ms)`);
    if (t < fromMs) continue;
    const { data } = await within(cdp.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true, clip: { x: 0, y: 0, width: 1280, height: 720, scale: 0.1 } }));
    grids.push(flashGrid(decodePng(Buffer.from(data, 'base64')), t));
  }
  const mid = (fromMs + untilMs) / 2;
  const moved = [false, false];
  for (let k = 1; k < grids.length; k++) if (gridMaxLumDelta(grids[k - 1]!, grids[k]!) > 0) moved[grids[k]!.tMs < mid ? 0 : 1] = true;
  return { grids, complete: t >= untilMs, animated: moved[0]! && moved[1]! };
}
