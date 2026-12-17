import assert from "node:assert/strict";
import { test } from "node:test";
import {
  camera,
  frameCenter,
  HOLD,
  MIN_WIDE,
  PAN,
  PAN_MAX,
  panTime,
  shots,
  ZOOM_IN,
  ZOOM_OUT,
  type Focus,
} from "../src/camera.ts";

const FRAME = 1 / 30;
/** Most the zoom may change in a frame. The steepest frame of the ease, on the
 *  0.88s zoom in, is about 0.12; a cut between shots is several times that. */
const EPSILON = 0.15;
/** Most the focus may move in a frame, as a share of the distance it travels.
 *  The shortest pan (PAN, 0.5s) moves about 0.21 of it on its steepest frame. */
const PAN_STEP = 0.25;

/** camera() every frame from before the first shot zooms in to after the last zooms out. */
function sample(groups: Focus[][]) {
  const from = groups[0][0].t - ZOOM_IN - 0.5;
  const to = groups.at(-1)!.at(-1)!.t + HOLD + ZOOM_OUT + 0.5;
  const frames = [];
  for (let t = from; t <= to; t += FRAME) frames.push({ t, ...camera(t, groups) });
  return frames;
}

function maxStep(values: number[]) {
  return Math.max(...values.slice(1).map((v, i) => Math.abs(v - values[i])));
}

test("points 3.1s apart share one shot, held all the way through", () => {
  const groups = shots([
    { t: 0, x: 100, y: 100 },
    { t: 3.1, x: 900, y: 500 },
    { t: 6.2, x: 300, y: 700 },
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].length, 3);

  const frames = sample(groups);
  assert.ok(maxStep(frames.map((f) => f.amount)) <= EPSILON);
  for (const f of frames.filter((f) => f.t >= 0 && f.t <= 6.2)) assert.equal(f.amount, 1, `t=${f.t}`);
});

test("points far enough apart rest wide between shots", () => {
  const groups = shots([
    { t: 0, x: 100, y: 100 },
    { t: 4.5, x: 900, y: 500 },
  ]);
  assert.equal(groups.length, 2);

  const frames = sample(groups);
  assert.ok(maxStep(frames.map((f) => f.amount)) <= EPSILON);
  const wide = frames.filter((f) => f.t > 0 && f.t < 4.5 && f.amount === 0);
  assert.ok(wide.length * FRAME >= MIN_WIDE - FRAME, `wide for ${wide.length * FRAME}s`);
});

test("overlapping shots blend instead of jumping", () => {
  // shots() won't build these, but camera() mustn't cut between them if it's handed them.
  const groups = [[{ t: 0, x: 100, y: 100 }], [{ t: 2.5, x: 1500, y: 800 }]];
  const frames = sample(groups);
  assert.ok(maxStep(frames.map((f) => f.amount)) <= EPSILON);
  // Weighted by zoom, so it moves no faster than a pan would.
  const zoomed = frames.filter((f) => f.focus);
  assert.ok(maxStep(zoomed.map((f) => f.focus!.x)) <= 1400 * PAN_STEP);
});

test("a long pan inside a shot eases from the cursor's lead to the point", () => {
  const groups = shots([
    { t: 0, x: 100, y: 100 },
    { t: 3.5, x: 900, y: 100, lead: 2.6 },
  ]);
  assert.equal(groups.length, 1);

  const xs = sample(groups)
    .filter((f) => f.t >= 0 && f.t <= 3.5)
    .map((f) => ({ t: f.t, x: f.focus!.x }));
  // Holds on the first point until the cursor sets off.
  for (const f of xs.filter((f) => f.t < 2.6)) assert.equal(f.x, 100);
  // Then pans the whole way without stopping or turning back.
  const arrive = 2.6 + panTime(800);
  const pan = xs.filter((f) => f.t > 2.6 + FRAME && f.t < arrive - FRAME);
  for (let i = 1; i < pan.length; i++) assert.ok(pan[i].x > pan[i - 1].x, `stalled at t=${pan[i].t}`);
  assert.ok(maxStep(xs.map((f) => f.x)) <= 800 * PAN_STEP);
  // And arrives before the click.
  for (const f of xs.filter((f) => f.t >= arrive)) assert.equal(f.x, 900);
});

test("a longer pan takes longer, within PAN and PAN_MAX", () => {
  assert.equal(panTime(0), PAN);
  assert.ok(panTime(300) < panTime(900));
  assert.equal(panTime(5000), PAN_MAX);
});

test("a diagonal pan toward the frame's edge moves both axes together", () => {
  // The second point's y is past where the camera can center at full zoom.
  const bound = (p: { x: number; y: number }) => ({ x: p.x, y: Math.min(p.y, 540) });
  const groups = shots([
    { t: 0, x: 500, y: 500 },
    { t: 2.5, x: 1070, y: 750, lead: 1.5 },
  ]);
  const frames: { x: number; y: number }[] = [];
  for (let t = 1.5; t <= 2.5; t += FRAME) frames.push(camera(t, groups, bound).focus!);
  const end = frames.at(-1)!;
  assert.equal(end.y, 540);
  // Each frame is the same share of the way on x as on y: a straight line.
  for (const f of frames) {
    const px: number = (f.x - 500) / (end.x - 500);
    const py: number = (f.y - 500) / (end.y - 500);
    assert.ok(Math.abs(px - py) < 1e-9, `x at ${px.toFixed(3)}, y at ${py.toFixed(3)}`);
  }
});

test("zooming in toward a point near the edge never shows past it, and goes straight", () => {
  const canvas = { width: 1920, height: 1080 };
  const zoom = 1.6;
  // Bounded for full zoom: in the corner of where the camera can center.
  const focus = { x: canvas.width / (2 * zoom), y: canvas.height - canvas.height / (2 * zoom) };
  for (let a = 0; a <= 1; a += 0.01) {
    const z = 1 + (zoom - 1) * a;
    const c = frameCenter(a, focus, canvas);
    const half = { x: canvas.width / (2 * z), y: canvas.height / (2 * z) };
    assert.ok(c.x >= half.x - 1e-9 && c.x <= canvas.width - half.x + 1e-9, `x past the edge at ${a}`);
    assert.ok(c.y >= half.y - 1e-9 && c.y <= canvas.height - half.y + 1e-9, `y past the edge at ${a}`);
    // Each axis the same share of the way: a straight line.
    const px = (c.x - canvas.width / 2) / (focus.x - canvas.width / 2);
    const py = (c.y - canvas.height / 2) / (focus.y - canvas.height / 2);
    assert.ok(Math.abs(px - py) < 1e-9, `bent at ${a}`);
  }
});
