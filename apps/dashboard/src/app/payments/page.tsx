'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Search, SearchX } from 'lucide-react';
import { AppShell, useSession } from '../../components/app-shell';
import { Badge, Button, Card, EmptyState, Field, FormModal, Input, Mono, Notice, PageHeader, Select, Skeleton, Textarea, errorText, useToast } from '../../components/ui';
import { api, PaymentDetail } from '../../lib/api';
import { dateTime, money, PAYMENT_STATUS, toMinor } from '../../lib/format';

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="mt-1 text-sm font-medium text-slate-900">{children}</dd>
    </div>
  );
}

function Payments() {
  const { can } = useSession();
  const toast = useToast();
  const [query, setQuery] = useState('');
  const [payment, setPayment] = useState<PaymentDetail | null>(null);
  const [notFound, setNotFound] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const [resolveOpen, setResolveOpen] = useState(false);
  const [resolution, setResolution] = useState<'dispensed' | 'refund'>('dispensed');
  const [reason, setReason] = useState('');
  const [override, setOverride] = useState('');
  const [busy, setBusy] = useState(false);

  const find = useCallback(async (tranId: string) => {
    const id = tranId.trim();
    if (!id) return;
    setLoading(true);
    setNotFound(null);
    try {
      setPayment(await api.getPayment(id));
      window.history.replaceState(null, '', `/payments?tranId=${encodeURIComponent(id)}`);
    } catch (e) {
      setPayment(null);
      setNotFound(/404|not found/i.test(errorText(e)) ? id : null);
      if (!/404|not found/i.test(errorText(e))) toast.error(errorText(e));
    } finally {
      setLoading(false);
    }
  }, [toast]);

  // /payments?tranId=... (links from refunds and alerts)
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('tranId');
    if (id) {
      setQuery(id);
      void find(id);
    }
  }, [find]);

  const resolve = async () => {
    if (!payment) return;
    setBusy(true);
    try {
      await api.resolveUnknownDispense(payment.tranId, { resolution, reason, adminOverrideReason: override.trim() || undefined });
      toast.success(resolution === 'dispensed' ? 'Marked as dispensed.' : 'Sent to the refund list.');
      setResolveOpen(false);
      await find(payment.tranId);
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const status = payment ? PAYMENT_STATUS[payment.status] ?? { label: payment.status, tone: 'neutral' as const } : null;

  return (
    <>
      <PageHeader title="Payments" description="Look up a payment by its transaction ID." />

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void find(query);
        }}
        className="mb-6 flex gap-2"
      >
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Transaction ID, e.g. mx2ryxe8b67e4c8a95" className="pl-9 font-mono" autoFocus />
        </div>
        <Button type="submit" variant="primary" loading={loading}>
          Search
        </Button>
      </form>

      {loading && !payment ? (
        <Skeleton className="h-48 rounded-xl" />
      ) : payment && status ? (
        <Card>
          <div className="flex flex-col gap-3 border-b border-slate-100 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="text-xs text-slate-500">Transaction</p>
              <Mono className="text-base font-medium text-slate-900">{payment.tranId}</Mono>
            </div>
            <div className="flex items-center gap-2">
              <Badge tone={status.tone} dot>{status.label}</Badge>
              {payment.status === 'DISPENSE_UNKNOWN' && can('admin') && (
                <Button size="sm" variant="primary" onClick={() => { setResolution('dispensed'); setReason(''); setOverride(''); setResolveOpen(true); }}>
                  Resolve outcome
                </Button>
              )}
            </div>
          </div>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-5 px-5 py-5 md:grid-cols-4">
            <Detail label="Amount">{money(toMinor(payment.amount, payment.currency), payment.currency)}</Detail>
            <Detail label="Volume">{payment.volumeMl} mL</Detail>
            <Detail label="Machine"><Link href="/machines" className="hover:text-blue-600">{payment.machineId}</Link></Detail>
            <Detail label="Paid">{payment.paidAt ? dateTime(payment.paidAt) : <span className="text-slate-400">Not paid</span>}</Detail>
            <Detail label="QR valid until">{dateTime(payment.expiresAt)}</Detail>
          </dl>
          {['REFUND_REVIEW', 'REFUNDED', 'REFUND_REJECTED'].includes(payment.status) && (
            <div className="border-t border-slate-100 px-5 py-3 text-sm">
              <Link href="/refunds" className="font-medium text-blue-600 hover:text-blue-700">Open in refunds →</Link>
            </div>
          )}
        </Card>
      ) : notFound ? (
        <Card><EmptyState icon={SearchX} title="No payment found" description={`Nothing matches "${notFound}". Check the ID and try again.`} /></Card>
      ) : (
        <Card>
          <EmptyState icon={Search} title="Search for a payment" description="Transaction IDs appear in Telegram messages, the refund list and the ABA merchant app." />
        </Card>
      )}

      <FormModal
        open={resolveOpen}
        onClose={() => setResolveOpen(false)}
        title="Resolve unknown outcome"
        description="The machine did not report whether the water came out. Decide what happened."
        submitLabel="Save decision"
        submitting={busy}
        onSubmit={resolve}
      >
        <Field label="What happened?">
          <Select value={resolution} onChange={(e) => setResolution(e.target.value as 'dispensed' | 'refund')}>
            <option value="dispensed">The customer got the water</option>
            <option value="refund">The customer did not get the water (refund)</option>
          </Select>
        </Field>
        <Field label="Reason" hint="Recorded in the audit log.">
          <Textarea required maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Checked with the customer by phone." />
        </Field>
        <Field label="Override reason" hint="Only needed if the machine still has unsynced results.">
          <Input maxLength={500} value={override} onChange={(e) => setOverride(e.target.value)} />
        </Field>
        <Notice tone="neutral">This cannot be undone.</Notice>
      </FormModal>
    </>
  );
}

export default function Page() {
  return (
    <AppShell min="operator">
      <Payments />
    </AppShell>
  );
}
