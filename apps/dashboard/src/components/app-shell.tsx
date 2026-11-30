'use client';

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  BarChart3,
  Bell,
  CreditCard,
  Droplets,
  LayoutGrid,
  LogOut,
  Menu,
  RefreshCw,
  Server,
  Undo2,
  Users,
  X,
} from 'lucide-react';
import { api, Role, User } from '../lib/api';
import { ROLE_LABEL, timeAgo } from '../lib/format';
import { cn, EmptyState, IconButton } from './ui';
import { ShieldOff } from 'lucide-react';

/* ----------------------------------------------------------------------------- Session */

const RANK: Record<Role, number> = { viewer: 0, operator: 1, admin: 2 };

interface Session {
  user: User;
  can: (min: Role) => boolean;
}
const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error('useSession outside AppShell');
  return s;
}

/* ----------------------------------------------------------------------------- Polling */

/** Loads now, again when `deps` change, and every `everyMs` while the tab is visible. */
export function usePolling(load: () => Promise<void>, deps: React.DependencyList = [], everyMs = 10_000) {
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [, tick] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await loadRef.current();
      setUpdatedAt(new Date().toISOString());
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, everyMs);
    const clock = setInterval(() => tick((n) => n + 1), 15_000);
    return () => {
      clearInterval(id);
      clearInterval(clock);
    };
  }, [refresh, everyMs, ...deps]);

  return { updatedAt, refreshing, refresh };
}

export function RefreshButton({ updatedAt, refreshing, onRefresh }: { updatedAt: string | null; refreshing: boolean; onRefresh: () => void }) {
  return (
    <button
      onClick={onRefresh}
      className="inline-flex h-9 items-center gap-2 rounded-lg px-2.5 text-xs text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800"
      title="Refreshes automatically every 10 seconds"
    >
      <RefreshCw className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')} />
      {updatedAt ? `Updated ${timeAgo(updatedAt)}` : 'Loading…'}
    </button>
  );
}

/* ----------------------------------------------------------------------------- Navigation */

type NavItem = { href: string; label: string; icon: React.ComponentType<{ className?: string }>; min: Role; badge?: 'refunds' | 'alerts' };
const NAV: Array<{ section: string; items: NavItem[] }> = [
  {
    section: 'Operations',
    items: [
      { href: '/', label: 'Overview', icon: LayoutGrid, min: 'viewer' },
      { href: '/machines', label: 'Machines', icon: Server, min: 'viewer' },
      { href: '/alerts', label: 'Alerts', icon: Bell, min: 'operator', badge: 'alerts' },
    ],
  },
  {
    section: 'Money',
    items: [
      { href: '/payments', label: 'Payments', icon: CreditCard, min: 'operator' },
      { href: '/refunds', label: 'Refunds', icon: Undo2, min: 'operator', badge: 'refunds' },
      { href: '/reports', label: 'Reports', icon: BarChart3, min: 'viewer' },
    ],
  },
  { section: 'Settings', items: [{ href: '/users', label: 'Users', icon: Users, min: 'admin' }] },
];

function Brand() {
  return (
    <Link href="/" className="flex items-center gap-2.5">
      <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-600 text-white">
        <Droplets className="h-4 w-4" />
      </span>
      <span className="leading-tight">
        <span className="block text-sm font-semibold text-slate-900">Water Refill</span>
        <span className="block text-xs text-slate-500">Operations</span>
      </span>
    </Link>
  );
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');
}

function Sidebar({ session, counts, onNavigate }: { session: Session; counts: { refunds: number; alerts: number }; onNavigate?: () => void }) {
  const pathname = usePathname();
  const router = useRouter();

  const logout = async () => {
    await api.logout().catch(() => undefined);
    router.push('/login');
  };

  return (
    <div className="flex h-full flex-col">
      <div className="px-5 py-5">
        <Brand />
      </div>
      <nav className="flex-1 space-y-6 overflow-y-auto px-3">
        {NAV.map((group) => {
          const items = group.items.filter((i) => session.can(i.min));
          if (!items.length) return null;
          return (
            <div key={group.section}>
              <p className="px-3 pb-1.5 text-[11px] font-medium uppercase tracking-wider text-slate-400">{group.section}</p>
              <div className="space-y-0.5">
                {items.map((item) => {
                  const active = item.href === '/' ? pathname === '/' : pathname.startsWith(item.href);
                  const count = item.badge ? counts[item.badge] : 0;
                  const Icon = item.icon;
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      onClick={onNavigate}
                      className={cn(
                        'group flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors',
                        active ? 'bg-slate-100 font-medium text-slate-900' : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900',
                      )}
                    >
                      <Icon className={cn('h-4 w-4', active ? 'text-blue-600' : 'text-slate-400 group-hover:text-slate-500')} />
                      <span className="flex-1">{item.label}</span>
                      {count > 0 && (
                        <span
                          className={cn(
                            'rounded-full px-1.5 text-[11px] font-medium tabular-nums',
                            item.badge === 'alerts' ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-800',
                          )}
                        >
                          {count}
                        </span>
                      )}
                    </Link>
                  );
                })}
              </div>
            </div>
          );
        })}
      </nav>
      <div className="border-t border-slate-100 p-3">
        <div className="flex items-center gap-3 rounded-lg px-2 py-2">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xs font-medium text-slate-600">
            {initials(session.user.name)}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-slate-900">{session.user.name}</p>
            <p className="truncate text-xs text-slate-500">{ROLE_LABEL[session.user.role]}</p>
          </div>
          <IconButton icon={LogOut} label="Sign out" onClick={logout} />
        </div>
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------------------- Shell */

export function AppShell({ children, min = 'viewer' }: { children: React.ReactNode; min?: Role }) {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [counts, setCounts] = useState({ refunds: 0, alerts: 0 });

  useEffect(() => {
    api
      .getMe()
      .then((r) => setUser(r.data))
      .catch(() => router.replace('/login'));
  }, [router]);

  const session: Session | null = user ? { user, can: (m: Role) => RANK[user.role] >= RANK[m] } : null;
  const isOperator = !!session?.can('operator');

  useEffect(() => {
    if (!isOperator) return;
    const load = async () => {
      const [r, a] = await Promise.allSettled([api.getRefundsReport('open'), api.listAlerts('active')]);
      setCounts({
        refunds: r.status === 'fulfilled' ? r.value.data.summary.statusCounts.open : 0,
        alerts: a.status === 'fulfilled' ? a.value.data.length : 0,
      });
    };
    void load();
    const id = setInterval(load, 30_000);
    return () => clearInterval(id);
  }, [isOperator]);

  if (!session) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Droplets className="h-6 w-6 animate-pulse text-blue-600" />
      </div>
    );
  }

  return (
    <SessionContext.Provider value={session}>
      <div className="min-h-screen bg-slate-50">
        {/* Desktop sidebar */}
        <aside className="fixed inset-y-0 left-0 hidden w-60 border-r border-slate-200/80 bg-white lg:block">
          <Sidebar session={session} counts={counts} />
        </aside>

        {/* Mobile top bar + drawer */}
        <div className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-slate-200/80 bg-white/90 px-4 backdrop-blur lg:hidden">
          <Brand />
          <IconButton icon={Menu} label="Open menu" onClick={() => setMobileOpen(true)} />
        </div>
        {mobileOpen && (
          <div className="fixed inset-0 z-40 lg:hidden">
            <div className="absolute inset-0 bg-slate-900/30" onClick={() => setMobileOpen(false)} />
            <aside className="absolute inset-y-0 left-0 w-72 bg-white shadow-xl">
              <IconButton icon={X} label="Close menu" onClick={() => setMobileOpen(false)} className="absolute right-3 top-4" />
              <Sidebar session={session} counts={counts} onNavigate={() => setMobileOpen(false)} />
            </aside>
          </div>
        )}

        <main className="lg:pl-60">
          <div className="mx-auto w-full max-w-[1600px] px-4 py-6 sm:px-6 lg:px-10 lg:py-8">
            {session.can(min) ? (
              children
            ) : (
              <EmptyState icon={ShieldOff} title="No access" description="Your role cannot open this page. Ask an admin if you need it." />
            )}
          </div>
        </main>
      </div>
    </SessionContext.Provider>
  );
}
