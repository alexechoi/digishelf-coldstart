"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { isDegraded, labelOf, phaseOf, type FleetVM, type Phase } from "@/lib/fleet-types";
import { VmCard } from "./vm-card";
import s from "./fleet.module.css";

/*
 * A side-on pixel-art lake, one boat per VM. Everything is drawn here in code: a dithered sky and water,
 * pine shores, a jetty for docked VMs, and boats whose rig follows the VM's state. Motion is stepped
 * (12 frames a second) for a pixel feel. Running boats sail with a wake whose speed follows CPU use.
 */

// Monochrome cobalt ramp, light to dark.
const RAMP = ["#fefefe", "#f1f3f9", "#e0e3f2", "#c2c9e6", "#929fd3", "#6b7cc4", "#495eb7", "#263fa9", "#1e3180", "#162358", "#0f1634"];
const RAMP_RGB = RAMP.map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)));
const GREY = { hull: "#9e9e9e", keel: "#4d4d4d", mast: "#c4c4c4", sail: "#e0e0e0", far: "#9e9e9e" };
const RED = "#ff4b3a";
const AMBER = "#ffb020";
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
const FPS = 12;
const PIERS = [0.6, 0.38, 0.84];

function hash(str: string, salt = 0) {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  h ^= h >>> 13;
  h = Math.imul(h, 0x5bd1e995);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** k shrinks every boat as the fleet grows, so hundreds still fit on the water. */
type Geo = { w: number; h: number; P: number; horizon: number; sunX: number; k: number };
const waterY = (g: Geo, d: number) => Math.round(g.horizon + 5 + d * (g.h - g.horizon) * 0.74);
const scaleAt = (d: number) => 0.38 + d * 1.05;

type Boat = {
  key: string;
  x: number;
  d: number;
  dir: 1 | -1;
  phase: Phase;
  changedAt: number;
  lakeX: number;
  lakeD: number;
  bobPhase: number;
};

type Ping = { x: number; d: number; t0: number; color: string };
type Hit = { key: string; x0: number; y0: number; x1: number; y1: number };

/** Static backdrop: sky, glow, water and shores, dithered between ramp steps. */
function paintBackdrop(g: Geo): ImageData {
  const { w, h, horizon, sunX } = g;
  const img = new ImageData(w, h);
  const px = img.data;
  const sunY = horizon - 6;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let lvl: number;
      const dx = (x - sunX) / (w * 0.22);
      if (y < horizon) {
        const t = y / horizon;
        lvl = 8.3 - 4.2 * Math.pow(t, 2.2);
        const dy = (y - sunY) / (horizon * 0.35);
        lvl -= 4.2 * Math.exp(-(dx * dx + dy * dy));
        lvl -= 1.6 * Math.exp(-Math.pow((horizon - y) / 4, 2));
      } else {
        const u = (y - horizon) / (h - horizon);
        lvl = 3 + 3.1 * Math.min(1, u / 0.16);
        lvl -= 2.4 * Math.exp(-dx * dx * 2) * Math.exp(-u * 6);
        const fade = Math.min(1, Math.max(0, (u - 0.74) / 0.26));
        lvl -= 6.2 * fade * fade * (3 - 2 * fade);
      }
      const b = BAYER[(y & 3) * 4 + (x & 3)];
      const idx = Math.max(0, Math.min(RAMP.length - 1, Math.floor(lvl + b)));
      const [r, gg, bb] = RAMP_RGB[idx];
      const o = (y * w + x) * 4;
      px[o] = r;
      px[o + 1] = gg;
      px[o + 2] = bb;
      px[o + 3] = 255;
    }
  }
  return img;
}

/** Pine shores and islets, drawn once onto the backdrop canvas. */
function paintShores(ctx: CanvasRenderingContext2D, g: Geo) {
  const { w, horizon } = g;
  const rand = seeded(42);
  const pine = (cx: number, height: number, width: number, color: string, reflect: string) => {
    for (let r = 0; r < height; r++) {
      const half = Math.max(0, Math.round(((r + 1) / height) * width * 0.5 - (r % 3 === 2 ? 1 : 0)));
      ctx.fillStyle = color;
      ctx.fillRect(cx - half, horizon - height + r, half * 2 + 1, 1);
      // Reflection: flipped and broken into rows.
      if (r % 2 === 0 || r > height * 0.7) {
        ctx.fillStyle = reflect;
        const jitter = r % 4 === 0 ? 1 : 0;
        ctx.fillRect(cx - half + jitter, horizon + (height - r), half * 2 + 1, 1);
      }
    }
  };
  const shore = (x0: number, x1: number, minH: number, maxH: number) => {
    ctx.fillStyle = RAMP[10];
    ctx.fillRect(x0, horizon - 2, x1 - x0, 3);
    for (let x = x0; x < x1; x += 3 + Math.floor(rand() * 3)) {
      const height = Math.round(minH + rand() * (maxH - minH));
      pine(x, height, Math.max(5, Math.round(height * 0.42)), RAMP[10], RAMP[8]);
    }
  };
  shore(-2, Math.round(w * 0.075), 9, 18);
  shore(Math.round(w * 0.875), w + 3, 12, Math.max(20, Math.round(horizon * 0.42)));
  // Distant islets.
  for (const [cx, len, height] of [
    [0.31, 0.07, 5],
    [0.2, 0.025, 3],
    [0.56, 0.04, 4],
  ] as const) {
    const x0 = Math.round(w * (cx - len / 2));
    const n = Math.round(w * len);
    for (let i = 0; i < n; i++) {
      const t = i / n;
      const top = Math.round(height * Math.sin(Math.PI * t) + (i % 3 === 1 ? 1 : 0));
      ctx.fillStyle = RAMP[8];
      ctx.fillRect(x0 + i, horizon - top, 1, top + 1);
      if (i % 2 === 0) {
        ctx.fillStyle = RAMP[6];
        ctx.fillRect(x0 + i, horizon + 1, 1, Math.max(1, top - 1));
      }
    }
  }
}

function fillTri(ctx: CanvasRenderingContext2D, mastX: number, bottomY: number, height: number, width: number, side: 1 | -1, lean: number, torn: boolean) {
  for (let i = 0; i < height; i++) {
    if (torn && (i === Math.floor(height * 0.45) || i === Math.floor(height * 0.75))) continue;
    const rowW = Math.max(1, Math.round((width * (i + 1)) / height));
    const fromDeck = height - i;
    const off = Math.round(fromDeck * lean);
    const y = bottomY - height + i;
    if (side === 1) ctx.fillRect(mastX + 1 + off, y, rowW, 1);
    else ctx.fillRect(mastX - rowW + off, y, rowW, 1);
  }
}

type DrawOpts = { t: number; frame: number; speed: number; degraded: boolean; selected: boolean; hovered: boolean; rigT: number };

/** Draws one boat on the low-res canvas and returns its bounds in low-res pixels. */
function drawBoat(ctx: CanvasRenderingContext2D, b: Boat, g: Geo, o: DrawOpts) {
  const sc = scaleAt(b.d) * g.k;
  const docked = b.phase === "docked";
  const failed = b.phase === "failed";
  const bob = docked || o.t === 0 ? 0 : Math.round(Math.sin(o.t * 1.4 + b.bobPhase) * (sc > 0.9 ? 1 : 0.6));
  const wy = waterY(g, b.d) + bob;
  const cx = Math.round(b.x);
  const hullW = Math.max(5, Math.round(12 * sc));
  const hullH = Math.max(2, Math.round(3 * sc));
  const mastH = Math.max(6, Math.round(14 * sc));
  const dir = b.dir;
  const lean = failed ? 0.22 : 0;

  // Depth decides the palette: far boats are navy silhouettes, near ones carry white sails.
  const far = b.d < 0.3;
  const mid = b.d < 0.55;
  const hull = docked ? GREY.hull : RAMP[10];
  const mast = docked ? GREY.mast : far ? RAMP[9] : RAMP[10];
  const sail = docked ? (far ? GREY.far : GREY.sail) : failed ? RAMP[4] : far ? RAMP[9] : mid ? RAMP[2] : RAMP[0];
  const jib = docked ? GREY.sail : failed ? RAMP[5] : far ? RAMP[8] : mid ? RAMP[3] : RAMP[1];

  const x0 = cx - Math.floor(hullW / 2);
  const deck = wy - hullH;

  // Wake and bow spray for boats under way.
  if (b.phase === "sailing" && o.t !== 0) {
    const len = Math.round((6 + o.speed * 3) * sc);
    const stern = dir === 1 ? x0 - 1 : x0 + hullW;
    for (let k = 0; k < len; k++) {
      const seedv = hash(b.key, k + o.frame * 7);
      if (seedv < 0.25 + k / len / 1.6) continue;
      ctx.fillStyle = k < len / 3 ? RAMP[0] : RAMP[2];
      const spread = Math.floor(k / 5);
      ctx.fillRect(stern - dir * k, wy + 1 + spread, 1, 1);
      if (k % 2 === 0 && spread > 0) ctx.fillRect(stern - dir * k, wy + 1 - Math.min(spread, 1), 1, 1);
    }
    if (o.frame % 2 === 0) {
      ctx.fillStyle = RAMP[0];
      ctx.fillRect(dir === 1 ? x0 + hullW : x0 - 1, wy - 1, 1, 1);
    }
  }

  // Hull: a tapered trapezoid, pointed at the bow.
  for (let r = 0; r < hullH; r++) {
    ctx.fillStyle = docked && r === hullH - 1 ? GREY.keel : hull;
    const inBow = Math.round(((r + 1) / hullH) * 2.4 * sc);
    const inStern = Math.round(((r + 1) / hullH) * 0.9 * sc);
    const left = dir === 1 ? inStern : inBow;
    const right = dir === 1 ? inBow : inStern;
    ctx.fillRect(x0 + left, deck + r, Math.max(1, hullW - left - right), 1);
  }
  // Reflection under the hull.
  ctx.fillStyle = docked ? "#5f6d9e" : RAMP[7];
  for (let r = 0; r < Math.max(1, hullH - 1); r++) if ((r + o.frame) % 2 === 0 || docked) ctx.fillRect(x0 + 1, wy + 1 + r, hullW - 2, 1);

  // Mast.
  const mastX = cx - dir * Math.round(sc);
  ctx.fillStyle = mast;
  for (let i = 1; i <= mastH; i++) ctx.fillRect(mastX + Math.round(i * lean), deck - i, 1, 1);
  const topX = mastX + Math.round(mastH * lean);
  const topY = deck - mastH;

  if (docked) {
    // Sail furled along the boom, under a cover.
    const boom = Math.max(3, Math.round(7 * sc));
    const thick = Math.max(2, Math.round(1.6 * sc));
    const bx = dir === 1 ? mastX - boom : mastX + 1;
    ctx.fillStyle = GREY.sail;
    ctx.fillRect(bx, deck - 1 - thick, boom, thick);
    ctx.fillStyle = GREY.keel;
    ctx.fillRect(bx, deck - 1, boom, 1);
  } else {
    let sailH = Math.max(4, Math.round(12 * sc));
    let jibH = Math.max(3, Math.round(8 * sc));
    if (b.phase === "rigging") {
      // Sails go up in steps, then start over.
      const f = Math.min(1, ((o.rigT % 3) / 2.4));
      const step = Math.round(f * 5) / 5;
      sailH = Math.max(1, Math.round(sailH * step));
      jibH = Math.max(0, Math.round(jibH * Math.max(0, step - 0.4) / 0.6));
    }
    const sailW = Math.max(3, Math.round(7 * sc));
    const jibW = Math.max(2, Math.round(4.5 * sc));
    ctx.fillStyle = sail;
    fillTri(ctx, mastX, deck - 1, sailH, sailW, (dir === 1 ? -1 : 1) as 1 | -1, lean, failed);
    if (jibH > 0) {
      ctx.fillStyle = jib;
      fillTri(ctx, mastX, deck - 1, jibH, jibW, dir, lean, failed);
    }
  }

  if (b.phase === "rigging") {
    // Masthead lantern blinks while the VM boots.
    ctx.fillStyle = o.frame % 6 < 3 ? RAMP[0] : AMBER;
    ctx.fillRect(topX, topY - 1, 1, 1);
  }
  if (failed || o.degraded) {
    // Flag at the masthead, flapping between two frames.
    ctx.fillStyle = failed ? RED : AMBER;
    const fw = Math.max(3, Math.round(4 * sc));
    const fh = Math.max(2, Math.round(2.5 * sc));
    const flap = o.frame % 4 < 2 ? 0 : 1;
    for (let r = 0; r < fh; r++) {
      const rowW = fw - (r === fh - 1 ? flap : 0) - (r === 0 ? 1 - flap : 0);
      ctx.fillRect(topX + 1, topY + r, Math.max(1, rowW), 1);
    }
    ctx.fillStyle = mast;
    ctx.fillRect(topX, topY - 1, 1, 2);
  }

  if (o.selected || o.hovered) {
    ctx.fillStyle = o.selected ? RAMP[0] : RAMP[2];
    const y = wy + hullH + 2;
    for (let x = x0 - 1; x <= x0 + hullW; x += 2) ctx.fillRect(x, y, 1, 1);
  }

  return { x0: Math.min(x0, mastX - 8 * sc) - 2, y0: topY - 3, x1: Math.max(x0 + hullW, mastX + 8 * sc) + 2, y1: wy + 3 };
}

function drawPier(ctx: CanvasRenderingContext2D, g: Geo, d: number, length: number) {
  const y = waterY(g, d) - Math.round(3 * scaleAt(d));
  const post = Math.max(4, Math.round(7 * scaleAt(d)));
  ctx.fillStyle = RAMP[9];
  ctx.fillRect(0, y, length, Math.max(1, Math.round(scaleAt(d))));
  ctx.fillStyle = RAMP[10];
  ctx.fillRect(0, y + Math.max(1, Math.round(scaleAt(d))), length, 1);
  for (let x = 2; x < length; x += post) {
    ctx.fillStyle = RAMP[10];
    ctx.fillRect(x, y + 1, 1, Math.round(4 * scaleAt(d)));
    ctx.fillStyle = RAMP[7];
    ctx.fillRect(x, y + 1 + Math.round(4 * scaleAt(d)), 1, Math.round(2 * scaleAt(d)));
  }
}

type Scene = {
  geo: Geo;
  backdrop: HTMLCanvasElement;
  clouds: { x: number; y: number; len: number; speed: number; tone: number }[];
  ripples: { x: number; y: number; len: number; tone: number; seed: number }[];
};

function buildScene(W: number, H: number): Scene {
  const P = W < 720 ? 2 : 3;
  const w = Math.ceil(W / P);
  const h = Math.ceil(H / P);
  const geo: Geo = { w, h, P, horizon: Math.round(h * 0.47), sunX: Math.round(w * 0.79), k: 1 };
  const backdrop = document.createElement("canvas");
  backdrop.width = w;
  backdrop.height = h;
  const bctx = backdrop.getContext("2d")!;
  bctx.putImageData(paintBackdrop(geo), 0, 0);
  paintShores(bctx, geo);
  const rand = seeded(7);
  const clouds = Array.from({ length: Math.round(w / 22) }, () => {
    const right = rand() < 0.7;
    return {
      x: (right ? 0.45 + rand() * 0.55 : rand()) * w,
      y: Math.round(geo.horizon * (0.42 + rand() * 0.5)),
      len: Math.round(6 + rand() * w * 0.07),
      speed: 0.6 + rand() * 1.4,
      tone: rand() < 0.4 ? 2 : rand() < 0.7 ? 3 : 4,
    };
  });
  const ripples = Array.from({ length: Math.round(w * 0.9) }, () => {
    const u = Math.pow(rand(), 0.8);
    const y = Math.round(geo.horizon + 3 + u * (h - geo.horizon) * 0.8);
    return { x: rand() * w, y, len: Math.max(2, Math.round(2 + u * 9 * rand())), tone: rand() < 0.5 ? 4 : rand() < 0.6 ? 3 : 7, seed: rand() };
  });
  return { geo, backdrop, clouds, ripples };
}

/** Where each docked VM moors: slots along up to three jetties. */
function dockSlots(geo: Geo, docked: string[]) {
  const slots = new Map<string, { x: number; d: number }>();
  let i = 0;
  const lengths: number[] = [];
  for (const pd of PIERS) {
    const spacing = Math.round((docked.length <= 6 ? 44 : 17) * scaleAt(pd) * geo.k);
    const maxLen = Math.round(geo.w * 0.36);
    const cap = Math.max(1, Math.floor((maxLen - 10) / spacing));
    const here = docked.slice(i, i + cap);
    here.forEach((k, j) => slots.set(k, { x: 10 + j * spacing + spacing / 2, d: Math.min(1, pd + 0.06) }));
    lengths.push(here.length ? Math.min(maxLen, 14 + here.length * spacing) : 0);
    i += here.length;
    if (i >= docked.length) break;
  }
  // More docked VMs than jetty room: they ride at anchor near the shore.
  docked.slice(i).forEach((k) => slots.set(k, { x: geo.w * (0.04 + hash(k, 3) * 0.3), d: 0.25 + hash(k, 4) * 0.7 }));
  if (!lengths.length || !lengths[0]) lengths[0] = Math.round(geo.w * 0.12);
  return { slots, lengths };
}

export function Harbor({ vms, now, demo }: { vms: FleetVM[]; now: number; demo: boolean }) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const boats = useRef(new Map<string, Boat>());
  const pings = useRef<Ping[]>([]);
  const hits = useRef<Hit[]>([]);
  const vmsRef = useRef(vms);
  const [hover, setHover] = useState<{ key: string; x: number; y: number } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const hoverRef = useRef<string | null>(null);
  const selectedRef = useRef<string | null>(null);
  const seeded0 = useRef(false);

  useEffect(() => {
    vmsRef.current = vms;
  }, [vms]);
  useEffect(() => {
    selectedRef.current = selected;
  }, [selected]);
  useEffect(() => {
    hoverRef.current = hover?.key ?? null;
  }, [hover]);

  useEffect(() => {
    const el = canvas.current;
    const box = wrap.current;
    if (!el || !box) return;
    const ctx = el.getContext("2d")!;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let scene: Scene | null = null;
    let low: HTMLCanvasElement | null = null;
    let raf = 0;
    let last = performance.now();
    let acc = 0;
    let clock = 0;
    let frame = 0;
    let W = 0;
    let H = 0;
    let dpr = 1;
    const fontFamily = getComputedStyle(el).fontFamily || "monospace";

    const resize = () => {
      W = box.clientWidth;
      H = Math.round(Math.min(640, Math.max(360, W * 0.5)));
      dpr = Math.min(2, window.devicePixelRatio || 1);
      el.width = Math.round(W * dpr);
      el.height = Math.round(H * dpr);
      el.style.height = `${H}px`;
      scene = buildScene(W, H);
      low = document.createElement("canvas");
      low.width = scene.geo.w;
      low.height = scene.geo.h;
      // Re-anchor boats to the new geometry.
      for (const b of boats.current.values()) {
        b.lakeX = (0.12 + hash(b.key, 1) * 0.76) * scene.geo.w;
        b.x = Math.min(b.x, scene.geo.w + 10);
      }
    };
    resize();
    const ro = new ResizeObserver(() => resize());
    ro.observe(box);

    const sync = (geo: Geo, t: number) => {
      const list = vmsRef.current;
      const map = boats.current;
      geo.k = Math.max(0.5, Math.min(1, Math.sqrt(40 / Math.max(1, list.length)))) * Math.max(0.75, Math.min(1, geo.w / 380));
      const seen = new Set<string>();
      const dockedKeys = list.filter((v) => phaseOf(v) === "docked").map((v) => v.key);
      const { slots, lengths } = dockSlots(geo, dockedKeys);
      for (const v of list) {
        seen.add(v.key);
        const phase = phaseOf(v);
        let b = map.get(v.key);
        const lakeX = (0.12 + hash(v.key, 1) * 0.76) * geo.w;
        const lakeD = 0.1 + hash(v.key, 2) * 0.84;
        if (!b) {
          const slot = slots.get(v.key);
          const first = !seeded0.current;
          b = {
            key: v.key,
            x: phase === "docked" && slot ? slot.x : first ? lakeX : geo.w + 12,
            d: phase === "docked" && slot ? slot.d : lakeD,
            dir: hash(v.key, 5) < 0.5 ? 1 : -1,
            phase,
            changedAt: first ? -10 : t,
            lakeX,
            lakeD,
            bobPhase: hash(v.key, 6) * Math.PI * 2,
          };
          if (!first) {
            b.dir = -1;
            pings.current.push({ x: b.x, d: b.d, t0: t, color: RAMP[0] });
          }
          map.set(v.key, b);
        } else if (b.phase !== phase) {
          pings.current.push({ x: b.x, d: b.d, t0: t, color: phase === "failed" ? RED : RAMP[0] });
          b.phase = phase;
          b.changedAt = t;
        }
      }
      for (const k of [...map.keys()]) if (!seen.has(k)) map.delete(k);
      if (list.length) seeded0.current = true;
      return { slots, lengths };
    };

    const render = (dt: number) => {
      if (!scene || !low) return;
      const { geo } = scene;
      const lctx = low.getContext("2d")!;
      const t = reduce ? 0 : clock;
      lctx.drawImage(scene.backdrop, 0, 0);

      // Clouds drift; ripples shimmer.
      for (const c of scene.clouds) {
        if (!reduce) c.x += c.speed * dt;
        if (c.x > geo.w + c.len) c.x = -c.len;
        lctx.fillStyle = RAMP[c.tone];
        lctx.fillRect(Math.round(c.x), c.y, c.len, 1);
        lctx.fillRect(Math.round(c.x + c.len * 0.2), c.y - 1, Math.round(c.len * 0.5), 1);
      }
      for (const r of scene.ripples) {
        const on = Math.floor(t * 1.5 + r.seed * 9) % 4 !== 0;
        if (!on) continue;
        lctx.fillStyle = RAMP[r.tone];
        const drift = Math.floor((t * 0.8 + r.seed * 5) % 3) - 1;
        lctx.fillRect(Math.round(r.x) + drift, r.y, r.len, 1);
      }
      // Sun and its broken reflection.
      lctx.fillStyle = RAMP[0];
      const sy = geo.horizon - 7;
      lctx.fillRect(geo.sunX - 2, sy - 3, 5, 7);
      lctx.fillRect(geo.sunX - 3, sy - 2, 7, 5);
      const rr = seeded(frame);
      for (let y = geo.horizon + 2; y < geo.horizon + (geo.h - geo.horizon) * 0.7; y += 2) {
        if (rr() < 0.35) continue;
        const half = Math.round(1 + rr() * (2 + (y - geo.horizon) * 0.08));
        lctx.fillStyle = rr() < 0.6 ? RAMP[0] : RAMP[2];
        lctx.fillRect(geo.sunX - half + Math.round((rr() - 0.5) * 3), y, half * 2, 1);
      }

      const { slots, lengths } = sync(geo, clock);
      lengths.forEach((len, i) => len && drawPier(lctx, geo, PIERS[i], len));

      const list = vmsRef.current;
      const byKey = new Map(list.map((v) => [v.key, v]));
      // Move boats toward where their state puts them.
      for (const b of boats.current.values()) {
        const v = byKey.get(b.key);
        if (!v) continue;
        const cpu = v.activity?.cpuPercent ?? 0;
        const speed = 1.2 + Math.min(4, cpu / 12);
        const slot = slots.get(b.key);
        const target = b.phase === "docked" && slot ? slot : { x: b.lakeX, d: b.lakeD };
        const move = 18 * dt;
        if (b.phase === "sailing") {
          b.d += Math.sign(b.lakeD - b.d) * Math.min(Math.abs(b.lakeD - b.d), 0.12 * dt);
          if (!reduce) b.x += b.dir * speed * scaleAt(b.d) * dt * 2.2;
          if (b.x > geo.w + 14) b.x = -14;
          if (b.x < -14) b.x = geo.w + 14;
        } else {
          const dx = target.x - b.x;
          if (Math.abs(dx) > 0.5) {
            b.dir = dx > 0 ? 1 : -1;
            b.x += Math.sign(dx) * Math.min(Math.abs(dx), move);
          } else if (b.phase === "docked") b.dir = 1;
          b.d += Math.sign(target.d - b.d) * Math.min(Math.abs(target.d - b.d), 0.15 * dt);
        }
      }

      const order = [...boats.current.values()].sort((a, b) => a.d - b.d);
      const newHits: Hit[] = [];
      const labels: { b: Boat; v: FleetVM; x: number; y: number }[] = [];
      const many = list.length > 24;
      for (const b of order) {
        const v = byKey.get(b.key);
        if (!v) continue;
        const cpu = v.activity?.cpuPercent ?? 0;
        const isSel = selectedRef.current === b.key;
        const isHov = hoverRef.current === b.key;
        const r = drawBoat(lctx, b, geo, {
          t,
          frame,
          speed: 1 + Math.min(4, cpu / 12),
          degraded: isDegraded(v),
          selected: isSel,
          hovered: isHov,
          rigT: clock - b.changedAt + hash(b.key, 9) * 3,
        });
        newHits.push({ key: b.key, x0: r.x0 * geo.P, y0: r.y0 * geo.P, x1: r.x1 * geo.P, y1: r.y1 * geo.P });
        if (isSel || isHov || !(v.synthetic && many)) labels.push({ b, v, x: Math.round(b.x) * geo.P, y: r.y0 * geo.P });
      }
      hits.current = newHits;

      // Rings where a boat changed state.
      pings.current = pings.current.filter((p) => clock - p.t0 < 1.6);
      for (const p of pings.current) {
        const k = (clock - p.t0) / 1.6;
        const rad = Math.round(4 + k * 18 * scaleAt(p.d));
        const cy = waterY(geo, p.d);
        lctx.fillStyle = p.color;
        for (let a = 0; a < 40; a++) {
          if ((a + frame) % 3 === 0) continue;
          const th = (a / 40) * Math.PI * 2;
          lctx.fillRect(Math.round(p.x + Math.cos(th) * rad), Math.round(cy + Math.sin(th) * rad * 0.3), 1, 1);
        }
      }

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(low, 0, 0, geo.w * geo.P * dpr, geo.h * geo.P * dpr);

      // Labels at full resolution.
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.font = `600 11px ${fontFamily}`;
      ctx.textBaseline = "middle";
      ctx.textAlign = "center";
      const rank = (l: (typeof labels)[number]) =>
        selectedRef.current === l.b.key ? 0 : hoverRef.current === l.b.key ? 1 : l.v.synthetic ? 3 + (l.b.phase === "docked" ? 1 : 0) : 2;
      labels.sort((a, b) => rank(a) - rank(b) || b.b.d - a.b.d);
      const placed: { x0: number; y0: number; x1: number; y1: number }[] = [];
      for (const l of labels) {
        const { b, v } = l;
        const text = v.synthetic ? `demo · ${v.name.replace(/^demo-/, "")}` : labelOf(v);
        const tw = Math.ceil(ctx.measureText(text).width) + 10;
        const x = Math.max(tw / 2 + 4, Math.min(W - tw / 2 - 4, l.x));
        let ly = -1;
        for (const off of [0, -19, -38]) {
          const cy = Math.max(12, l.y - 10 + off);
          const r = { x0: x - tw / 2 - 2, y0: cy - 9, x1: x + tw / 2 + 2, y1: cy + 9 };
          if (!placed.some((p) => r.x0 < p.x1 && r.x1 > p.x0 && r.y0 < p.y1 && r.y1 > p.y0)) {
            ly = cy;
            placed.push(r);
            break;
          }
        }
        if (ly < 0) {
          if (rank(l) > 1) continue;
          ly = Math.max(12, l.y - 10);
        }
        if (Math.abs(ly - (l.y - 10)) > 2) {
          // Leader line from a displaced label down to its masthead.
          ctx.fillStyle = "rgba(254,254,254,0.55)";
          ctx.fillRect(Math.round(l.x), Math.min(ly, l.y) + 8, 1, Math.max(0, Math.abs(l.y - ly) - 8));
        }
        const isSel = selectedRef.current === b.key;
        ctx.fillStyle =
          b.phase === "failed" ? "rgba(180,35,24,0.92)" : b.phase === "docked" ? "rgba(77,77,77,0.85)" : isSel ? "#263fa9" : v.synthetic ? "rgba(254,254,254,0.78)" : "rgba(15,22,52,0.82)";
        ctx.fillRect(Math.round(x - tw / 2), ly - 8, tw, 16);
        if (isSel) {
          ctx.strokeStyle = "#fefefe";
          ctx.strokeRect(Math.round(x - tw / 2) + 0.5, ly - 7.5, tw - 1, 15);
        }
        ctx.fillStyle = v.synthetic && b.phase !== "failed" && b.phase !== "docked" && !isSel ? "#162358" : "#fefefe";
        ctx.fillText(text, x, ly + 0.5);
      }
    };

    const loop = (nowMs: number) => {
      const dt = Math.min(0.25, (nowMs - last) / 1000);
      last = nowMs;
      acc += dt;
      const step = 1 / FPS;
      if (acc >= step) {
        const used = acc;
        acc = 0;
        clock += used;
        frame++;
        render(used);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);

  const pick = (e: React.MouseEvent) => {
    const rect = canvas.current!.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const list = hits.current;
    for (let i = list.length - 1; i >= 0; i--) {
      const h = list[i];
      if (x >= h.x0 - 4 && x <= h.x1 + 4 && y >= h.y0 - 4 && y <= h.y1 + 4) return { key: h.key, x, y };
    }
    return null;
  };

  const byKey = useMemo(() => new Map(vms.map((v) => [v.key, v])), [vms]);
  const hovered = hover ? byKey.get(hover.key) : undefined;
  const chosen = selected ? byKey.get(selected) : undefined;
  const counts = useMemo(() => {
    const c = { sailing: 0, rigging: 0, docked: 0, failed: 0 };
    for (const v of vms) c[phaseOf(v)]++;
    return c;
  }, [vms]);

  return (
    <div className={s.harborWrap}>
      <div
        ref={wrap}
        className={s.harbor}
        role="img"
        aria-label={`Harbor: ${vms.length} VMs. ${counts.sailing} under way, ${counts.rigging} rigging up, ${counts.docked} docked, ${counts.failed} flagged.`}
      >
        <canvas
          ref={canvas}
          className={s.canvas}
          style={{ cursor: hovered ? "pointer" : "default" }}
          onMouseMove={(e) => setHover(pick(e))}
          onMouseLeave={() => setHover(null)}
          onClick={(e) => setSelected(pick(e)?.key ?? null)}
        />
        <div className={s.harborStats}>
          <span>
            <b>{vms.length}</b> {vms.length === 1 ? "VM" : "VMs"}
          </span>
          <span>
            <i className={`${s.dot} ${s.dotRun}`} />
            {counts.sailing} under way
          </span>
          <span>
            <i className={`${s.dot} ${s.dotBoot}`} />
            {counts.rigging} rigging
          </span>
          <span>
            <i className={`${s.dot} ${s.dotStop}`} />
            {counts.docked} docked
          </span>
          <span>
            <i className={`${s.dot} ${s.dotFail}`} />
            {counts.failed} flagged
          </span>
        </div>
        {!vms.length ? (
          <div className={s.emptyWater}>
            <p>No VMs on the water yet.</p>
            <p className={s.mutedMono}>When a DigiSelf launches, its Boat VM sails in here.</p>
          </div>
        ) : null}
        {vms.length && !counts.sailing && !counts.rigging && !counts.failed ? (
          <div className={s.calm}>Nothing under way right now. Stopped VMs wait at the jetty and sail out when Boat resumes them.</div>
        ) : null}
        {hovered && hover ? (
          <div className={s.tooltip} style={{ left: hover.x, top: hover.y }}>
            <VmCard vm={hovered} now={now} compact />
          </div>
        ) : null}
      </div>
      <div className={s.legend}>
        <span>Running boats sail; the busier the VM, the faster they go. Booting boats raise their sails. Stopped VMs tie up at the jetty. A red flag marks a failure; amber, degraded health.</span>
        {demo ? null : <span>Click a boat for details.</span>}
      </div>
      {chosen ? (
        <div className={s.pinned}>
          <VmCard vm={chosen} now={now} onClose={() => setSelected(null)} />
        </div>
      ) : null}
    </div>
  );
}
