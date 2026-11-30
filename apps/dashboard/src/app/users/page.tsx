'use client';

import React, { useCallback, useState } from 'react';
import { History, Plus, Users as UsersIcon } from 'lucide-react';
import { AppShell, RefreshButton, usePolling, useSession } from '../../components/app-shell';
import {
  Badge, Button, Card, EmptyState, Field, FormModal, Input, Mono, Notice, PageHeader, Segmented, Select, Table, TableSkeleton,
  Td, Th, Tr, errorText, useConfirm, useToast,
} from '../../components/ui';
import { api, AuditLogRow, Role, User } from '../../lib/api';
import { auditAction, dateTime, ROLE_LABEL, timeAgo } from '../../lib/format';

const ROLE_HELP: Record<Role, string> = {
  viewer: 'Sees overview, machines and reports',
  operator: 'Also handles alerts, payments and claims refunds',
  admin: 'Full access: prices, refunds, users',
};

function UsersPage() {
  const { user: me } = useSession();
  const toast = useToast();
  const confirm = useConfirm();
  const [tab, setTab] = useState<'users' | 'activity'>('users');
  const [users, setUsers] = useState<User[] | null>(null);
  const [logs, setLogs] = useState<AuditLogRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [form, setForm] = useState({ name: '', email: '', password: '', role: 'operator' as Role });
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [u, l] = await Promise.all([api.listUsers(), api.listAuditLogs({ limit: 100 })]);
      setUsers(u.data);
      setLogs(l.data);
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, []);
  const poll = usePolling(load, [], 30_000);

  const names = new Map((users ?? []).map((u) => [u.id, u.name]));
  const who = (id: string) => (id === me.id ? 'You' : names.get(id) ?? (id === 'system' ? 'System' : id.startsWith('usr-admin-key') ? 'Admin key' : 'Unknown user'));

  const add = async () => {
    setBusy(true);
    try {
      await api.createUser({ ...form, email: form.email.trim(), name: form.name.trim() });
      toast.success(`${form.name} can now sign in.`);
      setAddOpen(false);
      setForm({ name: '', email: '', password: '', role: 'operator' });
      await load();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const changeRole = async (u: User, role: Role) => {
    if (!(await confirm({ title: `Make ${u.name} ${ROLE_LABEL[role].toLowerCase()}?`, description: ROLE_HELP[role], confirmLabel: 'Change role' }))) return;
    try {
      await api.updateUser(u.id, { role });
      toast.success(`${u.name} is now ${ROLE_LABEL[role].toLowerCase()}.`);
      await load();
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const toggle = async (u: User) => {
    const enable = u.enabled === false;
    if (!(await confirm({ title: `${enable ? 'Enable' : 'Disable'} ${u.name}?`, description: enable ? 'They can sign in again.' : 'They are signed out and cannot sign in.', confirmLabel: enable ? 'Enable' : 'Disable', danger: !enable }))) return;
    try {
      await api.updateUser(u.id, { enabled: enable });
      toast.success(`${u.name} ${enable ? 'enabled' : 'disabled'}.`);
      await load();
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  return (
    <>
      <PageHeader
        title="Users"
        description="Who can sign in, what they may do, and what they did."
        actions={
          <>
            <RefreshButton {...poll} onRefresh={poll.refresh} />
            <Button variant="primary" icon={Plus} onClick={() => setAddOpen(true)}>Add user</Button>
          </>
        }
      />

      <div className="mb-4">
        <Segmented value={tab} onChange={setTab} options={[{ value: 'users', label: 'Users', count: users?.length }, { value: 'activity', label: 'Activity' }]} />
      </div>

      {error && <div className="mb-4"><Notice tone="red" title="Could not load users">{error}</Notice></div>}

      {tab === 'users' ? (
        <Card>
          {!users ? (
            <TableSkeleton />
          ) : users.length === 0 ? (
            <EmptyState icon={UsersIcon} title="No users" />
          ) : (
            <Table>
              <thead>
                <tr><Th>Name</Th><Th>Role</Th><Th>Sign-in</Th><Th align="right" /></tr>
              </thead>
              <tbody>
                {users.map((u) => {
                  const self = u.id === me.id;
                  return (
                    <Tr key={u.id} className={u.enabled === false ? 'opacity-60' : undefined}>
                      <Td>
                        <p className="font-medium text-slate-900">{u.name}{self && <span className="ml-1.5 text-xs font-normal text-slate-400">(you)</span>}</p>
                        <p className="text-xs text-slate-500">{u.email}</p>
                      </Td>
                      <Td>
                        {self ? (
                          <span className="text-sm text-slate-700">{ROLE_LABEL[u.role]}</span>
                        ) : (
                          <Select value={u.role} onChange={(e) => void changeRole(u, e.target.value as Role)} className="h-8 w-36 text-sm">
                            <option value="viewer">Viewer</option>
                            <option value="operator">Operator</option>
                            <option value="admin">Admin</option>
                          </Select>
                        )}
                      </Td>
                      <Td>
                        <div className="flex flex-wrap gap-1.5">
                          {u.enabled === false ? <Badge>Disabled</Badge> : <Badge tone="green">Active</Badge>}
                          {u.totpEnabled && <Badge tone="blue">2-step</Badge>}
                        </div>
                      </Td>
                      <Td align="right">
                        {!self && (
                          <Button size="sm" variant="ghost" onClick={() => void toggle(u)}>{u.enabled === false ? 'Enable' : 'Disable'}</Button>
                        )}
                      </Td>
                    </Tr>
                  );
                })}
              </tbody>
            </Table>
          )}
        </Card>
      ) : (
        <Card>
          {!logs ? (
            <TableSkeleton />
          ) : logs.length === 0 ? (
            <EmptyState icon={History} title="No activity yet" />
          ) : (
            <Table>
              <thead>
                <tr><Th>When</Th><Th>Who</Th><Th>What</Th><Th>Details</Th></tr>
              </thead>
              <tbody>
                {logs.map((l) => (
                  <Tr key={l.id}>
                    <Td className="whitespace-nowrap text-slate-500"><span title={dateTime(l.at)}>{timeAgo(l.at)}</span></Td>
                    <Td className="whitespace-nowrap">{who(l.actorId)}</Td>
                    <Td className="whitespace-nowrap text-slate-900">{auditAction(l.action)}</Td>
                    <Td>
                      {l.entityType === 'user' ? <span className="text-sm text-slate-600">{names.get(l.entityId) ?? 'Unknown user'}</span> : l.entityType !== 'session' && <Mono className="text-xs text-slate-500">{l.entityId}</Mono>}
                      {l.reason && <p className="max-w-md truncate text-xs text-slate-500" title={l.reason}>{l.reason}</p>}
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      )}

      <FormModal open={addOpen} onClose={() => setAddOpen(false)} title="Add user" description="Share the password with them in person; they can sign in right away." submitLabel="Add user" submitting={busy} onSubmit={add}>
        <Field label="Name"><Input required autoFocus maxLength={100} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
        <Field label="Email"><Input required type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
        <Field label="Password" hint="At least 8 characters"><Input required type="password" minLength={8} autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
        <Field label="Role" hint={ROLE_HELP[form.role]}>
          <Select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}>
            <option value="viewer">Viewer</option>
            <option value="operator">Operator</option>
            <option value="admin">Admin</option>
          </Select>
        </Field>
      </FormModal>
    </>
  );
}

export default function Page() {
  return (
    <AppShell min="admin">
      <UsersPage />
    </AppShell>
  );
}
