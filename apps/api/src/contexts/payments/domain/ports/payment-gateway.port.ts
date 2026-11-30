import { Currency } from '../payment.types';

export type GatewayStatus = 'approved' | 'pending' | 'declined' | 'refunded' | 'not_found';

export interface CreateQrInput {
  tranId: string;
  amount: number;
  currency: Currency;
  lifetimeMin: number;
  callbackUrl?: string;
}

export interface CreateQrResult {
  qrString: string;
  qrMd5?: string;
  qrImage?: string;
  deeplink?: string;
}

export interface CheckTransactionResult {
  status: GatewayStatus;
  paymentStatusCode?: number;
  paymentStatus?: string;
  apv?: string;
  raw?: unknown;
}

/**
 * ABA transaction-detail (any age, 10 requests/min): used by the nightly ABA reconciliation.
 * paymentStatusCode: 0 APPROVED/PRE-AUTH, 2 PENDING, 3 DECLINED, 4 REFUNDED, 7 CANCELLED. Amounts in major units.
 */
export interface TransactionDetail {
  found: boolean;
  paymentStatusCode?: number;
  paymentStatus?: string;
  paymentAmount?: number;
  refundAmount?: number;
  currency?: string;
  apv?: string;
}

/** closed = ABA will no longer accept payment for it; not_found = ABA has no such transaction */
export type CloseTransactionResult = 'closed' | 'not_found';

export interface PaymentGateway {
  createQr(input: CreateQrInput): Promise<CreateQrResult>;
  checkTransaction(tranId: string): Promise<CheckTransactionResult>;
  closeTransaction(tranId: string): Promise<CloseTransactionResult>;
  getTransactionDetail(tranId: string): Promise<TransactionDetail>;
  refund?(tranId: string, amount: number, currency: Currency): Promise<void>;
}

export class DuplicateTranIdError extends Error {
  constructor(message = 'Duplicate transaction ID') {
    super(message);
    this.name = 'DuplicateTranIdError';
  }
}

export class GatewayUnavailableError extends Error {
  constructor(message = 'Payment gateway unavailable', public readonly details?: unknown) {
    super(message);
    this.name = 'GatewayUnavailableError';
  }
}

export class GatewayRejectedError extends Error {
  constructor(message = 'Payment gateway rejected request', public readonly details?: unknown) {
    super(message);
    this.name = 'GatewayRejectedError';
  }
}
