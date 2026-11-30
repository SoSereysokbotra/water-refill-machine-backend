'use client';

import React, { useCallback, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Bell, CheckCircle2, Droplet, Server, Undo2, Wallet } from 'lucide-react';
import { AppShell, RefreshButton, usePolling, useSession } from '../components/app-shell';
import { Badge, Card, CardHeader, EmptyState, Notice, PageHeader, Skeleton, Stat, StatusDot, errorText } from '../components/ui';
import { DailyBars } from '../components/daily-bars';
import { AlertItem, api, MachineStatusRow, RefundsReportResponse, SalesReportResponse } from '../lib/api';
import { alertLabel, litres, money, SEVERITY_TONE, timeAgo } from '../lib/format';

function Overview() {
  const { can } = useSession();
  const [sales, setSales] = useState<SalesReportResponse | null>(null);
  const [daily, setDaily] = useState<SalesReportResponse | null>(null);
  const [fleet, setFleet] = useState<MachineStatusRow[] | null>(null);
  const [refunds, setRefunds] = useState<RefundsReportResponse | null>(null);
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const since = new Date(Date.now() - 13 * 86_400_000).toISOString().slice(0, 10);
    const [s, d, f, r, a] = await Promise.allSettled([
      api.getSalesReport(),
      api.getSalesReport({ groupBy: 'day', from: since, limit: 100 }),
      api.getFleetStatus(),
      can('operator') ? api.getRefundsReport() : Promise.reject(new Error('skip')),
      can('operator') ? api.listAlerts('active') : Promise.reject(new Error('skip')),
    ]);
    if (s.status === 'fulfilled') setSales(s.value.data);
    if (d.status === 'fulfilled') setDaily(d.value.data);
    if (f.status === 'fulfilled') setFleet(f.value.data);
    if (r.status === 'fulfilled') setRefunds(r.value.data);
    if (a.status === 'fulfilled') setAlerts(a.value.data);
    setError(s.status === 'rejected' ? errorText(s.reason) : f.status === 'rejected' ? errorText(f.reason) : null);
  }, [can]);
  const poll = usePolling(load);

  const usd = sales?.summary.usd;
  const khr = sales?.summary.khr;
  const online = fleet?.filter((m) => m.online && !m.decommissionedAt).length ?? 0;
  const active = fleet?.filter((m) => !m.decommissionedAt).length ?? 0;
  const openRefunds = refunds?.summary.statusCounts.open ?? 0;
  const critical = alerts.filter((a) => a.severity === 'critical').length;
  const offline = fleet?.filter((m) => !m.online && !m.decommissionedAt) ?? [];

  const attention: Array<{ text: string; href: string; tone: 'red' | 'amber' }> = [];
  if (critical) attention.push({ text: `${critical} critical alert${critical > 1 ? 's' : ''}`, href: '/alerts', tone: 'red' });
  if (openRefunds) attention.push({ text: `${openRefunds} refund${openRefunds > 1 ? 's' : ''} waiting`, href: '/refunds', tone: 'amber' });
  if (offline.length) attention.push({ text: `${offline.length} machine${offline.length > 1 ? 's' : ''} offline`, href: '/machines', tone: 'amber' });

  return (
    <>
      <PageHeader title="Overview" description="Sales, machines and anything that needs you." actions={<RefreshButton {...poll} onRefresh={poll.refresh} />} />

      {error && <div className="mb-6"><Notice tone="red" title="Some data could not be loaded">{error}</Notice></div>}

      {fleet && (
        <div className="mb-6">
          {attention.length === 0 ? (
            <div className="flex items-center gap-2 text-sm text-slate-600">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" /> Everything looks fine.
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {attention.map((a) => (
                <Link key={a.href} href={a.href} className="group inline-flex items-center gap-2 rounded-lg bg-white px-3 py-2 text-sm text-slate-700 ring-1 ring-slate-200 transition hover:ring-slate-300">
                  <StatusDot tone={a.tone} pulse={a.tone === 'red'} />
                  {a.text}
                  <ArrowRight className="h-3.5 w-3.5 text-slate-400 transition group-hover:translate-x-0.5" />
                </Link>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {sales ? (
          <>
            <Stat
              label="Net revenue"
              icon={Wallet}
              value={money(usd?.netAmountMinor, 'USD')}
              hint={khr && khr.totalPayments > 0 ? `+ ${money(khr.netAmountMinor, 'KHR')}` : `${money(usd?.refundedAmountMinor, 'USD')} refunded`}
            />
            <Stat label="Water sold" icon={Droplet} value={litres((usd?.totalVolumeMl ?? 0) + (khr?.totalVolumeMl ?? 0))} hint={`${(usd?.dispensedCount ?? 0) + (khr?.dispensedCount ?? 0)} refills`} />
          </>
        ) : (
          <><Skeleton className="h-[108px] rounded-xl" /><Skeleton className="h-[108px] rounded-xl" /></>
        )}
        {fleet ? (
          <Stat label="Machines online" icon={Server} value={`${online} / ${active}`} hint={active === 0 ? 'No machines yet' : online === active ? 'All online' : `${active - online} offline`} />
        ) : (
          <Skeleton className="h-[108px] rounded-xl" />
        )}
        {can('operator') ? (
          <Stat label="Open refunds" icon={Undo2} value={openRefunds} hint={openRefunds ? money(refunds?.summary.amounts.usd.pendingMinor, 'USD') + ' to return' : 'Nothing waiting'} />
        ) : (
          <Stat label="Payments" icon={Wallet} value={(usd?.totalPayments ?? 0) + (khr?.totalPayments ?? 0)} hint="All time" />
        )}
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-5">
        <Card className="lg:col-span-3">
          <CardHeader title="Net revenue, last 14 days" description="USD" action={<Link href="/reports" className="text-xs font-medium text-blue-600 hover:text-blue-700">Reports</Link>} />
          <div className="px-5 pb-5 pt-8">{daily ? <DailyBars rows={daily.rows.filter((r) => r.currency === 'USD')} currency="USD" /> : <Skeleton className="h-[160px]" />}</div>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader title="Machines" action={<Link href="/machines" className="text-xs font-medium text-blue-600 hover:text-blue-700">View all</Link>} />
          {!fleet ? (
            <div className="space-y-3 p-5"><Skeleton className="h-10" /><Skeleton className="h-10" /></div>
          ) : fleet.length === 0 ? (
            <EmptyState icon={Server} title="No machines yet" />
          ) : (
            <ul className="divide-y divide-slate-100">
              {fleet.filter((m) => !m.decommissionedAt).slice(0, 6).map((m) => (
                <li key={m.id} className="flex items-center gap-3 px-5 py-3">
                  <StatusDot tone={m.online ? 'green' : 'neutral'} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-slate-900">{m.name}</p>
                    <p className="truncate text-xs text-slate-500">{m.id}{m.location ? ` · ${m.location}` : ''}</p>
                  </div>
                  <span className="whitespace-nowrap text-xs text-slate-500">{m.online ? 'Online' : m.lastSeenAt ? `Seen ${timeAgo(m.lastSeenAt)}` : 'Never connected'}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {can('operator') && (
        <Card className="mt-6">
          <CardHeader title="Active alerts" action={<Link href="/alerts" className="text-xs font-medium text-blue-600 hover:text-blue-700">View all</Link>} />
          {alerts.length === 0 ? (
            <EmptyState icon={Bell} title="No active alerts" description="You'll see machine and payment problems here." />
          ) : (
            <ul className="divide-y divide-slate-100">
              {alerts.slice(0, 5).map((a) => (
                <li key={a.id} className="flex items-center gap-3 px-5 py-3">
                  <Badge tone={SEVERITY_TONE[a.severity] ?? 'neutral'} dot>{a.severity === 'critical' ? 'Critical' : a.severity === 'warning' ? 'Warning' : 'Info'}</Badge>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm text-slate-900">{alertLabel(a.type)}{a.machineId ? <span className="text-slate-500"> · {a.machineId}</span> : null}</p>
                    <p className="truncate text-xs text-slate-500">{a.message}</p>
                  </div>
                  <span className="whitespace-nowrap text-xs text-slate-500">{timeAgo(a.lastSeenAt ?? a.createdAt)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
    </>
  );
}

export default function Page() {
  return (
    <AppShell>
      <Overview />
    </AppShell>
  );
}
