import { describe, expect, it } from 'vitest';
import { compareWithAba, AbaCheckCandidate, toMinor } from '../src/contexts/payments/domain/aba-reconciliation';
import { AbaDailyReconcileSweep } from '../src/contexts/payments/application/sweeps/aba-daily-reconcile.sweep';
import { PayWayGatewayAdapter } from '../src/contexts/payments/infrastructure/gateways/payway.gateway';
import { ruleAbaReconciliationMismatch } from '../src/contexts/monitoring/application/rules/monitoring.rules';
import { GatewayRejectedError, GatewayUnavailableError } from '../src/contexts/payments/domain/ports/payment-gateway.port';
import { ConfigService } from '../src/platform/config/config.service';

const p = (over: Partial<AbaCheckCandidate>): AbaCheckCandidate => ({
  tranId: 't1', machineId: 'WRM-1', status: 'DISPENSED', amountMinor: 15, currency: 'USD', refundedAmountMinor: null, ...over,
});
const approved = { found: true, paymentStatusCode: 0, paymentStatus: 'APPROVED', paymentAmount: 0.15, refundAmount: 0, currency: 'USD' };
const refunded = { ...approved, paymentStatusCode: 4, paymentStatus: 'REFUNDED', refundAmount: 0.15 };

describe('compareWithAba (nightly money check rules)', () => {
  it('matching payments have no issues', () => {
    expect(compareWithAba(p({}), approved)).toEqual([]);
    expect(compareWithAba(p({ status: 'CANCELLED' }), { found: false })).toEqual([]);
    expect(compareWithAba(p({ status: 'EXPIRED' }), { found: true, paymentStatusCode: 7, paymentStatus: 'CANCELLED' })).toEqual([]);
    expect(compareWithAba(p({ status: 'REFUNDED', refundedAmountMinor: 15 }), refunded)).toEqual([]);
  });

  it('water/paid recorded but ABA has no payment -> ABA_NOT_PAID', () => {
    expect(compareWithAba(p({ status: 'DISPENSED' }), { found: false })).toEqual(['ABA_NOT_PAID']);
    expect(compareWithAba(p({ status: 'PAID' }), { found: true, paymentStatusCode: 3 })).toEqual(['ABA_NOT_PAID']);
  });

  it('unpaid in our DB but approved at ABA -> ABA_PAID_NOT_RECORDED', () => {
    expect(compareWithAba(p({ status: 'CANCELLED' }), approved)).toEqual(['ABA_PAID_NOT_RECORDED']);
  });

  it('marked refunded but no refund at ABA -> REFUND_NOT_AT_ABA; different amount -> REFUND_AMOUNT_MISMATCH', () => {
    expect(compareWithAba(p({ status: 'REFUNDED', refundedAmountMinor: 15 }), approved)).toEqual(['REFUND_NOT_AT_ABA']);
    expect(compareWithAba(p({ status: 'REFUNDED', refundedAmountMinor: 15 }), { ...refunded, refundAmount: 0.05 })).toEqual(['REFUND_AMOUNT_MISMATCH']);
  });

  it('refund at ABA our system does not know -> REFUNDED_AT_ABA_ONLY', () => {
    expect(compareWithAba(p({ status: 'DISPENSED' }), refunded)).toEqual(['REFUNDED_AT_ABA_ONLY']);
  });

  it('amount and currency differences', () => {
    expect(compareWithAba(p({}), { ...approved, paymentAmount: 0.2 })).toEqual(['AMOUNT_MISMATCH']);
    expect(compareWithAba(p({}), { ...approved, currency: 'KHR' })).toEqual(['CURRENCY_MISMATCH']);
  });

  it('minor units: USD cents without float drift, KHR as is', () => {
    expect(toMinor(0.29, 'USD')).toBe(29);
    expect(toMinor(1000, 'KHR')).toBe(1000);
  });
});

describe('nightly window (Phnom Penh, UTC+7)', () => {
  it('checks the 7 days before today 00:00 Phnom Penh', () => {
    // 2026-11-30 01:30 in Phnom Penh = 2026-11-29 18:30 UTC
    const { from, to } = AbaDailyReconcileSweep.window(new Date('2026-11-29T18:30:00Z'));
    expect(to.toISOString()).toBe('2026-11-29T17:00:00.000Z'); // 2026-11-30 00:00 +07
    expect(from.toISOString()).toBe('2026-11-22T17:00:00.000Z');
  });
});

describe('ABA transaction-detail adapter (codes confirmed by ABA)', () => {
  function gw(json: unknown) {
    const config = { get: (k: string) => ({ PAYWAY_BASE_URL: 'https://mock', PAYWAY_MERCHANT_ID: 'm', PAYWAY_API_KEY: 'k' })[k] ?? '' } as unknown as ConfigService;
    const g = new PayWayGatewayAdapter(config);
    const calls: string[] = [];
    (g as any).postJson = async (path: string) => (calls.push(path), json);
    return { g, calls };
  }

  it('00 -> parsed detail from the documented endpoint', async () => {
    const { g, calls } = gw({ status: { code: '00' }, data: { payment_status_code: 4, payment_status: 'REFUNDED', payment_amount: 0.15, refund_amount: 0.15, payment_currency: 'USD', apv: 'A1' } });
    await expect(g.getTransactionDetail('t1')).resolves.toEqual({
      found: true, paymentStatusCode: 4, paymentStatus: 'REFUNDED', paymentAmount: 0.15, refundAmount: 0.15, currency: 'USD', apv: 'A1',
    });
    expect(calls[0]).toBe('/api/payment-gateway/v1/payments/transaction-detail');
  });

  it('6 -> not found; 11/429 -> unavailable; 5/8 -> rejected', async () => {
    await expect(gw({ status: { code: '6' } }).g.getTransactionDetail('t')).resolves.toEqual({ found: false });
    await expect(gw({ status: { code: '429' } }).g.getTransactionDetail('t')).rejects.toBeInstanceOf(GatewayUnavailableError);
    await expect(gw({ status: { code: '5' } }).g.getTransactionDetail('t')).rejects.toBeInstanceOf(GatewayRejectedError);
  });
});

describe('ABA_MISMATCH alert', () => {
  it('critical issues -> critical alert with a readable message, one per payment', () => {
    const r = ruleAbaReconciliationMismatch({ tranId: 't9', machineId: 'WRM-001', dbStatus: 'REFUNDED', abaStatus: 'APPROVED', issues: ['REFUND_NOT_AT_ABA'], critical: true });
    expect(r).toMatchObject({ action: 'raise', alert: { type: 'ABA_MISMATCH', severity: 'critical', dedupeKey: 'aba-mismatch:t9', machineId: 'WRM-001' } });
    expect((r as any).alert.message).toContain('marked refunded but ABA shows no refund');
  });
});
