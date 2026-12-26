import { Body, Controller, Get, Header, HttpCode, Inject, NotFoundException, Param, Post, Req, UseGuards } from '@nestjs/common';
import { PayRequestV1Schema, TransactionV1Schema } from '@wrm/contracts';
import { ConfigService } from '../../../../platform/config/config.service';
import { UnitOfWork } from '../../../../platform/database/unit-of-work';
import { OutboxService } from '../../../../platform/outbox/outbox.service';
import { RateLimiterService } from '../../../../platform/rate-limit/rate-limiter.service';
import { DeviceAuthGuard, DeviceRequest } from '../../../../platform/security/device-auth.guard';
import { Public } from '../../../../platform/security/public.decorator';
import { Clock, toErrorCode, ValidationError } from '../../../../shared-kernel';
import {
  CreatePaymentCommand,
  CreatePaymentHandler,
  outcomeRejectedEvent,
  PaymentRepository,
  RecordDispenseCommand,
  RecordDispenseHandler,
} from '../../application';

@Public()
@UseGuards(DeviceAuthGuard)
@Controller('v1/device/payments')
export class DevicePaymentsController {
  constructor(
    @Inject(CreatePaymentHandler) private readonly createPayment: CreatePaymentHandler,
    @Inject(RecordDispenseHandler) private readonly recordDispense: RecordDispenseHandler,
    @Inject('PaymentRepository') private readonly payments: PaymentRepository,
    @Inject(RateLimiterService) private readonly limiter: RateLimiterService,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(UnitOfWork) private readonly uow: UnitOfWork,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject('Clock') private readonly clock: Clock,
  ) {}

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async create(@Req() request: DeviceRequest, @Body() body: unknown) {
    const parsed = PayRequestV1Schema.safeParse(body);
    if (!parsed.success) throw new ValidationError('Invalid payment request', parsed.error.flatten());

    const { request_id, volume_ml } = parsed.data;
    const machineId = request.deviceId;
    await this.limiter.consume(`pay:${machineId}`, 1, {
      points: this.config.get('PAY_REQUEST_BURST'),
      duration: Math.max(1, Math.ceil(this.config.get('PAY_REQUEST_MIN_INTERVAL_MS') / 1000)),
      keyPrefix: 'rl_pay',
    });
    const { payment } = await this.createPayment.execute(new CreatePaymentCommand(machineId, request_id, volume_ml));
    const status = this.statusOf(payment);
    const response = { v: 1, request_id, tran_id: payment.tranId, status };
    if (status !== 'pending') return response;

    return {
      ...response,
      qr_string: payment.qrString,
      amount: payment.currency === 'USD' ? payment.amountMinor / 100 : payment.amountMinor,
      currency: payment.currency,
      volume_ml: payment.volumeMl,
      expires_at: payment.expiresAt.toISOString(),
    };
  }

  @Get(':tranId')
  @Header('Cache-Control', 'no-store')
  async status(@Req() request: DeviceRequest, @Param('tranId') tranId: string) {
    const payment = await this.payments.findByTranId(tranId);
    if (!payment || payment.machineId !== request.deviceId) throw new NotFoundException('Payment not found');
    return { v: 1, request_id: payment.requestId, tran_id: tranId, status: this.statusOf(payment) };
  }

  @Post(':tranId/outcome')
  @HttpCode(200)
  async outcome(@Req() request: DeviceRequest, @Param('tranId') tranId: string, @Body() body: unknown) {
    const parsed = TransactionV1Schema.safeParse(body);
    if (!parsed.success) throw new ValidationError('Invalid dispense outcome', parsed.error.flatten());
    if (parsed.data.tran_id !== tranId) throw new ValidationError('Outcome tran_id must match the URL');

    const machineId = request.deviceId;
    try {
      await this.recordDispense.execute(new RecordDispenseCommand(machineId, parsed.data));
      return { v: 1, tran_id: tranId, status: 'ok' };
    } catch (error) {
      const code = toErrorCode(error);
      if (code !== 'DSP_NOT_PAID' && code !== 'DSP_WRONG_MACHINE' && code !== 'DSP_UNKNOWN_PAYMENT') throw error;

      const reason = code === 'DSP_WRONG_MACHINE' ? 'DSP_UNKNOWN_PAYMENT' : code;
      await this.uow.run(async (tx) => {
        await this.payments.recordRejection(machineId, tranId, reason, parsed.data, tx);
        await this.outbox.add(
          [outcomeRejectedEvent({ machineId, tranId, code: reason }, this.clock.now())],
          tx,
          'Machine',
          machineId,
        );
      });
      return { v: 1, tran_id: tranId, status: 'rejected', reason };
    }
  }

  private statusOf(payment: { status: string; expiresAt: Date }): string {
    if (payment.status === 'PENDING' && payment.expiresAt <= this.clock.now()) return 'expired';
    return payment.status.toLowerCase();
  }
}
