import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { OutboxHandlerRegistry } from '../../../../platform/outbox/outbox-handler.registry';
import {
  CloseAbaTransactionCommand,
  CloseAbaTransactionHandler,
  PaymentCancelledData,
  PaymentExpiredData,
} from '../../application';

/** Cancelled (customer, superseded) or expired payment -> close it at ABA; outbox retries on ABA outages. */
@Injectable()
export class AbaCloseHandlers implements OnModuleInit {
  constructor(
    @Inject(OutboxHandlerRegistry) private readonly registry: OutboxHandlerRegistry,
    @Inject(CloseAbaTransactionHandler) private readonly closeHandler: CloseAbaTransactionHandler,
  ) {}

  onModuleInit(): void {
    this.registry.register<PaymentCancelledData>('payments.PaymentCancelled', 'PaymentCancelledAbaCloseHandler', (e) =>
      this.closeHandler.execute(new CloseAbaTransactionCommand(e.data.tranId)),
    );
    this.registry.register<PaymentExpiredData>('payments.PaymentExpired', 'PaymentExpiredAbaCloseHandler', (e) =>
      this.closeHandler.execute(new CloseAbaTransactionCommand(e.data.tranId)),
    );
  }
}
