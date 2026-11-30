'use client';

import React, { useCallback, useState } from 'react';
import Link from 'next/link';
import { Inbox } from 'lucide-react';
import { AppShell, RefreshButton, usePolling, useSession } from '../../components/app-shell';
import {
  Badge, Button, Card, EmptyState, Field, FormModal, Input, MoneyInput, Mono, Notice, PageHeader, Segmented, Select,
  StatusDot, Table, TableSkeleton, Td, Textarea, Th, Tr, errorText, useToast,
} from '../../components/ui';
import { api, RefundCaseItem, RefundsReportResponse } from '../../lib/api';
import { dateTime, money, REFUND_REASON, REFUND_STATUS, timeAgo, toMajor, toMinor } from '../../lib/format';

type Filter = 'open' | 'claimed' | 'refunded' | 'rejected' | 'all';
type Dialog = { kind: 'refund' | 'reject' | 'reopen'; item: RefundCaseItem } | null;

function Refunds() {
  const { user, can } = useSession();
  const isAdmin = can('admin');
  const toast = useToast();
  const [report, setReport] = useState<RefundsReportResponse | null>(null);
  const [filter, setFilter] = useState<Filter>('open');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [dialog, setDialog] = useState<Dialog>(null);
  const [method, setMethod] = useState('aba_portal');
  const [reference, setReference] = useState('');
  const [amount, setAmount] = useState(0);
  const [reason, setReason] = useState('');
  const [override, setOverride] = useState('');

  const load = useCallback(async () => {
    try {
      setReport((await api.getRefundsReport(filter === 'all' ? undefined : filter)).data);
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, [filter]);
  const poll = usePolling(load, [filter]);

  const run = async (key: string, fn: () => Promise<unknown>, done: string) => {
    setBusy(key);
    try {
      await fn();
      toast.success(done);
      setDialog(null);
      await load();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const open = (kind: 'refund' | 'reject' | 'reopen', item: RefundCaseItem) => {
    setMethod('aba_portal');
    setReference('');
    setAmount(toMajor(item.suggestedAmountMinor || item.amountMinor, item.currency));
    setReason('');
    setOverride('');
    setDialog({ kind, item });
  };

  const c = report?.summary.statusCounts;
  const items = report?.items ?? [];
  const blocked = items.some((i) => ['open', 'claimed'].includes(i.refundStatus) && i.machinePendingOutcomes > 0);
  const d = dialog?.item;

  return (
    <>
      <PageHeader
        title="Refunds"
        description="Customers who paid but did not get (all) their water."
        actions={<RefreshButton {...poll} onRefresh={poll.refresh} />}
      />

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Segmented<Filter>
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'open', label: 'Open', count: c?.open },
            { value: 'claimed', label: 'In progress', count: c?.claimed },
            { value: 'refunded', label: 'Refunded' },
            { value: 'rejected', label: 'Rejected' },
            { value: 'all', label: 'All' },
          ]}
        />
        {report && (report.summary.amounts.usd.pendingMinor > 0 || report.summary.amounts.khr.pendingMinor > 0) && (
          <p className="text-sm text-slate-500">
            To return:{' '}
            <span className="font-medium text-slate-900 tabular-nums">
              {[report.summary.amounts.usd.pendingMinor > 0 && money(report.summary.amounts.usd.pendingMinor, 'USD'), report.summary.amounts.khr.pendingMinor > 0 && money(report.summary.amounts.khr.pendingMinor, 'KHR')].filter(Boolean).join(' + ')}
            </span>
          </p>
        )}
      </div>

      {error && <div className="mb-4"><Notice tone="red" title="Could not load refunds">{error}</Notice></div>}
      {blocked && (
        <div className="mb-4">
          <Notice tone="amber" title="Some machines have unsynced results">
            Wait until the machine is back online before refunding, so the customer is not refunded for water they received. Admins can override with a reason.
          </Notice>
        </div>
      )}

      <Card>
        {!report ? (
          <TableSkeleton />
        ) : items.length === 0 ? (
          <EmptyState icon={Inbox} title={filter === 'open' ? 'No refunds waiting' : 'Nothing here'} description={filter === 'open' ? 'New cases appear here automatically.' : undefined} />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Payment</Th>
                <Th>Machine</Th>
                <Th>Reason</Th>
                <Th align="right">Amount</Th>
                <Th>Status</Th>
                <Th align="right" />
              </tr>
            </thead>
            <tbody>
              {items.map((rc) => {
                const st = REFUND_STATUS[rc.refundStatus] ?? { label: rc.refundStatus, tone: 'neutral' as const };
                const active = rc.refundStatus === 'open' || rc.refundStatus === 'claimed';
                return (
                  <Tr key={rc.tranId}>
                    <Td>
                      <Link href={`/payments?tranId=${rc.tranId}`} className="hover:text-blue-600"><Mono>{rc.tranId}</Mono></Link>
                      <p className="text-xs text-slate-500" title={dateTime(rc.createdAt)}>{timeAgo(rc.createdAt)}</p>
                    </Td>
                    <Td>
                      <span className="inline-flex items-center gap-1.5"><StatusDot tone={rc.machineOnline ? 'green' : 'neutral'} />{rc.machineId}</span>
                      {rc.machinePendingOutcomes > 0 && <p className="text-xs text-amber-700">{rc.machinePendingOutcomes} unsynced</p>}
                    </Td>
                    <Td className="text-slate-600">
                      {REFUND_REASON[rc.refundReason] ?? rc.refundReason}
                      {rc.decisionReason && <p className="max-w-[16rem] truncate text-xs text-slate-400" title={rc.decisionReason}>{rc.decisionReason}</p>}
                    </Td>
                    <Td align="right" className="tabular-nums">
                      {rc.refundStatus === 'refunded' && rc.refundedAmountMinor !== null ? money(rc.refundedAmountMinor, rc.currency) : money(rc.suggestedAmountMinor || rc.amountMinor, rc.currency)}
                      {rc.suggestedAmountMinor > 0 && rc.suggestedAmountMinor !== rc.amountMinor && rc.refundStatus !== 'refunded' && (
                        <p className="text-xs text-slate-400">of {money(rc.amountMinor, rc.currency)}</p>
                      )}
                    </Td>
                    <Td>
                      <Badge tone={st.tone}>{st.label}</Badge>
                      {rc.refundStatus === 'claimed' && (
                        <p className="mt-0.5 text-xs text-slate-500">by {rc.claimantId === user.id ? 'you' : 'another operator'}</p>
                      )}
                    </Td>
                    <Td align="right">
                      <div className="flex justify-end gap-2 whitespace-nowrap">
                        {rc.refundStatus === 'open' && (
                          <Button size="sm" loading={busy === rc.tranId + 'claim'} onClick={() => run(rc.tranId + 'claim', () => api.claimRefund(rc.tranId), 'Claimed. Others now see it as in progress.')}>
                            Claim
                          </Button>
                        )}
                        {isAdmin && active && (
                          <>
                            <Button size="sm" variant="ghost" onClick={() => open('reject', rc)}>Reject</Button>
                            <Button size="sm" variant="primary" onClick={() => open('refund', rc)}>Mark refunded</Button>
                          </>
                        )}
                        {isAdmin && (rc.refundStatus === 'rejected' || rc.refundStatus === 'auto_failed') && (
                          <Button size="sm" onClick={() => open('reopen', rc)}>Reopen</Button>
                        )}
                      </div>
                    </Td>
                  </Tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </Card>

      <FormModal
        open={dialog?.kind === 'refund'}
        onClose={() => setDialog(null)}
        title="Mark as refunded"
        description={d && <>Record a refund you already sent for <Mono>{d.tranId}</Mono> ({money(d.amountMinor, d.currency)} paid).</>}
        submitLabel="Mark refunded"
        submitting={busy === 'refund'}
        onSubmit={() => d && run('refund', () => api.markRefunded(d.tranId, { method, reference: reference.trim(), amountMinor: toMinor(amount, d.currency), adminOverrideReason: override.trim() || undefined }), 'Marked as refunded.')}
      >
        <div className="grid grid-cols-2 gap-3">
          <Field label="Refunded via">
            <Select value={method} onChange={(e) => setMethod(e.target.value)}>
              <option value="aba_portal">ABA merchant app</option>
              <option value="bank_transfer">Bank transfer</option>
              <option value="cash">Cash</option>
            </Select>
          </Field>
          <Field label="Amount">{d && <MoneyInput required currency={d.currency} value={amount} onChange={setAmount} max={toMajor(d.amountMinor, d.currency)} />}</Field>
        </div>
        <Field label="Reference" hint="ABA refund ID or receipt number">
          <Input required maxLength={128} value={reference} onChange={(e) => setReference(e.target.value)} className="font-mono" />
        </Field>
        {d && d.machinePendingOutcomes > 0 && (
          <Field label="Override reason" hint={`${d.machineId} still has ${d.machinePendingOutcomes} unsynced result(s). Explain why it is safe to refund now.`}>
            <Input required maxLength={500} value={override} onChange={(e) => setOverride(e.target.value)} />
          </Field>
        )}
      </FormModal>

      <FormModal
        open={dialog?.kind === 'reject' || dialog?.kind === 'reopen'}
        onClose={() => setDialog(null)}
        title={dialog?.kind === 'reject' ? 'Reject refund' : 'Reopen refund'}
        description={dialog?.kind === 'reject' ? 'The customer will not get money back.' : 'The case goes back to the open list.'}
        submitLabel={dialog?.kind === 'reject' ? 'Reject' : 'Reopen'}
        submitVariant={dialog?.kind === 'reject' ? 'danger' : 'primary'}
        submitting={busy === 'decision'}
        onSubmit={() =>
          d && run('decision', () => (dialog?.kind === 'reject' ? api.rejectRefund(d.tranId, reason.trim()) : api.reopenRefund(d.tranId, reason.trim())), dialog?.kind === 'reject' ? 'Refund rejected.' : 'Refund reopened.')
        }
      >
        <Field label="Reason" hint="Recorded in the audit log.">
          <Textarea required autoFocus maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </FormModal>
    </>
  );
}

export default function Page() {
  return (
    <AppShell min="operator">
      <Refunds />
    </AppShell>
  );
}
