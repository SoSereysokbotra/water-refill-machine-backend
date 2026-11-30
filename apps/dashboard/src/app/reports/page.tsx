'use client';

import React, { useCallback, useState } from 'react';
import { BarChart3, Download, RotateCw } from 'lucide-react';
import { AppShell, usePolling, useSession } from '../../components/app-shell';
import { Button, Card, CardHeader, EmptyState, Field, Input, Notice, PageHeader, Segmented, Select, Stat, Table, TableSkeleton, Td, Th, Tr, errorText, useToast } from '../../components/ui';
import { api, MachineItem, SalesReportResponse, SalesSummaryItem } from '../../lib/api';
import { litres, money, shortDate } from '../../lib/format';

function Summary({ s }: { s: SalesSummaryItem }) {
  const cur = s.currency;
  return (
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
      <Stat label={`Gross sales${cur === 'KHR' ? ' (KHR)' : ''}`} value={money(s.grossAmountMinor, cur)} hint={`${s.totalPayments} payments`} />
      <Stat label="Refunded" value={money(s.refundedAmountMinor, cur)} hint={`${s.refundedCount} refunds`} />
      <Stat label="Net revenue" value={money(s.netAmountMinor, cur)} hint="Gross minus refunds" />
      <Stat label="Water sold" value={litres(s.totalVolumeMl)} hint={`${s.dispensedCount} refills`} />
    </div>
  );
}

function Reports() {
  const { can } = useSession();
  const toast = useToast();
  const [report, setReport] = useState<SalesReportResponse | null>(null);
  const [machines, setMachines] = useState<MachineItem[]>([]);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [machineId, setMachineId] = useState('');
  const [groupBy, setGroupBy] = useState<'day' | 'machine'>('day');
  const [error, setError] = useState<string | null>(null);
  const [recalculating, setRecalculating] = useState(false);

  const params = { from: from || undefined, to: to || undefined, machineId: machineId || undefined, groupBy };
  const load = useCallback(async () => {
    try {
      const q = { from: from || undefined, to: to || undefined, machineId: machineId || undefined, groupBy, limit: 100 };
      const [r, m] = await Promise.all([api.getSalesReport(q), api.listMachines().catch(() => ({ data: [] as MachineItem[] }))]);
      setReport(r.data);
      setMachines(m.data);
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, [from, to, machineId, groupBy]);
  usePolling(load, [from, to, machineId, groupBy], 60_000);

  const csv = async () => {
    try {
      const text = await api.downloadSalesCsv(params);
      const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8;' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `sales-${groupBy}-${from || 'start'}-${to || 'today'}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const recalc = async () => {
    setRecalculating(true);
    try {
      await api.refreshViews();
      await load();
      toast.success('Report recalculated.');
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setRecalculating(false);
    }
  };

  const khr = report?.summary.khr;
  const showKhr = !!khr && khr.totalPayments > 0;
  const rows = report?.rows ?? [];

  return (
    <>
      <PageHeader
        title="Reports"
        description="Sales, refunds and net revenue."
        actions={
          <>
            {can('admin') && <Button variant="ghost" icon={RotateCw} loading={recalculating} onClick={recalc} title="Recalculate the report tables now">Recalculate</Button>}
            <Button icon={Download} onClick={csv}>Download CSV</Button>
          </>
        }
      />

      <Card className="mb-6 p-4">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Field label="From"><Input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="To"><Input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} /></Field>
          <Field label="Machine">
            <Select value={machineId} onChange={(e) => setMachineId(e.target.value)}>
              <option value="">All machines</option>
              {machines.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.id})</option>)}
            </Select>
          </Field>
          <Field label="Group by">
            <Segmented<'day' | 'machine'> value={groupBy} onChange={setGroupBy} options={[{ value: 'day', label: 'Day' }, { value: 'machine', label: 'Machine' }]} />
          </Field>
        </div>
      </Card>

      {error && <div className="mb-4"><Notice tone="red" title="Could not load the report">{error}</Notice></div>}

      {report && (
        <div className="space-y-4">
          <Summary s={report.summary.usd} />
          {showKhr && <Summary s={khr!} />}
        </div>
      )}

      <Card className="mt-6">
        <CardHeader title={groupBy === 'day' ? 'By day' : 'By machine and day'} description={report && report.pagination.total > rows.length ? `First ${rows.length} of ${report.pagination.total} rows · download the CSV for all` : undefined} />
        {!report ? (
          <TableSkeleton />
        ) : rows.length === 0 ? (
          <EmptyState icon={BarChart3} title="No sales in this period" description="Change the dates or machine filter." />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Date</Th>
                {groupBy === 'machine' && <Th>Machine</Th>}
                <Th align="right">Payments</Th>
                <Th align="right">Refills</Th>
                <Th align="right">Water</Th>
                <Th align="right">Gross</Th>
                <Th align="right">Refunded</Th>
                <Th align="right">Net</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <Tr key={`${r.date}-${r.machineId}-${r.currency}-${i}`}>
                  <Td className="whitespace-nowrap">{shortDate(r.date)}</Td>
                  {groupBy === 'machine' && <Td>{r.machineId}</Td>}
                  <Td align="right" className="tabular-nums">{r.totalPayments}</Td>
                  <Td align="right" className="tabular-nums">{r.dispensedCount}</Td>
                  <Td align="right" className="tabular-nums text-slate-500">{litres(r.totalVolumeMl)}</Td>
                  <Td align="right" className="tabular-nums">{money(r.grossAmountMinor, r.currency)}</Td>
                  <Td align="right" className="tabular-nums text-slate-500">{r.refundedAmountMinor ? `−${money(r.refundedAmountMinor, r.currency)}` : '—'}</Td>
                  <Td align="right" className="font-medium tabular-nums text-slate-900">{money(r.netAmountMinor, r.currency)}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}

export default function Page() {
  return (
    <AppShell>
      <Reports />
    </AppShell>
  );
}
