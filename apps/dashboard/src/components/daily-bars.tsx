'use client';

import React, { useState } from 'react';
import { money } from '../lib/format';

/**
 * Single-series daily bar chart (net revenue per day). One hue, thin bars with 4px rounded tops anchored
 * to the baseline, 2px gaps, recessive axis, hover tooltip per bar. The Reports table is the text view.
 */
export function DailyBars({
  rows,
  currency,
  days = 14,
  height = 140,
}: {
  rows: Array<{ date?: string; netAmountMinor: number }>;
  currency: string;
  days?: number;
  height?: number;
}) {
  const [hover, setHover] = useState<number | null>(null);

  // last `days` calendar days ending today (local), missing days = 0
  const byDate = new Map<string, number>();
  for (const r of rows) if (r.date) byDate.set(r.date.slice(0, 10), (byDate.get(r.date.slice(0, 10)) ?? 0) + r.netAmountMinor);
  const series: Array<{ date: string; v: number }> = [];
  const today = new Date();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    series.push({ date: key, v: byDate.get(key) ?? 0 });
  }
  const max = Math.max(...series.map((s) => s.v), 1);
  const label = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

  return (
    <div>
      <div className="relative" style={{ height }}>
        {/* recessive gridline at the top value */}
        <div className="pointer-events-none absolute inset-x-0 top-0 border-t border-dashed border-slate-200" />
        <span className="pointer-events-none absolute right-0 -top-5 text-[11px] tabular-nums text-slate-400">{money(max === 1 ? 0 : max, currency)}</span>
        <div className="absolute inset-0 flex items-end gap-[2px] border-b border-slate-200">
          {series.map((s, i) => (
            <div
              key={s.date}
              className="group relative flex h-full flex-1 cursor-default items-end justify-center"
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
            >
              <div
                className={`w-full max-w-[28px] rounded-t-[4px] transition-colors ${
                  s.v === 0 ? 'bg-slate-100' : hover === i ? 'bg-blue-700' : 'bg-blue-600'
                }`}
                style={{ height: s.v === 0 ? 2 : `${Math.max(3, (s.v / max) * 100)}%` }}
              />
              {hover === i && (
                <div className="pointer-events-none absolute bottom-full z-10 mb-2 whitespace-nowrap rounded-md bg-slate-900 px-2.5 py-1.5 text-xs text-white shadow-lg">
                  <span className="text-slate-300">{label(s.date)}</span>
                  <span className="ml-2 font-medium tabular-nums">{money(s.v, currency)}</span>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
      <div className="mt-2 flex justify-between text-[11px] text-slate-400">
        <span>{label(series[0]!.date)}</span>
        <span>Today</span>
      </div>
    </div>
  );
}
