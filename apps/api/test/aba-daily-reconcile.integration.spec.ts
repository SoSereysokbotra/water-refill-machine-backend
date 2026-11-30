import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/platform/database/prisma.service';
import { AbaDailyReconcileSweep, CreatePaymentCommand, CreatePaymentHandler } from '../src/contexts/payments/application';
import { MockPayWayGateway } from '../src/contexts/payments/infrastructure';
import { GatewayUnavailableError } from '../src/contexts/payments/domain/ports/payment-gateway.port';

const MACHINE = 'WRM-907';

describe('Nightly ABA reconciliation (real DB, mock ABA)', () => {
  let app: NestFastifyApplication;
  let prisma: PrismaService;
  let create: CreatePaymentHandler;
  let sweep: AbaDailyReconcileSweep;
  let aba: MockPayWayGateway;

  const clean = async () => {
    const where = { payment: { machineId: MACHINE } };
    await prisma.abaReconciliation.deleteMany({ where });
    await prisma.refundCase.deleteMany({ where });
    await prisma.dispense.deleteMany({ where: { machineId: MACHINE } });
    await prisma.paymentEvent.deleteMany({ where });
    const ids = (await prisma.payment.findMany({ where: { machineId: MACHINE }, select: { tranId: true } })).map((p) => p.tranId);
    await prisma.outbox.deleteMany({ where: { aggregateId: { in: ids } } });
    await prisma.payment.deleteMany({ where: { machineId: MACHINE } });
    await prisma.alert.deleteMany({ where: { machineId: MACHINE } });
  };

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), { logger: false });
    await app.init();
    prisma = app.get(PrismaService);
    create = app.get(CreatePaymentHandler);
    sweep = app.get(AbaDailyReconcileSweep);
    aba = app.get(MockPayWayGateway);
    await prisma.machine.upsert({
      where: { id: MACHINE },
      create: { id: MACHINE, name: 'Reconcile test', currency: 'USD', mqttUsername: 'wrm-machine-907', prices: { create: [{ volumeMl: 500, amountMinor: 15 }] } },
      update: {},
    });
    await clean();
  }, 30000);

  afterAll(async () => {
    await clean();
    await app.close();
  });

  /** a payment of `status`, created yesterday (or today) */
  async function payment(status: string, opts: { today?: boolean; refunded?: number } = {}) {
    const res = await create.execute(new CreatePaymentCommand(MACHINE, `rec-${status}-${Math.random().toString(36).slice(2)}`, 500));
    const { from, to } = AbaDailyReconcileSweep.window(new Date());
    const createdAt = opts.today ? new Date() : new Date(to.getTime() - 2 * 3600_000);
    expect(createdAt.getTime()).toBeGreaterThan(opts.today ? to.getTime() - 1 : from.getTime());
    await prisma.payment.update({
      where: { tranId: res.payment.tranId },
      data: { status: status as any, createdAt, refundedAmountMinor: opts.refunded ?? null, paidAt: ['DISPENSED', 'REFUNDED'].includes(status) ? createdAt : null },
    });
    return res.payment.tranId;
  }

  it('compares yesterday\'s payments with ABA, records each once, alerts on differences', async () => {
    const ok = await payment('DISPENSED');
    aba.setTransactionStatus(ok, 'approved', 'APV-OK');
    const waterWithoutMoney = await payment('DISPENSED'); // ABA: not found
    const refundNotAtAba = await payment('REFUNDED', { refunded: 15 });
    aba.setTransactionStatus(refundNotAtAba, 'approved');
    const late = await payment('CANCELLED');
    aba.setTransactionStatus(late, 'approved', 'APV-LATE');
    const unpaid = await payment('EXPIRED'); // ABA: not found -> fine
    const today = await payment('DISPENSED', { today: true });

    // batches of 8 per run (ABA: 10 requests/min); other tests may leave older rows in the shared DB
    for (let i = 0; i < 20; i++) {
      const r = await sweep.execute();
      expect(r.failed).toBe(0);
      if (r.processed === 0) break;
    }

    const rows = await prisma.abaReconciliation.findMany({ where: { payment: { machineId: MACHINE } } });
    const byId = Object.fromEntries(rows.map((x) => [x.tranId, x]));
    expect(byId[ok]).toMatchObject({ result: 'ok', issues: [], abaStatus: 'APPROVED', abaAmountMinor: 15 });
    expect(byId[unpaid]).toMatchObject({ result: 'ok', abaStatus: 'NOT_FOUND' });
    expect(byId[waterWithoutMoney]).toMatchObject({ result: 'mismatch', issues: ['ABA_NOT_PAID'] });
    expect(byId[refundNotAtAba]).toMatchObject({ result: 'mismatch', issues: ['REFUND_NOT_AT_ABA'] });
    expect(byId[late]).toMatchObject({ result: 'mismatch', issues: ['ABA_PAID_NOT_RECORDED'] });
    expect(byId[today]).toBeUndefined(); // only finished days are checked

    // late approval -> normal late-payment path, not a second "mismatch" alert
    expect((await prisma.payment.findUnique({ where: { tranId: late } }))!.status).toBe('REFUND_REVIEW');

    const events = await prisma.outbox.findMany({ where: { eventType: 'payments.AbaReconciliationMismatch', aggregateId: { in: [waterWithoutMoney, refundNotAtAba, late, ok] } } });
    expect(events.map((e) => e.aggregateId).sort()).toEqual([refundNotAtAba, waterWithoutMoney].sort());
    expect(events.every((e) => (e.payload as any).data.critical === true)).toBe(true);

    // nothing is checked twice
    const again = await sweep.execute();
    expect(again.processed).toBe(0);
  });

  it('ABA unavailable -> nothing recorded, retried on the next run', async () => {
    const tranId = await payment('DISPENSED');
    const original = aba.getTransactionDetail.bind(aba);
    aba.getTransactionDetail = async () => {
      throw new GatewayUnavailableError('ABA down');
    };
    try {
      await sweep.execute();
      expect(await prisma.abaReconciliation.findUnique({ where: { tranId } })).toBeNull();
    } finally {
      aba.getTransactionDetail = original;
    }
    aba.setTransactionStatus(tranId, 'approved');
    for (let i = 0; i < 20 && (await sweep.execute()).processed > 0; i++);
    expect((await prisma.abaReconciliation.findUnique({ where: { tranId } }))?.result).toBe('ok');
  });
});
