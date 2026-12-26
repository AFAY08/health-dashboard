"use client";

import { useId } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

const AXIS = { stroke: "var(--axis)", tick: { fill: "var(--ink-3)", fontSize: 11 }, tickLine: false, axisLine: false };
const GRID = <CartesianGrid stroke="var(--grid)" strokeDasharray="0" vertical={false} />;
const TOOLTIP = {
  contentStyle: {
    background: "rgba(10,16,48,0.97)", border: "1px solid var(--border-strong)", borderRadius: 12,
    color: "var(--ink)", fontSize: 12, boxShadow: "0 10px 30px -10px rgba(0,0,0,0.6)",
  },
  labelStyle: { color: "var(--ink-2)", marginBottom: 2 },
  itemStyle: { color: "var(--ink)" },
  cursor: { stroke: "var(--axis)", fill: "rgba(51,140,237,0.08)" },
};

const shortDay = (d: string) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const shortMonth = (d: string) =>
  new Date(`${d.slice(0, 7)}-15T12:00:00Z`).toLocaleDateString("en-US", { month: "short", year: "2-digit", timeZone: "UTC" });

/** Axis ticks: compact (12k), at most one decimal, so labels never clip. */
const tick = (unit?: string, prefix = "") => (v: number) => {
  const n = Math.abs(v) >= 1000 ? `${+(v / 1000).toFixed(1)}k` : `${+v.toFixed(1)}`;
  const signed = prefix && n.startsWith("-") ? `-${prefix}${n.slice(1)}` : `${prefix}${n}`;
  return unit === "h" ? `${signed}h` : signed;
};

export interface Point { day: string; value: number | null; status?: string }

/** Single series over time. Missing values are gaps, never zeros. */
export function TrendChart({
  data, unit, kind = "line", digits = 1, height = 260, x = "day", prefix = "", target = null,
}: { data: Point[]; unit?: string; kind?: "line" | "bar"; digits?: number; height?: number; x?: "day" | "month"; prefix?: string; target?: number | null }) {
  const gid = useId().replace(/:/g, "");
  const xLabel = x === "month" ? shortMonth : shortDay;
  const fmt = (v: unknown) =>
    typeof v === "number"
      ? `${v < 0 ? "-" : ""}${prefix}${Math.abs(v).toLocaleString("en-US", { maximumFractionDigits: digits })}${unit ? ` ${unit}` : ""}` : "—";
  const tooltip = (
    <Tooltip
      {...TOOLTIP}
      labelFormatter={(d) => xLabel(String(d))}
      formatter={(v, _n, item) => {
        const st = (item?.payload as Point | undefined)?.status;
        return [v === null ? "not counted" : fmt(v), st === "incomplete" ? "Value (day incomplete)" : "Value"];
      }}
    />
  );
  return (
    <div style={{ width: "100%", height }}>
      <ResponsiveContainer>
        {kind === "bar" ? (
          <BarChart data={data} margin={{ top: 8, right: 4, bottom: 0, left: -8 }} barCategoryGap={2}>
            <defs>
              <linearGradient id={`b${gid}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#7c9dff" stopOpacity={0.95} />
                <stop offset="100%" stopColor="var(--accent-2)" stopOpacity={0.55} />
              </linearGradient>
            </defs>
            {GRID}
            <XAxis dataKey="day" tickFormatter={xLabel} {...AXIS} minTickGap={28} />
            <YAxis {...AXIS} width={44} tickFormatter={tick(unit, prefix)} />
            {tooltip}
            <Bar dataKey="value" fill={`url(#b${gid})`} radius={[4, 4, 0, 0]} maxBarSize={22} isAnimationActive={false} />
            {target !== null ? <ReferenceLine y={target} stroke="rgba(255,255,255,0.45)" strokeDasharray="4 4" /> : null}
          </BarChart>
        ) : (
          <AreaChart data={data} margin={{ top: 8, right: 4, bottom: 0, left: -8 }}>
            <defs>
              <linearGradient id={`a${gid}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--line)" stopOpacity={0.35} />
                <stop offset="100%" stopColor="var(--line)" stopOpacity={0} />
              </linearGradient>
            </defs>
            {GRID}
            <XAxis dataKey="day" tickFormatter={xLabel} {...AXIS} minTickGap={28} />
            <YAxis {...AXIS} width={44} domain={["auto", "auto"]} tickFormatter={tick(unit, prefix)} />
            {tooltip}
            <Area type="monotone" dataKey="value" stroke="var(--line)" strokeWidth={2} fill={`url(#a${gid})`}
              dot={false} activeDot={{ r: 5, stroke: "var(--surface)", strokeWidth: 2, fill: "var(--line)" }}
              connectNulls={false} isAnimationActive={false} />
          </AreaChart>
        )}
      </ResponsiveContainer>
    </div>
  );
}

/** Tiny trend line for a metric tile: no axes, hover shows the day and value. */
export function Sparkline({ data, unit, digits = 0 }: { data: Point[]; unit?: string; digits?: number }) {
  const gid = useId().replace(/:/g, "");
  if (data.filter((p) => p.value !== null).length < 2) return <div className="h-10" aria-hidden />;
  return (
    <div className="h-10 w-full" aria-hidden>
      <ResponsiveContainer>
        <AreaChart data={data} margin={{ top: 4, right: 2, bottom: 2, left: 2 }}>
          <defs>
            <linearGradient id={`s${gid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--line)" stopOpacity={0.35} />
              <stop offset="100%" stopColor="var(--line)" stopOpacity={0} />
            </linearGradient>
          </defs>
          <YAxis hide domain={["dataMin", "dataMax"]} />
          <Tooltip {...TOOLTIP} labelFormatter={(_l, p) => (p?.[0] ? shortDay((p[0].payload as Point).day) : "")}
            formatter={(v) => [typeof v === "number" ? `${v.toLocaleString("en-US", { maximumFractionDigits: digits })}${unit ? ` ${unit}` : ""}` : "—", ""]} />
          <Area type="monotone" dataKey="value" stroke="var(--line)" strokeWidth={1.75} fill={`url(#s${gid})`}
            dot={false} activeDot={{ r: 3, fill: "#fff", strokeWidth: 0 }} connectNulls isAnimationActive={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export interface WeekPoint { label: string; day: string; prevDay: string; current: number | null; previous: number | null }

export interface SleepPoint { day: string; deep: number | null; core: number | null; rem: number | null; awake: number | null }

/** One night as a single stacked bar with labels (Overview). */
export function StageBar({ deep, core, rem, awake }: { deep: number; core: number; rem: number; awake: number }) {
  const total = deep + core + rem + awake || 1;
  const parts = [["Deep", deep, "var(--series-1)"], ["Core", core, "var(--series-2)"], ["REM", rem, "var(--series-3)"], ["Awake", awake, "var(--series-4)"]] as const;
  const hm = (h: number) => `${Math.floor(h)}h ${String(Math.round((h % 1) * 60)).padStart(2, "0")}m`;
  return (
    <div>
      <div className="flex h-3 w-full overflow-hidden rounded-full bg-[var(--muted-bg)]" role="img"
        aria-label={parts.map(([n, v]) => `${n} ${hm(v)}`).join(", ")}>
        {parts.map(([n, v, c]) => (
          <div key={n} style={{ width: `${(v / total) * 100}%`, background: c }} className="border-r-2 border-[var(--surface)] last:border-r-0" />
        ))}
      </div>
      <dl className="mt-3 grid grid-cols-4 gap-2 text-xs">
        {parts.map(([n, v, c]) => (
          <div key={n}>
            <dt className="flex items-center gap-1.5 text-ink-2"><span className="dot" style={{ background: c }} />{n}</dt>
            <dd className="mt-0.5 font-semibold">{hm(v)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
