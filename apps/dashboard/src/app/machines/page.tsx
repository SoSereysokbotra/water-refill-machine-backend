'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, KeyRound, MoreHorizontal, Pencil, Plus, Power, Server, Trash2 } from 'lucide-react';
import { AppShell, RefreshButton, usePolling, useSession } from '../../components/app-shell';
import {
  Badge, Button, Card, EmptyState, Field, FormModal, IconButton, Input, Modal, MoneyInput, Mono, Notice, PageHeader, Select,
  StatusDot, Table, TableSkeleton, Td, Th, Tr, cn, errorText, useConfirm, useToast,
} from '../../components/ui';
import { api, MachineItem, MqttCredentials } from '../../lib/api';
import { money, timeAgo, toMajor, toMinor } from '../../lib/format';

const VOLUMES = [500, 750, 1000] as const;
type Prices = Record<(typeof VOLUMES)[number], number>; // major units in forms

function defaultPrices(currency: string): Prices {
  return currency === 'USD' ? { 500: 0.15, 750: 0.2, 1000: 0.25 } : { 500: 500, 750: 700, 1000: 1000 };
}

function RowMenu({ items }: { items: Array<{ label: string; icon: React.ComponentType<{ className?: string }>; onClick: () => void; danger?: boolean }> }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  return (
    <div ref={ref} className="relative inline-block text-left">
      <IconButton icon={MoreHorizontal} label="More actions" onClick={() => setOpen((o) => !o)} />
      {open && (
        <div className="absolute right-0 z-20 mt-1 w-52 rounded-lg bg-white py-1 shadow-lg ring-1 ring-slate-200">
          {items.map((i) => (
            <button
              key={i.label}
              onClick={() => {
                setOpen(false);
                i.onClick();
              }}
              className={cn('flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm', i.danger ? 'text-red-600 hover:bg-red-50' : 'text-slate-700 hover:bg-slate-50')}
            >
              <i.icon className="h-4 w-4 opacity-70" />
              {i.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function PriceFields({ prices, currency, onChange }: { prices: Prices; currency: string; onChange: (p: Prices) => void }) {
  return (
    <div className="grid grid-cols-3 gap-3">
      {VOLUMES.map((v) => (
        <Field key={v} label={`${v} mL`}>
          <MoneyInput required currency={currency} value={prices[v]} onChange={(n) => onChange({ ...prices, [v]: n })} />
        </Field>
      ))}
    </div>
  );
}

function CopyRow({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Field label={label}>
      <div className="flex gap-2">
        <Input readOnly value={value} className="font-mono" onFocus={(e) => e.target.select()} />
        <Button
          type="button"
          icon={copied ? Check : Copy}
          onClick={async () => {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
    </Field>
  );
}

function Machines() {
  const { can } = useSession();
  const isAdmin = can('admin');
  const toast = useToast();
  const confirm = useConfirm();
  const [machines, setMachines] = useState<MachineItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showRetired, setShowRetired] = useState(false);

  const [addOpen, setAddOpen] = useState(false);
  const [form, setForm] = useState({ id: '', name: '', location: '', currency: 'USD' as 'USD' | 'KHR', prices: defaultPrices('USD') });
  const [editing, setEditing] = useState<MachineItem | null>(null);
  const [editPrices, setEditPrices] = useState<Prices>(defaultPrices('USD'));
  const [credentials, setCredentials] = useState<({ machineId: string } & MqttCredentials) | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setMachines((await api.listMachines()).data);
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, []);
  const poll = usePolling(load);

  const minorPrices = (p: Prices, cur: string) => ({ 500: toMinor(p[500], cur), 750: toMinor(p[750], cur), 1000: toMinor(p[1000], cur) });

  const add = async () => {
    setBusy(true);
    try {
      const res = await api.provisionMachine({
        id: form.id.trim().toUpperCase(),
        name: form.name.trim(),
        location: form.location.trim() || undefined,
        currency: form.currency,
        prices: minorPrices(form.prices, form.currency),
      });
      setAddOpen(false);
      setCredentials({ machineId: res.data.machine.id, ...res.data.credentials });
      setForm({ id: '', name: '', location: '', currency: 'USD', prices: defaultPrices('USD') });
      await load();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const savePrices = async () => {
    if (!editing) return;
    setBusy(true);
    try {
      await api.updatePrices(editing.id, editing.currency, minorPrices(editPrices, editing.currency));
      toast.success(`Prices updated for ${editing.name}. The machine receives them when it is online.`);
      setEditing(null);
      await load();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (m: MachineItem) => {
    const ok = await confirm(
      m.enabled
        ? { title: `Disable ${m.name}?`, description: 'Customers cannot pay at this machine until you enable it again.', confirmLabel: 'Disable', danger: true }
        : { title: `Enable ${m.name}?`, description: 'Customers can pay at this machine again.', confirmLabel: 'Enable' },
    );
    if (!ok) return;
    try {
      await api.toggleMachine(m.id, !m.enabled);
      toast.success(`${m.name} ${m.enabled ? 'disabled' : 'enabled'}.`);
      await load();
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const rotate = async (m: MachineItem) => {
    const ok = await confirm({
      title: 'Create a new machine password?',
      description: `The old MQTT password of ${m.id} stops working. You must update the EMQX user and the ESP32 secrets.`,
      confirmLabel: 'Create new password',
      danger: true,
    });
    if (!ok) return;
    try {
      const res = await api.rotateCredentials(m.id);
      setCredentials({ machineId: m.id, ...res.data });
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const retire = async (m: MachineItem) => {
    const ok = await confirm({
      title: `Retire ${m.name}?`,
      description: 'The machine is removed from service for good. Sales history is kept. This cannot be undone.',
      confirmLabel: 'Retire machine',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.decommissionMachine(m.id);
      toast.success(`${m.name} retired.`);
      await load();
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const visible = (machines ?? []).filter((m) => showRetired || !m.decommissionedAt);
  const retiredCount = (machines ?? []).filter((m) => m.decommissionedAt).length;

  return (
    <>
      <PageHeader
        title="Machines"
        description="Status, prices and access of every refill machine."
        actions={
          <>
            <RefreshButton {...poll} onRefresh={poll.refresh} />
            {isAdmin && (
              <Button variant="primary" icon={Plus} onClick={() => setAddOpen(true)}>
                Add machine
              </Button>
            )}
          </>
        }
      />

      {error && <div className="mb-4"><Notice tone="red" title="Could not load machines">{error}</Notice></div>}

      <Card>
        {!machines ? (
          <TableSkeleton />
        ) : visible.length === 0 ? (
          <EmptyState icon={Server} title="No machines yet" description="Add your first machine to start selling water." action={isAdmin && <Button variant="primary" icon={Plus} onClick={() => setAddOpen(true)}>Add machine</Button>} />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Machine</Th>
                <Th>Status</Th>
                <Th align="right">500 mL</Th>
                <Th align="right">750 mL</Th>
                <Th align="right">1000 mL</Th>
                <Th className="w-12" />
              </tr>
            </thead>
            <tbody>
              {visible.map((m) => {
                const retired = !!m.decommissionedAt;
                const p = m.pricesMinor ?? {};
                return (
                  <Tr key={m.id} className={retired ? 'opacity-60' : undefined}>
                    <Td>
                      <p className="font-medium text-slate-900">{m.name}</p>
                      <p className="text-xs text-slate-500">
                        <Mono className="text-xs text-slate-500">{m.id}</Mono>
                        {m.location ? ` · ${m.location}` : ''}
                      </p>
                    </Td>
                    <Td>
                      <div className="flex flex-wrap items-center gap-2">
                        {retired ? (
                          <Badge>Retired</Badge>
                        ) : (
                          <>
                            <span className="inline-flex items-center gap-1.5 text-sm">
                              <StatusDot tone={m.online ? 'green' : 'neutral'} />
                              {m.online ? 'Online' : 'Offline'}
                            </span>
                            {!m.enabled && <Badge tone="amber">Disabled</Badge>}
                            {m.pendingOutcomes > 0 && <Badge tone="amber">{m.pendingOutcomes} unsynced</Badge>}
                          </>
                        )}
                      </div>
                      {!retired && !m.online && <p className="mt-0.5 text-xs text-slate-500">{m.lastSeenAt ? `Last seen ${timeAgo(m.lastSeenAt)}` : 'Never connected'}</p>}
                    </Td>
                    {VOLUMES.map((v) => (
                      <Td key={v} align="right" className="tabular-nums">
                        {p[v] !== undefined ? money(p[v], m.currency) : <span className="text-slate-400">—</span>}
                      </Td>
                    ))}
                    <Td align="right">
                      {isAdmin && !retired && (
                        <RowMenu
                          items={[
                            { label: 'Edit prices', icon: Pencil, onClick: () => { setEditing(m); setEditPrices({ 500: toMajor(p[500] ?? 0, m.currency), 750: toMajor(p[750] ?? 0, m.currency), 1000: toMajor(p[1000] ?? 0, m.currency) }); } },
                            { label: m.enabled ? 'Disable' : 'Enable', icon: Power, onClick: () => void toggle(m) },
                            { label: 'New machine password', icon: KeyRound, onClick: () => void rotate(m) },
                            { label: 'Retire machine', icon: Trash2, onClick: () => void retire(m), danger: true },
                          ]}
                        />
                      )}
                    </Td>
                  </Tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </Card>

      {retiredCount > 0 && (
        <button onClick={() => setShowRetired((s) => !s)} className="mt-3 text-xs text-slate-500 hover:text-slate-800">
          {showRetired ? 'Hide' : 'Show'} {retiredCount} retired machine{retiredCount > 1 ? 's' : ''}
        </button>
      )}

      <FormModal open={addOpen} onClose={() => setAddOpen(false)} title="Add machine" description="You get a one-time MQTT password for the machine afterwards." submitLabel="Add machine" submitting={busy} onSubmit={add} size="lg">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Machine ID" hint="For example WRM-003">
            <Input required autoFocus pattern="WRM-[0-9]{3,6}" title="WRM- followed by 3 to 6 digits" placeholder="WRM-003" value={form.id} onChange={(e) => setForm({ ...form, id: e.target.value })} className="font-mono uppercase" />
          </Field>
          <Field label="Currency">
            <Select value={form.currency} onChange={(e) => { const c = e.target.value as 'USD' | 'KHR'; setForm({ ...form, currency: c, prices: defaultPrices(c) }); }}>
              <option value="USD">US dollar</option>
              <option value="KHR">Cambodian riel</option>
            </Select>
          </Field>
        </div>
        <Field label="Name"><Input required placeholder="Library entrance" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
        <Field label="Location" hint="Optional"><Input placeholder="Building A, ground floor" value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} /></Field>
        <PriceFields prices={form.prices} currency={form.currency} onChange={(p) => setForm({ ...form, prices: p })} />
      </FormModal>

      <FormModal open={!!editing} onClose={() => setEditing(null)} title={`Prices · ${editing?.name ?? ''}`} description="The machine shows the new prices as soon as it is online." submitLabel="Save prices" submitting={busy} onSubmit={savePrices}>
        {editing && <PriceFields prices={editPrices} currency={editing.currency} onChange={setEditPrices} />}
      </FormModal>

      <Modal
        open={!!credentials}
        onClose={() => setCredentials(null)}
        title={`Machine password · ${credentials?.machineId ?? ''}`}
        description="Shown only once. Save it before closing."
        size="lg"
        footer={<Button variant="primary" onClick={() => setCredentials(null)}>Done, I saved it</Button>}
      >
        {credentials && (
          <div className="space-y-4">
            <CopyRow label="Username" value={credentials.username} />
            <CopyRow label="Password" value={credentials.password} />
            {credentials.brokerSetup?.length > 0 && (
              <div className="rounded-lg bg-slate-50 p-4 ring-1 ring-inset ring-slate-200">
                <p className="mb-2 text-xs font-medium text-slate-700">Next steps</p>
                <ol className="list-decimal space-y-1.5 pl-4 text-xs text-slate-600">
                  {credentials.brokerSetup.map((s) => <li key={s}>{s}</li>)}
                </ol>
              </div>
            )}
          </div>
        )}
      </Modal>
    </>
  );
}

export default function Page() {
  return (
    <AppShell>
      <Machines />
    </AppShell>
  );
}
