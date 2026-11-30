// Display helpers: money, dates and human labels. Keep every page consistent.

export type Currency = 'USD' | 'KHR' | string;

/** Minor units -> "$0.15" / "1,000 ៛" */
export function money(minor: number | null | undefined, currency: Currency): string {
  const v = minor ?? 0;
  if (currency === 'USD') return `$${(v / 100).toFixed(2)}`;
  return `${Math.round(v).toLocaleString('en-US')} ៛`;
}

/** Major units (as typed by a person) -> minor units, without float drift */
export function toMinor(major: number, currency: Currency): number {
  return currency === 'USD' ? Math.round(major * 100) : Math.round(major);
}

/** Minor units -> number for an input field (0.15 for USD, 1000 for KHR) */
export function toMajor(minor: number, currency: Currency): number {
  return currency === 'USD' ? Number((minor / 100).toFixed(2)) : minor;
}

export function litres(ml: number): string {
  const l = ml / 1000;
  return `${l.toLocaleString('en-US', { maximumFractionDigits: 1 })} L`;
}

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function shortDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

/** "just now", "5 min ago", "3 h ago", "2 days ago" */
export function timeAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return 'never';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '—';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

/** SOME_CODE -> "Some code" (fallback for labels we do not know) */
export function humanize(code: string | null | undefined): string {
  if (!code) return '—';
  const s = code.replace(/[_.]+/g, ' ').toLowerCase().trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export type Tone = 'neutral' | 'blue' | 'green' | 'amber' | 'red' | 'violet';

export const PAYMENT_STATUS: Record<string, { label: string; tone: Tone }> = {
  PENDING: { label: 'Waiting for payment', tone: 'blue' },
  PAID: { label: 'Paid', tone: 'blue' },
  DISPENSED: { label: 'Dispensed', tone: 'green' },
  DISPENSE_UNKNOWN: { label: 'Outcome unknown', tone: 'amber' },
  EXPIRED: { label: 'Expired', tone: 'neutral' },
  CANCELLED: { label: 'Cancelled', tone: 'neutral' },
  FAILED: { label: 'Failed', tone: 'red' },
  REFUND_REVIEW: { label: 'Refund review', tone: 'amber' },
  REFUNDED: { label: 'Refunded', tone: 'violet' },
  REFUND_REJECTED: { label: 'Refund rejected', tone: 'neutral' },
};

export const REFUND_STATUS: Record<string, { label: string; tone: Tone }> = {
  open: { label: 'Open', tone: 'amber' },
  claimed: { label: 'In progress', tone: 'blue' },
  refunded: { label: 'Refunded', tone: 'green' },
  rejected: { label: 'Rejected', tone: 'neutral' },
  auto_failed: { label: 'Auto refund failed', tone: 'red' },
};

export const REFUND_REASON: Record<string, string> = {
  LATE_PAYMENT: 'Paid after the QR expired',
  DISPENSE_FAILED: 'Water not dispensed',
  DISPENSE_PARTIAL: 'Partly dispensed',
  DISPENSE_UNKNOWN: 'Outcome unknown',
};

export const ALERT_TYPE: Record<string, string> = {
  MACHINE_OFFLINE: 'Machine offline',
  CONFIG_REJECTED: 'Price update rejected',
  LATE_PAYMENT: 'Late payment',
  ABA_MISMATCH: 'ABA mismatch',
  DISPENSE_UNKNOWN: 'Dispense outcome unknown',
  ACCURACY_MISMATCH: 'Volume mismatch',
  PENDING_OUTCOMES_STUCK: 'Outcomes not synced',
  REFUND_REVIEW_OPENED: 'Refund needs review',
  REFUND_CASE_STALE: 'Refund waiting too long',
  RECONCILIATION_NEEDED: 'Reconciliation needed',
  SITE_CHECK_NEEDED: 'Site check needed',
  PAY_REQUEST_REJECTED: 'Payment requests rejected',
  OUTCOME_REJECTED: 'Outcome rejected',
};

/** Alert type -> label; machine faults arrive as FAULT_<CODE> */
export function alertLabel(type: string): string {
  if (ALERT_TYPE[type]) return ALERT_TYPE[type];
  if (type.startsWith('FAULT_')) return `Fault: ${humanize(type.slice(6))}`;
  return humanize(type);
}

export const SEVERITY_TONE: Record<string, Tone> = { critical: 'red', warning: 'amber', info: 'blue' };

export const ROLE_LABEL: Record<string, string> = { admin: 'Admin', operator: 'Operator', viewer: 'Viewer' };

/** Audit actions -> short sentences */
export function auditAction(action: string): string {
  const map: Record<string, string> = {
    'user.login': 'Signed in',
    'user.logout': 'Signed out',
    'user.create': 'Created user',
    'user.update': 'Updated user',
    'user.totp_enabled': 'Enabled 2-step login',
    'machine.provision': 'Added machine',
    'machine.update': 'Updated machine',
    'price.update': 'Changed prices',
    'machine.rotate_credentials': 'Rotated machine password',
    'machine.decommission': 'Retired machine',
    'refund.claim': 'Claimed refund',
    'refund.mark_refunded': 'Marked refunded',
    'refund.reject': 'Rejected refund',
    'refund.reopen': 'Reopened refund',
    'alert.acknowledge': 'Acknowledged alert',
    'alert.resolve': 'Resolved alert',
    'dispense.resolve_unknown': 'Resolved unknown dispense',
  };
  return map[action] ?? humanize(action);
}
