"use client";

import * as React from "react";
import { ArrowUp, ArrowUpRight, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";

type Point = { label: string; value: number };
type Summary = {
  label: string;
  value: React.ReactNode;
  note?: React.ReactNode;
  icon?: React.ReactNode;
};

/** The supplied SVG bento, with optional cards for apps that only have aggregate data. */
export type AnalyticsBentoProps = React.ComponentProps<"div"> & {
  currency?: string;
  precision?: number;
  revenue: {
    label: string;
    value: number;
    delta?: string;
    note?: React.ReactNode;
    caption?: string;
    series: Point[];
  };
  summary?: Summary[];
  sessions?: {
    label: string;
    value: number;
    delta: string;
    note?: React.ReactNode;
    /** First series is current; subsequent series are prior periods. */
    desktop: number[][];
    mobile: number[][];
    labels?: {
      desktop: string;
      mobile: string;
      prior: string;
      current: string;
    };
  };
  categories?: {
    title: string;
    groups: {
      id: string;
      name: string;
      color: string;
      ink?: "dark" | "light";
    }[];
    periods: { label: string; total: number; delta: string; compare: string }[];
    items: { name: string; group: string; values: number[] }[];
    table?: { columns: string[]; rows: { label: string; values: string[] }[] };
  };
  seasonality?: {
    title: string;
    axis?: string[];
    years: {
      label: string;
      values: number[];
      stats: { label: string; value: number; delta: string; note: string }[];
      rows: { label: string; value: string }[];
    }[];
  };
  colors?: {
    revenue?: [string, string];
    desktop?: [string, string];
    mobile?: [string, string];
    radar?: string;
  };
  fontFamily?: string;
  monoFamily?: string;
  credit?: boolean;
};

const fmt = (n: number, precision = 0) =>
  n.toLocaleString("en-US", {
    minimumFractionDigits: precision,
    maximumFractionDigits: precision,
  });
const ease = (t: number) => 1 - Math.pow(1 - t, 3);
const reducedQuery = "(prefers-reduced-motion: reduce)";
function subscribeMotion(onChange: () => void) {
  const media = window.matchMedia(reducedQuery);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}
function useReducedMotion() {
  return React.useSyncExternalStore(
    subscribeMotion,
    () => window.matchMedia(reducedQuery).matches,
    () => true,
  );
}
function useSize() {
  const ref = React.useRef<HTMLDivElement>(null);
  const [size, setSize] = React.useState({ w: 0, h: 0 });
  React.useEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(([entry]) => {
      const w = Math.round(entry.contentRect.width),
        h = Math.round(entry.contentRect.height);
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return [ref, size] as const;
}

/** Catmull-Rom points converted to cubic Beziers. */
function smooth(points: [number, number][]) {
  if (!points.length) return "";
  const get = (i: number) =>
    points[Math.max(0, Math.min(points.length - 1, i))];
  let d = `M${points[0][0]},${points[0][1]}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = get(i - 1),
      p1 = get(i),
      p2 = get(i + 1),
      p3 = get(i + 2),
      k = 0.18;
    d += `C${p1[0] + (p2[0] - p0[0]) * k},${p1[1] + (p2[1] - p0[1]) * k} ${p2[0] - (p3[0] - p1[0]) * k},${p2[1] - (p3[1] - p1[1]) * k} ${p2[0]},${p2[1]}`;
  }
  return d;
}

function CountUp({
  value,
  prefix = "",
  duration = 1100,
  precision = 0,
}: {
  value: number;
  prefix?: string;
  duration?: number;
  precision?: number;
}) {
  const ref = React.useRef<HTMLSpanElement>(null);
  const from = React.useRef(value);
  const reduce = useReducedMotion();
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (reduce || from.current === value) {
      el.textContent = prefix + fmt(value, precision);
      from.current = value;
      return;
    }
    const a = from.current,
      t0 = performance.now();
    let raf = 0;
    const frame = (now: number) => {
      const t = Math.min(1, (now - t0) / duration),
        v = a + (value - a) * ease(t);
      el.textContent = prefix + fmt(v, precision);
      from.current = v;
      if (t < 1) raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [value, prefix, duration, precision, reduce]);
  return (
    <span ref={ref}>
      {prefix}
      {fmt(value, precision)}
    </span>
  );
}

type Tip = {
  title: string;
  rows: { label: string; value: string; color?: string }[];
};
type TipApi = {
  show: (x: number, y: number, tip: Tip) => void;
  hide: () => void;
};
type TipRef = React.RefObject<TipApi | null>;
function Tooltip({ mono, apiRef }: { mono: string; apiRef: TipRef }) {
  const [tip, setTip] = React.useState<(Tip & { x: number; y: number }) | null>(
    null,
  );
  const box = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    apiRef.current = {
      show: (x, y, next) => setTip({ ...next, x, y }),
      hide: () => setTip(null),
    };
    return () => {
      apiRef.current = null;
    };
  }, [apiRef]);
  React.useLayoutEffect(() => {
    if (!tip || !box.current) return;
    const rect = box.current.getBoundingClientRect();
    const l = Math.max(
      8,
      Math.min(tip.x + 14, window.innerWidth - rect.width - 8),
    );
    const t = Math.max(
      8,
      Math.min(tip.y - rect.height - 12, window.innerHeight - rect.height - 8),
    );
    box.current.style.left = `${l}px`;
    box.current.style.top = `${t}px`;
  }, [tip]);
  return (
    <div
      ref={box}
      role="tooltip"
      hidden={!tip}
      className="pointer-events-none fixed z-50 max-w-[calc(100vw-16px)] rounded-xl border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-sm"
    >
      {tip && (
        <>
          <div className="mb-1 text-muted-foreground">{tip.title}</div>
          {tip.rows.map((row) => (
            <div
              key={row.label}
              className="flex items-center justify-between gap-3"
            >
              <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                {row.color && (
                  <i
                    className="size-2 rounded-sm"
                    style={{ background: row.color }}
                  />
                )}
                {row.label}
              </span>
              <b
                className="font-medium tabular-nums"
                style={{ fontFamily: mono }}
              >
                {row.value}
              </b>
            </div>
          ))}
        </>
      )}
    </div>
  );
}
const Delta = ({ children }: { children?: React.ReactNode }) =>
  children ? (
    <span className="inline-flex items-center gap-1 text-xs font-medium text-success">
      <ArrowUp className="size-3" aria-hidden="true" />
      {children}
    </span>
  ) : null;
const Card = ({ className, ...props }: React.ComponentProps<"section">) => (
  <section
    className={cn(
      "relative min-w-0 overflow-hidden rounded-[20px] border border-border bg-card p-5 text-card-foreground sm:p-6",
      className,
    )}
    {...props}
  />
);

function Segmented({
  items,
  value,
  onChange,
  label,
}: {
  items: string[];
  value: number;
  onChange: (i: number) => void;
  label: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="inline-flex rounded-lg bg-muted p-0.5"
    >
      {items.map((item, i) => (
        <button
          key={item}
          type="button"
          aria-pressed={i === value}
          onClick={() => onChange(i)}
          className={cn(
            "rounded-md px-3 py-1 text-xs font-medium text-muted-foreground transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
            i === value && "bg-background text-foreground shadow-sm",
          )}
        >
          {item}
        </button>
      ))}
    </div>
  );
}

function RevenueChart({
  series,
  caption,
  prefix,
  colors,
  mono,
  tip,
}: {
  series: Point[];
  caption?: string;
  prefix: string;
  colors: [string, string];
  mono: string;
  tip: TipRef;
}) {
  const [ref, { w: W, h: H }] = useSize();
  const [hover, setHover] = React.useState<number | null>(null);
  const id = React.useId().replace(/:/g, "");
  const vals = series.map((point) => point.value);
  const lo = Math.min(...vals, 0),
    hi = Math.max(...vals, 1),
    span = hi - lo || 1;
  const Y = (v: number) => 30 + (1 - (v - lo) / span) * Math.max(0, H - 48);
  const points = vals.map(
    (v, i) =>
      [14 + (i / Math.max(1, vals.length - 1)) * Math.max(0, W - 54), Y(v)] as [
        number,
        number,
      ],
  );
  const d = smooth(points),
    last = points.at(-1);
  const move = (e: React.PointerEvent<SVGRectElement>) => {
    if (!points.length) return;
    const rect = e.currentTarget.ownerSVGElement!.getBoundingClientRect();
    const i = Math.max(
      0,
      Math.min(
        vals.length - 1,
        Math.round(
          ((e.clientX - rect.left - 14) / Math.max(1, W - 54)) *
            (vals.length - 1),
        ),
      ),
    );
    setHover(i);
    tip.current?.show(rect.left + points[i][0], rect.top + points[i][1], {
      title: series[i].label,
      rows: [
        { label: "Revenue", value: prefix + fmt(vals[i], 2), color: colors[1] },
      ],
    });
  };
  return (
    <div
      ref={ref}
      className="relative min-h-[140px] min-w-0 flex-1 overflow-hidden rounded-xl bg-muted/40"
    >
      {caption && (
        <div className="absolute left-3 top-2 text-[11px] text-muted-foreground">
          {caption}
        </div>
      )}
      {W > 0 && last && (
        <svg
          width={W}
          height={H}
          role="img"
          aria-label={`${caption ?? "Revenue"}: ${series.map((point) => `${point.label}: ${prefix}${fmt(point.value, 2)}`).join(", ")}`}
        >
          <defs>
            <linearGradient id={`${id}l`}>
              <stop offset="0" stopColor={colors[0]} />
              <stop offset="1" stopColor={colors[1]} />
            </linearGradient>
            <linearGradient id={`${id}a`} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor={colors[1]} stopOpacity=".15" />
              <stop offset="1" stopColor={colors[1]} stopOpacity="0" />
            </linearGradient>
          </defs>
          {[0, 0.5, 1].map((k) => (
            <g key={k}>
              <line
                x1="0"
                x2={W}
                y1={Y(lo + span * k)}
                y2={Y(lo + span * k)}
                className="stroke-border"
              />
              <text
                x={W - 8}
                y={Y(lo + span * k) - 5}
                textAnchor="end"
                fontSize="10"
                className="fill-muted-foreground"
                style={{ fontFamily: mono }}
              >
                {fmt((lo + span * k) / 1000, 1)}K
              </text>
            </g>
          ))}
          <path
            d={`${d}L${last[0]},${H}L${points[0][0]},${H}Z`}
            fill={`url(#${id}a)`}
          />
          <path
            d={d}
            fill="none"
            stroke={`url(#${id}l)`}
            strokeWidth="2.5"
            strokeLinecap="round"
          />
          <circle
            cx={last[0]}
            cy={last[1]}
            r="4"
            fill={colors[1]}
            className="stroke-card"
            strokeWidth="2"
          />
          {hover !== null && points[hover] && (
            <>
              <line
                x1={points[hover][0]}
                x2={points[hover][0]}
                y1="0"
                y2={H}
                className="stroke-muted-foreground/40"
              />
              <circle
                cx={points[hover][0]}
                cy={points[hover][1]}
                r="4"
                fill={colors[1]}
              />
            </>
          )}
          <rect
            width={W}
            height={H}
            fill="transparent"
            onPointerMove={move}
            onPointerLeave={() => {
              setHover(null);
              tip.current?.hide();
            }}
          />
        </svg>
      )}
    </div>
  );
}

function SessionsChart({
  desktop,
  mobile,
  labels,
  colors,
  tip,
}: {
  desktop: number[][];
  mobile: number[][];
  labels: { desktop: string; mobile: string; current: string };
  colors: { desktop: [string, string]; mobile: [string, string] };
  tip: TipRef;
}) {
  const [ref, { w: W, h: H }] = useSize();
  const id = React.useId().replace(/:/g, "");
  const [hover, setHover] = React.useState<number | null>(null);
  const n = Math.min(desktop[0]?.length ?? 0, mobile[0]?.length ?? 0);
  const max = Math.max(1, ...desktop.flat(), ...mobile.flat());
  const X = (i: number) => 24 + (i / Math.max(1, n - 1)) * Math.max(0, W - 48);
  const sets = [
    ...desktop.map((a, k) => ({ a, dir: -1, k, g: "d" })),
    ...mobile.map((a, k) => ({ a, dir: 1, k, g: "m" })),
  ];
  const move = (e: React.PointerEvent<SVGRectElement>) => {
    if (!n) return;
    const rect = e.currentTarget.ownerSVGElement!.getBoundingClientRect();
    const i = Math.max(
      0,
      Math.min(
        n - 1,
        Math.round(
          ((e.clientX - rect.left - 24) / Math.max(1, W - 48)) * (n - 1),
        ),
      ),
    );
    setHover(i);
    tip.current?.show(rect.left + X(i), rect.top + 12, {
      title: `${String(i % 24).padStart(2, "0")}:00 · ${labels.current}`,
      rows: [
        {
          label: labels.desktop,
          value: fmt(desktop[0][i]),
          color: colors.desktop[0],
        },
        {
          label: labels.mobile,
          value: fmt(mobile[0][i]),
          color: colors.mobile[1],
        },
      ],
    });
  };
  return (
    <div
      ref={ref}
      className="relative min-h-[140px] min-w-0 flex-1 overflow-hidden rounded-xl bg-muted/40"
    >
      {W > 0 && (
        <svg
          width={W}
          height={H}
          role="img"
          aria-label={`${labels.desktop} and ${labels.mobile} sessions by hour`}
        >
          <defs>
            {(["d", "m"] as const).map((g) => (
              <linearGradient key={g} id={`${id}${g}`}>
                <stop
                  offset="0"
                  stopColor={colors[g === "d" ? "desktop" : "mobile"][0]}
                />
                <stop
                  offset="1"
                  stopColor={colors[g === "d" ? "desktop" : "mobile"][1]}
                />
              </linearGradient>
            ))}
          </defs>
          <line
            x1="24"
            x2={W - 24}
            y1={H / 2}
            y2={H / 2}
            className="stroke-border"
          />
          {sets.map((set) => (
            <path
              key={`${set.g}${set.k}`}
              d={smooth(
                set.a.map((v, i) => [
                  X(i),
                  H / 2 + set.dir * (3 + (v / max) * Math.max(0, H / 2 - 14)),
                ]),
              )}
              fill="none"
              stroke={`url(#${id}${set.g})`}
              strokeWidth={set.k === 0 ? 2.5 : 1.6}
              strokeLinecap="round"
              opacity={set.k === 0 ? 1 : set.k === 1 ? 0.55 : 0.3}
            />
          ))}
          {hover !== null && (
            <line
              x1={X(hover)}
              x2={X(hover)}
              y1="4"
              y2={H - 4}
              className="stroke-muted-foreground/50"
            />
          )}
          <rect
            width={W}
            height={H}
            fill="transparent"
            onPointerMove={move}
            onPointerLeave={() => {
              setHover(null);
              tip.current?.hide();
            }}
          />
        </svg>
      )}
    </div>
  );
}

type Rect = {
  name: string;
  group: string;
  v: number;
  x: number;
  y: number;
  w: number;
  h: number;
};
function squarify(
  items: { name: string; group: string; v: number }[],
  x: number,
  y: number,
  w: number,
  h: number,
): Rect[] {
  const total = items.reduce((sum, item) => sum + item.v, 0) || 1,
    scale = (w * h) / total,
    out: Rect[] = [];
  let rest = items.map((item) => ({ ...item, a: item.v * scale }));
  const worst = (row: typeof rest, len: number) => {
    const sum = row.reduce((a, b) => a + b.a, 0),
      max = Math.max(...row.map((r) => r.a)),
      min = Math.min(...row.map((r) => r.a));
    return Math.max(
      (len * len * max) / (sum * sum),
      (sum * sum) / (len * len * min),
    );
  };
  while (rest.length && w > 0 && h > 0) {
    const len = Math.min(w, h),
      row = [rest[0]];
    let i = 1;
    while (i < rest.length && worst([...row, rest[i]], len) <= worst(row, len))
      row.push(rest[i++]);
    rest = rest.slice(i);
    const sum = row.reduce((a, b) => a + b.a, 0);
    if (w >= h) {
      const cw = sum / h;
      let cy = y;
      for (const r of row) {
        const rh = r.a / cw;
        out.push({ ...r, x, y: cy, w: cw, h: rh });
        cy += rh;
      }
      x += cw;
      w -= cw;
    } else {
      const rh = sum / w;
      let cx = x;
      for (const r of row) {
        const rw = r.a / rh;
        out.push({ ...r, x: cx, y, w: rw, h: rh });
        cx += rw;
      }
      y += rh;
      h -= rh;
    }
  }
  return out;
}
function Treemap({
  data,
  period,
  mono,
  tip,
}: {
  data: NonNullable<AnalyticsBentoProps["categories"]>;
  period: number;
  mono: string;
  tip: TipRef;
}) {
  const [ref, { w: W, h: H }] = useSize();
  const items = data.items
    .map((item) => ({
      name: item.name,
      group: item.group,
      v: item.values[period] ?? 0,
    }))
    .filter(
      (item) =>
        item.v > 0 && data.groups.some((group) => group.id === item.group),
    )
    .sort((a, b) => b.v - a.v);
  const total = items.reduce((sum, item) => sum + item.v, 0) || 1;
  const rects = W ? squarify(items, 0, 0, W + 6, H + 6) : [];
  return (
    <div
      ref={ref}
      className="relative mt-3 h-[300px] sm:h-[340px]"
      role="img"
      aria-label={`${data.title}, ${data.periods[period]?.label}: ${items.map((item) => `${item.name}: ${fmt(item.v)}`).join(", ")}`}
    >
      {rects.map((rect) => {
        const group = data.groups.find((g) => g.id === rect.group)!;
        const w = Math.max(0, rect.w - 6),
          h = Math.max(0, rect.h - 6),
          share = `${fmt((rect.v / total) * 100, 1)}%`;
        const fs = Math.min(30, (w - 24) / (fmt(rect.v).length * 0.62));
        return (
          <div
            key={rect.name}
            className={cn(
              "absolute flex flex-col justify-between overflow-hidden rounded-xl p-3 transition-[left,top,width,height] duration-500 motion-reduce:transition-none",
              group.ink === "light"
                ? "text-white"
                : group.ink === "dark"
                  ? "text-neutral-950"
                  : "text-foreground",
            )}
            style={{
              left: rect.x,
              top: rect.y,
              width: w,
              height: h,
              background: group.color,
            }}
            onPointerMove={(e) =>
              tip.current?.show(e.clientX, e.clientY, {
                title: `${data.periods[period]?.label} · ${group.name}`,
                rows: [
                  { label: rect.name, value: fmt(rect.v), color: group.color },
                  { label: "Share", value: share },
                ],
              })
            }
            onPointerLeave={() => tip.current?.hide()}
          >
            <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide">
              <Sparkles className="size-3 shrink-0" aria-hidden="true" />
              {h >= 78 && w >= 96 && (
                <span className="truncate">{rect.name}</span>
              )}
            </div>
            {fs >= 12 && h >= 54 && w >= 60 && (
              <div className="flex items-end justify-between gap-1.5">
                <span
                  className="font-medium leading-none tracking-tight"
                  style={{ fontFamily: mono, fontSize: fs }}
                >
                  <CountUp value={rect.v} duration={900} />
                </span>
                {w > 150 && (
                  <span className="rounded bg-black/80 px-1 py-0.5 text-[10px] text-white">
                    {share}
                  </span>
                )}
              </div>
            )}
          </div>
        );
      })}
      {!items.length && (
        <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
          No sales yet.
        </div>
      )}
    </div>
  );
}

function Radar({
  values,
  axis,
  year,
  color,
  prefix,
  mono,
  tip,
}: {
  values: number[];
  axis: string[];
  year: string;
  color: string;
  prefix: string;
  mono: string;
  tip: TipRef;
}) {
  const [ref, { w }] = useSize();
  const [hover, setHover] = React.useState<number | null>(null);
  const N = values.length,
    S = Math.min(w, 420),
    R = Math.max(0, S / 2 - 34),
    C = S / 2;
  const ang = (i: number) => -Math.PI / 2 + (i / Math.max(1, N)) * Math.PI * 2;
  const lo = Math.min(...values),
    hi = Math.max(...values);
  const normalized = values.map(
    (value) => 0.42 + ((value - lo) / (hi - lo || 1)) * 0.58,
  );
  // Low-order Fourier fit preserves the original smooth, rounded radar silhouette.
  const co: [number, number][] = [];
  for (let k = 0; k <= Math.min(5, Math.floor(N / 2)); k++) {
    let a = 0,
      b = 0;
    normalized.forEach((value, i) => {
      const th = (i / N) * Math.PI * 2;
      a += value * Math.cos(k * th);
      b += value * Math.sin(k * th);
    });
    co.push([
      (a * (k ? 2 : 1)) / Math.max(1, N),
      (b * (k ? 2 : 1)) / Math.max(1, N),
    ]);
  }
  const point = (th: number) => {
    const v = Math.max(
      0.05,
      co.reduce(
        (r, [a, b], k) => r + a * Math.cos(k * th) + b * Math.sin(k * th),
        0,
      ),
    );
    return [
      C + Math.cos(th - Math.PI / 2) * (R * 0.2 + v * R * 0.8),
      C + Math.sin(th - Math.PI / 2) * (R * 0.2 + v * R * 0.8),
    ];
  };
  const d =
    Array.from(
      { length: 181 },
      (_, j) => `${j ? "L" : "M"}${point((j / 180) * Math.PI * 2).join(",")}`,
    ).join("") + "Z";
  const move = (e: React.PointerEvent<SVGRectElement>) => {
    if (!N) return;
    const rect = e.currentTarget.ownerSVGElement!.getBoundingClientRect(),
      x = e.clientX - rect.left - C,
      y = e.clientY - rect.top - C;
    if (Math.hypot(x, y) < R * 0.2) {
      setHover(null);
      tip.current?.hide();
      return;
    }
    let a = Math.atan2(y, x) + Math.PI / 2;
    if (a < 0) a += Math.PI * 2;
    const i = Math.round((a / (Math.PI * 2)) * N) % N,
      p = point((i / N) * Math.PI * 2);
    setHover(i);
    tip.current?.show(rect.left + p[0], rect.top + p[1], {
      title: `${axis[i] ?? i + 1} ${year}`,
      rows: [{ label: "Sales", value: prefix + fmt(values[i]), color }],
    });
  };
  const hp =
    hover !== null && hover < N ? point((hover / N) * Math.PI * 2) : null;
  return (
    <div
      ref={ref}
      className="mx-auto mt-2 w-full max-w-[420px]"
      style={{ height: S || 300 }}
    >
      {S > 0 && N > 0 && (
        <svg
          width={S}
          height={S}
          role="img"
          aria-label={`Sales by month, ${year}: ${values.map((value, i) => `${axis[i] ?? i + 1}: ${prefix}${fmt(value)}`).join(", ")}`}
        >
          {[0.33, 0.66, 1].map((k) => (
            <circle
              key={k}
              cx={C}
              cy={C}
              r={R * k}
              fill="none"
              className="stroke-border"
            />
          ))}
          {axis.slice(0, N).map((month, i) => (
            <g key={month}>
              <line
                x1={C + Math.cos(ang(i)) * R * 0.2}
                y1={C + Math.sin(ang(i)) * R * 0.2}
                x2={C + Math.cos(ang(i)) * R}
                y2={C + Math.sin(ang(i)) * R}
                className="stroke-border"
              />
              <text
                x={C + Math.cos(ang(i)) * (R + 18)}
                y={C + Math.sin(ang(i)) * (R + 18)}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize="11"
                className="fill-muted-foreground"
                style={{ fontFamily: mono }}
              >
                {month}
              </text>
            </g>
          ))}
          <path
            d={d}
            fill="none"
            stroke={color}
            strokeWidth="2.5"
            strokeLinejoin="round"
          />
          <circle
            cx={C}
            cy={C}
            r={R * 0.2}
            className="fill-card stroke-border"
          />
          {hp && (
            <circle
              cx={hp[0]}
              cy={hp[1]}
              r="4.5"
              fill={color}
              className="stroke-card"
              strokeWidth="2"
            />
          )}
          <rect
            width={S}
            height={S}
            fill="transparent"
            onPointerMove={move}
            onPointerLeave={() => {
              setHover(null);
              tip.current?.hide();
            }}
          />
        </svg>
      )}
    </div>
  );
}

function VasnevBadge() {
  return (
    <a
      href="https://vasnev.art"
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Made by vasnev.art"
      className="inline-flex items-center gap-2 rounded-full border border-border bg-card px-3 py-2 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
    >
      by vasnev.art
      <ArrowUpRight className="size-3" aria-hidden="true" />
    </a>
  );
}

export function AnalyticsBento({
  currency = "$",
  precision = 0,
  revenue,
  summary,
  sessions,
  categories,
  seasonality,
  colors = {},
  fontFamily = "var(--font-geist-sans), ui-sans-serif, system-ui, sans-serif",
  monoFamily = "var(--font-geist-mono), ui-monospace, monospace",
  credit = true,
  className,
  style,
  children,
  ...rest
}: AnalyticsBentoProps) {
  const tip = React.useRef<TipApi | null>(null);
  const [period, setPeriod] = React.useState(0);
  const [year, setYear] = React.useState(0);
  const selectedPeriod = Math.min(
    period,
    Math.max(0, (categories?.periods.length ?? 1) - 1),
  );
  const selectedYear = Math.min(
    year,
    Math.max(0, (seasonality?.years.length ?? 1) - 1),
  );
  const Y = seasonality?.years[selectedYear];
  const c = {
    revenue: colors.revenue ?? (["var(--ds-accent-strong)", "var(--ds-accent)"] as [string, string]),
    desktop: colors.desktop ?? (["#22D3EE", "#3c2cff"] as [string, string]),
    mobile: colors.mobile ?? (["#FFB800", "#FF3DA5"] as [string, string]),
    radar: colors.radar ?? "var(--ds-accent)",
  };
  const mono: React.CSSProperties = {
    fontFamily: monoFamily,
    fontVariantNumeric: "tabular-nums",
    letterSpacing: "-0.04em",
  };
  const sl = {
    desktop: "Desktop",
    mobile: "Mobile",
    prior: "Prior weeks",
    current: "this week",
    ...sessions?.labels,
  };
  const compact = Boolean(summary) && !sessions && !categories && !seasonality;
  return (
    <div
      className={cn("ab-root w-full text-foreground", className)}
      style={{ fontFamily, ...style }}
      {...rest}
    >
      <div
        className={cn(
          "grid gap-3 sm:gap-4",
          compact ? "grid-cols-2 sm:grid-cols-3" : "grid-cols-12",
        )}
      >
        <Card
          className={cn(
            compact
              ? "col-span-2 flex flex-col justify-between sm:col-span-3"
              : "col-span-12 lg:col-span-5",
          )}
          aria-label={revenue.label}
        >
          <div
            className={cn(
              "flex gap-5",
              revenue.series.length
                ? "flex-col sm:flex-row"
                : "items-center justify-between",
            )}
          >
            <div className="min-w-0 shrink-0">
              <div className="text-[13px] text-muted-foreground">
                {revenue.label}
              </div>
              <div className="mt-3 flex flex-wrap items-baseline gap-3">
                <span
                  className={cn(
                    "font-medium leading-none",
                    compact
                      ? "text-5xl sm:text-6xl"
                      : "text-[38px] sm:text-[44px]",
                  )}
                  style={mono}
                >
                  <CountUp
                    value={revenue.value}
                    prefix={currency}
                    precision={precision}
                  />
                </span>
                <Delta>{revenue.delta}</Delta>
              </div>
              {revenue.note && (
                <div className="mt-3 text-xs text-muted-foreground">
                  {revenue.note}
                </div>
              )}
            </div>
            {revenue.series.length > 0 ? (
              <RevenueChart
                series={revenue.series}
                caption={revenue.caption}
                prefix={currency}
                colors={c.revenue}
                mono={monoFamily}
                tip={tip}
              />
            ) : (
              <span className="self-start text-xs text-muted-foreground">
                {revenue.caption}
              </span>
            )}
          </div>
        </Card>
        {summary?.map((item, index) => (
          <Card
            key={item.label}
            aria-label={item.label}
            className={
              compact
                ? index === 0
                  ? "col-span-2 sm:col-span-1"
                  : "col-span-1"
                : "col-span-12 sm:col-span-4"
            }
          >
            <div className="flex items-center justify-between gap-2 text-[13px] text-muted-foreground">
              <span>{item.label}</span>
              {item.icon}
            </div>
            <div
              className="mt-4 text-[28px] font-medium leading-none"
              style={mono}
            >
              {item.value}
            </div>
            {item.note && (
              <div className="mt-2 text-xs text-muted-foreground">
                {item.note}
              </div>
            )}
          </Card>
        ))}
        {sessions && (
          <Card
            className="col-span-12 lg:col-span-7"
            aria-label={sessions.label}
          >
            <div className="flex flex-col gap-5 sm:flex-row">
              <div className="shrink-0">
                <div className="text-[13px] text-muted-foreground">
                  {sessions.label}
                </div>
                <div className="mt-2.5 flex flex-wrap items-baseline gap-3">
                  <span
                    className="text-[38px] font-medium leading-none sm:text-[44px]"
                    style={mono}
                  >
                    <CountUp value={sessions.value} />
                  </span>
                  <Delta>{sessions.delta}</Delta>
                </div>
                {sessions.note && (
                  <div className="mt-2 text-[13px] text-muted-foreground">
                    {sessions.note}
                  </div>
                )}
                <div className="mt-3.5 flex flex-wrap gap-3 text-xs text-muted-foreground">
                  {(["desktop", "mobile"] as const).map((group) => (
                    <span
                      key={group}
                      className="inline-flex items-center gap-1.5"
                    >
                      <i
                        className="h-0.5 w-3.5 rounded"
                        style={{
                          background: `linear-gradient(90deg,${c[group][0]},${c[group][1]})`,
                        }}
                      />
                      {sl[group]}
                    </span>
                  ))}
                  {(sessions.desktop.length > 1 ||
                    sessions.mobile.length > 1) && <span>{sl.prior}</span>}
                </div>
              </div>
              <SessionsChart
                desktop={sessions.desktop}
                mobile={sessions.mobile}
                labels={sl}
                colors={c}
                tip={tip}
              />
            </div>
          </Card>
        )}
        {categories && (
          <Card
            className="col-span-12 lg:col-span-7"
            aria-label={categories.title}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-[17px] font-semibold tracking-tight">
                {categories.title}
              </h2>
              <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
                {categories.groups.map((group) => (
                  <span
                    key={group.id}
                    className="inline-flex items-center gap-1.5"
                  >
                    <i
                      className="size-2 rounded-sm"
                      style={{ background: group.color }}
                    />
                    {group.name}
                  </span>
                ))}
              </div>
            </div>
            <div
              className="my-5 grid gap-2"
              style={{
                gridTemplateColumns: `repeat(${Math.max(1, categories.periods.length)}, minmax(0, 1fr))`,
              }}
            >
              {categories.periods.map((p, i) => (
                <button
                  key={p.label}
                  type="button"
                  aria-pressed={i === selectedPeriod}
                  onClick={() => {
                    setPeriod(i);
                    tip.current?.hide();
                  }}
                  className="rounded-lg p-1 text-left transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <div className="flex items-center gap-1.5 text-xs font-semibold">
                    <i
                      className={cn(
                        "size-1.5 rounded-full",
                        i === selectedPeriod
                          ? "bg-success"
                          : "bg-muted-foreground/50",
                      )}
                    />
                    {p.label}
                  </div>
                  <div
                    className="mt-2 text-xl font-medium sm:text-[28px]"
                    style={mono}
                  >
                    <CountUp value={p.total} prefix={currency} />
                  </div>
                  <div className="mt-1 hidden text-xs text-muted-foreground sm:block">
                    <Delta>{p.delta}</Delta>
                    <div className="mt-1">{p.compare}</div>
                  </div>
                </button>
              ))}
            </div>
            <Treemap
              data={categories}
              period={selectedPeriod}
              mono={monoFamily}
              tip={tip}
            />
            {categories.table && (
              <div className="overflow-x-auto">
                <table className="mt-5 w-full border-collapse text-sm">
                  <thead>
                    <tr>
                      {categories.table.columns.map((h, i) => (
                        <th
                          key={h}
                          scope="col"
                          className={cn(
                            "pb-2 text-xs font-medium text-muted-foreground",
                            i ? "text-right" : "text-left",
                          )}
                        >
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {categories.table.rows.map((row) => (
                      <tr key={row.label} className="border-t border-border">
                        <th
                          scope="row"
                          className="py-3 text-left font-normal text-muted-foreground"
                        >
                          {row.label}
                        </th>
                        {row.values.map((v, i) => (
                          <td key={i} className="py-3 text-right" style={mono}>
                            {v}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        )}
        {seasonality && Y && (
          <Card
            className="col-span-12 lg:col-span-5"
            aria-label={seasonality.title}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-[17px] font-semibold tracking-tight">
                {seasonality.title}
              </h2>
              <Segmented
                label="Year"
                items={seasonality.years.map((y) => y.label)}
                value={selectedYear}
                onChange={(i) => {
                  setYear(i);
                  tip.current?.hide();
                }}
              />
            </div>
            <Radar
              values={Y.values}
              axis={
                seasonality.axis ?? [
                  "Jan",
                  "Feb",
                  "Mar",
                  "Apr",
                  "May",
                  "Jun",
                  "Jul",
                  "Aug",
                  "Sep",
                  "Oct",
                  "Nov",
                  "Dec",
                ]
              }
              year={Y.label}
              color={c.radar}
              prefix={currency}
              mono={monoFamily}
              tip={tip}
            />
            <div className="mt-2 grid grid-cols-2 gap-3">
              {Y.stats.map((stat) => (
                <div key={stat.label}>
                  <div className="text-[13px] text-muted-foreground">
                    {stat.label}
                  </div>
                  <div
                    className="mt-2 text-[26px] font-medium sm:text-[30px]"
                    style={mono}
                  >
                    <CountUp value={stat.value} prefix={currency} />
                  </div>
                  <div className="mt-1 flex flex-wrap gap-1.5 text-xs text-muted-foreground">
                    <Delta>{stat.delta}</Delta>
                    {stat.note}
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-4">
              {Y.rows.map((row) => (
                <div
                  key={row.label}
                  className="flex justify-between border-t border-border py-3 text-sm"
                >
                  <span className="text-muted-foreground">{row.label}</span>
                  <span style={mono}>{row.value}</span>
                </div>
              ))}
            </div>
          </Card>
        )}
      </div>
      {children}
      {credit && (
        <div className="mt-5 flex justify-end">
          <VasnevBadge />
        </div>
      )}
      <Tooltip apiRef={tip} mono={monoFamily} />
    </div>
  );
}

export default AnalyticsBento;
