'use client';

import React, { useCallback, useState } from 'react';
import { BellOff } from 'lucide-react';
import { AppShell, RefreshButton, usePolling } from '../../components/app-shell';
import { Badge, Button, Card, EmptyState, Notice, PageHeader, Segmented, TableSkeleton, errorText, useToast } from '../../components/ui';
import { AlertItem, api } from '../../lib/api';
import { alertLabel, dateTime, SEVERITY_TONE, timeAgo } from '../../lib/format';

type Filter = 'active' | 'acknowledged' | 'resolved' | 'all';
const SEVERITY_LABEL: Record<string, string> = { critical: 'Critical', warning: 'Warning', info: 'Info' };
const ORDER: Record<string, number> = { critical: 0, warning: 1, info: 2 };

function Alerts() {
  const toast = useToast();
  const [alerts, setAlerts] = useState<AlertItem[] | null>(null);
  const [filter, setFilter] = useState<Filter>('active');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setAlerts((await api.listAlerts()).data);
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, []);
  const poll = usePolling(load);

  const act = async (a: AlertItem, action: 'ack' | 'resolve') => {
    setBusy(a.id + action);
    try {
      if (action === 'ack') await api.ackAlert(a.id);
      else await api.resolveAlert(a.id);
      toast.success(action === 'ack' ? 'Alert acknowledged.' : 'Alert resolved.');
      await load();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const count = (f: Filter) => (alerts ?? []).filter((a) => f === 'all' || a.status === f).length;
  const shown = (alerts ?? [])
    .filter((a) => filter === 'all' || a.status === filter)
    .sort((x, y) => (ORDER[x.severity] ?? 9) - (ORDER[y.severity] ?? 9) || +new Date(y.lastSeenAt ?? y.createdAt) - +new Date(x.lastSeenAt ?? x.createdAt));

  return (
    <>
      <PageHeader
        title="Alerts"
        description="Machine and payment problems. Acknowledge to show you are on it; resolve when it is fixed."
        actions={<RefreshButton {...poll} onRefresh={poll.refresh} />}
      />

      <div className="mb-4">
        <Segmented<Filter>
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'active', label: 'Active', count: count('active') },
            { value: 'acknowledged', label: 'Acknowledged', count: count('acknowledged') },
            { value: 'resolved', label: 'Resolved' },
            { value: 'all', label: 'All' },
          ]}
        />
      </div>

      {error && <div className="mb-4"><Notice tone="red" title="Could not load alerts">{error}</Notice></div>}

      <Card>
        {!alerts ? (
          <TableSkeleton />
        ) : shown.length === 0 ? (
          <EmptyState icon={BellOff} title={filter === 'active' ? 'No active alerts' : 'Nothing here'} description={filter === 'active' ? 'All machines and payments look fine.' : undefined} />
        ) : (
          <ul className="divide-y divide-slate-100">
            {shown.map((a) => (
              <li key={a.id} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center">
                <div className="w-24 shrink-0">
                  <Badge tone={a.status === 'resolved' ? 'neutral' : SEVERITY_TONE[a.severity] ?? 'neutral'} dot>
                    {SEVERITY_LABEL[a.severity] ?? a.severity}
                  </Badge>
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-slate-900">
                    {alertLabel(a.type)}
                    {a.machineId && <span className="font-normal text-slate-500"> · {a.machineId}</span>}
                  </p>
                  <p className="mt-0.5 text-sm text-slate-600">{a.message}</p>
                  <p className="mt-1 text-xs text-slate-400" title={dateTime(a.createdAt)}>
                    {a.status === 'resolved'
                      ? `Resolved ${timeAgo(a.resolvedAt)}`
                      : `Last ${timeAgo(a.lastSeenAt ?? a.createdAt)}${a.count > 1 ? ` · happened ${a.count} times` : ''}${a.status === 'acknowledged' ? ' · acknowledged' : ''}`}
                  </p>
                </div>
                {a.status !== 'resolved' && (
                  <div className="flex shrink-0 gap-2">
                    {a.status === 'active' && (
                      <Button size="sm" variant="ghost" loading={busy === a.id + 'ack'} onClick={() => act(a, 'ack')}>
                        Acknowledge
                      </Button>
                    )}
                    <Button size="sm" loading={busy === a.id + 'resolve'} onClick={() => act(a, 'resolve')}>
                      Resolve
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}

export default function Page() {
  return (
    <AppShell min="operator">
      <Alerts />
    </AppShell>
  );
}
