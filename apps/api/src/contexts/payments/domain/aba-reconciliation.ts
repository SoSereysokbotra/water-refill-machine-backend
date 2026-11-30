import { TransactionDetail } from './ports/payment-gateway.port';
import { Currency, PaymentStatus } from './payment.types';

/**
 * Nightly money check: our payment row vs ABA transaction-detail.
 * Each issue is a short code; the alert message explains it.
 */
export type AbaIssue =
  | 'ABA_NOT_PAID' //            we took the money (paid / water / refund flow) but ABA shows no payment
  | 'ABA_PAID_NOT_RECORDED' //   ABA shows a payment we recorded as not paid (late payment)
  | 'AMOUNT_MISMATCH' //         ABA amount differs from ours
  | 'CURRENCY_MISMATCH'
  | 'REFUND_NOT_AT_ABA' //       we marked it refunded but ABA shows no refund
  | 'REFUND_AMOUNT_MISMATCH' //  refund amounts differ
  | 'REFUNDED_AT_ABA_ONLY'; //   ABA shows a refund our system does not know about

export interface AbaCheckCandidate {
  tranId: string;
  machineId: string;
  status: PaymentStatus;
  amountMinor: number;
  currency: Currency;
  refundedAmountMinor: number | null;
}

const MONEY_TAKEN: PaymentStatus[] = ['PAID', 'DISPENSED', 'DISPENSE_UNKNOWN', 'REFUND_REVIEW', 'REFUND_REJECTED', 'REFUNDED'];
const NOT_PAID: PaymentStatus[] = ['EXPIRED', 'CANCELLED', 'FAILED'];

/** ABA amounts are major units: USD 0.15 -> 15 cents, KHR 1000 -> 1000 */
export function toMinor(amount: number | undefined, currency: Currency): number {
  if (amount === undefined || Number.isNaN(amount)) return 0;
  return currency === 'USD' ? Math.round(amount * 100) : Math.round(amount);
}

export function abaWasPaid(d: TransactionDetail): boolean {
  if (!d.found) return false;
  return d.paymentStatusCode === 0 || d.paymentStatusCode === 4 || (d.refundAmount ?? 0) > 0;
}

export function compareWithAba(p: AbaCheckCandidate, d: TransactionDetail): AbaIssue[] {
  const issues: AbaIssue[] = [];
  const paid = abaWasPaid(d);
  const abaRefund = toMinor(d.refundAmount, p.currency);

  if (MONEY_TAKEN.includes(p.status) && !paid) issues.push('ABA_NOT_PAID');
  if (NOT_PAID.includes(p.status) && paid) issues.push('ABA_PAID_NOT_RECORDED');

  if (paid) {
    if (d.currency && d.currency.toUpperCase() !== p.currency) issues.push('CURRENCY_MISMATCH');
    else if (toMinor(d.paymentAmount, p.currency) !== p.amountMinor) issues.push('AMOUNT_MISMATCH');
  }

  if (p.status === 'REFUNDED') {
    const expected = p.refundedAmountMinor ?? p.amountMinor;
    if (abaRefund === 0) issues.push('REFUND_NOT_AT_ABA');
    else if (abaRefund !== expected) issues.push('REFUND_AMOUNT_MISMATCH');
  } else if (abaRefund > 0) {
    issues.push('REFUNDED_AT_ABA_ONLY');
  }

  return issues;
}

/** Issues where money may be lost or given away: Telegram alert as critical */
export const CRITICAL_ABA_ISSUES: AbaIssue[] = ['ABA_NOT_PAID', 'AMOUNT_MISMATCH', 'CURRENCY_MISMATCH', 'REFUND_NOT_AT_ABA'];
