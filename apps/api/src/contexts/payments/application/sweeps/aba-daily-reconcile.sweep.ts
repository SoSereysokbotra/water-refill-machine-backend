import { Inject, Injectable } from '@nestjs/common';
import { Clock } from '../../../../shared-kernel';
import { BaseSweep } from '../../../../platform/sweeps/sweep.base';
import { UnitOfWork } from '../../../../platform/database/unit-of-work';
import { OutboxService } from '../../../../platform/outbox/outbox.service';
import { PaymentRepository } from '../../domain/ports/payment.repository';
import { GatewayRejectedError, PaymentGateway } from '../../domain/ports/payment-gateway.port';
import { AbaCheckCandidate, compareWithAba, CRITICAL_ABA_ISSUES, toMinor } from '../../domain/aba-reconciliation';
import { abaReconciliationMismatchEvent } from '../../domain/payment.events';
import { ConfirmPaymentCommand, ConfirmPaymentHandler } from '../commands/confirm-payment.command';

const DAY_MS = 24 * 60 * 60 * 1000;
const PHNOM_PENH_OFFSET_MS = 7 * 60 * 60 * 1000; // UTC+7, no daylight saving

/**
 * Nightly money check against ABA (transaction-detail, confirmed by ABA 2026-11-30).
 * Every minute: up to 8 finished payments created BEFORE today (Phnom Penh time, last 7 days) that have no
 * aba_reconciliations row are compared with ABA. 8/min stays under ABA's limit of 10 requests/minute.
 * - differences -> aba_reconciliations row 'mismatch' + payments.AbaReconciliationMismatch (Telegram alert)
 * - ABA approved a payment we recorded as unpaid -> the normal late-payment path (REFUND_REVIEW)
 * - ABA unavailable -> nothing recorded, retried next minute (circuit breaker protects ABA)
 */
@Injectable()
export class AbaDailyReconcileSweep extends BaseSweep<AbaCheckCandidate> {
  static readonly BATCH = 8;
  static readonly LOOKBACK_DAYS = 7;

  constructor(
    @Inject('PaymentRepository') private readonly repo: PaymentRepository,
    @Inject('PaymentGateway') private readonly gateway: PaymentGateway,
    @Inject(ConfirmPaymentHandler) private readonly confirmHandler: ConfirmPaymentHandler,
    @Inject(UnitOfWork) private readonly uow: UnitOfWork,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject('Clock') private readonly clock: Clock,
  ) {
    super('aba-daily-reconcile', 60_000);
  }

  /** [start of today - 7 days, start of today) in Phnom Penh time, as UTC instants */
  static window(now: Date): { from: Date; to: Date } {
    const local = now.getTime() + PHNOM_PENH_OFFSET_MS;
    const startOfTodayUtc = Math.floor(local / DAY_MS) * DAY_MS - PHNOM_PENH_OFFSET_MS;
    return { from: new Date(startOfTodayUtc - AbaDailyReconcileSweep.LOOKBACK_DAYS * DAY_MS), to: new Date(startOfTodayUtc) };
  }

  async findDueItems(): Promise<AbaCheckCandidate[]> {
    const { from, to } = AbaDailyReconcileSweep.window(this.clock.now());
    return this.repo.findDueForAbaDailyCheck(from, to, AbaDailyReconcileSweep.BATCH);
  }

  async processItem(p: AbaCheckCandidate): Promise<void> {
    const now = this.clock.now();
    let detail;
    try {
      detail = await this.gateway.getTransactionDetail(p.tranId);
    } catch (err) {
      if (err instanceof GatewayRejectedError) {
        // e.g. wrong hash / merchant: recorded once so it does not loop; visible in logs and the table
        this.logger.error(`ABA reconciliation for ${p.tranId} rejected: ${err.message}`);
        await this.repo.saveAbaReconciliation({ tranId: p.tranId, checkedAt: now, result: 'error', issues: [], dbStatus: p.status, error: err.message });
        return;
      }
      throw err; // unavailable: retried on the next run
    }

    const issues = compareWithAba(p, detail);
    const abaStatus = detail.found ? (detail.paymentStatus ?? `code ${detail.paymentStatusCode}`) : 'NOT_FOUND';
    const lateApproval = issues.includes('ABA_PAID_NOT_RECORDED') && detail.paymentStatusCode === 0;
    const onlyLate = lateApproval && issues.length === 1; // the late-payment flow raises its own alert

    await this.uow.run(async (tx) => {
      await this.repo.saveAbaReconciliation(
        {
          tranId: p.tranId,
          checkedAt: now,
          result: issues.length ? 'mismatch' : 'ok',
          issues,
          dbStatus: p.status,
          abaStatus,
          abaAmountMinor: detail.found ? toMinor(detail.paymentAmount, p.currency) : undefined,
          abaRefundMinor: detail.found ? toMinor(detail.refundAmount, p.currency) : undefined,
        },
        tx,
      );
      if (issues.length && !onlyLate) {
        const critical = issues.some((i) => CRITICAL_ABA_ISSUES.includes(i));
        await this.outbox.add(
          [abaReconciliationMismatchEvent({ tranId: p.tranId, machineId: p.machineId, dbStatus: p.status, abaStatus, issues, critical }, now)],
          tx,
          'Payment',
          p.tranId,
        );
      }
    });

    if (issues.length) this.logger.warn(`ABA reconciliation ${p.tranId}: ours ${p.status}, ABA ${abaStatus} -> ${issues.join(', ')}`);

    if (lateApproval) {
      await this.confirmHandler.execute(new ConfirmPaymentCommand(p.tranId, detail.apv ?? 'APV_ABA_DAILY', 'reconcile'));
    }
  }
}
