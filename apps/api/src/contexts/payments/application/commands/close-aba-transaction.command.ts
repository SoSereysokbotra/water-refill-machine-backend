import { Inject, Injectable, Logger } from '@nestjs/common';
import { GatewayRejectedError, PaymentGateway } from '../../domain/ports/payment-gateway.port';

export class CloseAbaTransactionCommand {
  constructor(public readonly tranId: string) {}
}

/**
 * Close a cancelled/expired payment at ABA so its QR can no longer be paid (ABA close-transaction,
 * confirmed by ABA 2026-11-30). Called from the PaymentCancelled / PaymentExpired outbox events.
 *
 * Money safety: if ABA already shows the transaction as paid, it is NOT closed (ABA does not document what
 * closing a paid transaction does); the reconcile sweep then records it as a late payment for review.
 * Throws GatewayUnavailableError (network, ABA 11/429) so the outbox retries; a rejection is logged once.
 */
@Injectable()
export class CloseAbaTransactionHandler {
  private readonly logger = new Logger(CloseAbaTransactionHandler.name);

  constructor(@Inject('PaymentGateway') private readonly gateway: PaymentGateway) {}

  async execute(cmd: CloseAbaTransactionCommand): Promise<void> {
    const check = await this.gateway.checkTransaction(cmd.tranId);
    if (check.status === 'approved') {
      this.logger.warn(`Not closing ${cmd.tranId} at ABA: ABA shows it as paid (reconcile will record the late payment)`);
      return;
    }

    try {
      const result = await this.gateway.closeTransaction(cmd.tranId);
      this.logger.log(`ABA close-transaction for ${cmd.tranId}: ${result}`);
    } catch (err: unknown) {
      if (err instanceof GatewayRejectedError) {
        // e.g. wrong hash / merchant profile: retrying cannot help
        this.logger.error(`ABA rejected close-transaction for ${cmd.tranId}: ${err.message}`);
        return;
      }
      throw err;
    }
  }
}
