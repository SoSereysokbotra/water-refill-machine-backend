import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import crypto from 'node:crypto';
import { ConfigService } from '../../../../platform/config/config.service';
import { MetricsService } from '../../../../platform/metrics/metrics.service';
import { TracerService } from '../../../../platform/telemetry/tracer.service';
import { Currency } from '../../domain/payment.types';
import {
  CheckTransactionResult,
  CloseTransactionResult,
  CreateQrInput,
  CreateQrResult,
  DuplicateTranIdError,
  GatewayRejectedError,
  GatewayUnavailableError,
  PaymentGateway,
  TransactionDetail,
} from '../../domain/ports/payment-gateway.port';
import { CircuitBreaker, CircuitState } from './circuit-breaker';

function reqTime(date = new Date()): string {
  return date.toISOString().replace(/[-:T]/g, '').slice(0, 14);
}

function sign(message: string, apiKey: string): string {
  return crypto.createHmac('sha512', apiKey).update(message, 'utf8').digest('base64');
}

@Injectable()
export class PayWayGatewayAdapter implements PaymentGateway {
  private readonly logger = new Logger(PayWayGatewayAdapter.name);
  private readonly baseUrl: string;
  private readonly merchantId: string;
  private readonly apiKey: string;
  private readonly callbackUrl: string;
  /** Plan B4.5: 5 "ABA unavailable" failures within 30 s -> refuse calls for 30 s, then one trial call */
  readonly breaker: CircuitBreaker;

  constructor(
    @Inject(ConfigService) private readonly config: ConfigService,
    @Optional() @Inject(MetricsService) private readonly metrics?: MetricsService,
    @Optional() @Inject(TracerService) private readonly tracer?: TracerService,
  ) {
    this.baseUrl = this.config.get('PAYWAY_BASE_URL').replace(/\/+$/, '');
    this.merchantId = this.config.get('PAYWAY_MERCHANT_ID');
    this.apiKey = this.config.get('PAYWAY_API_KEY');
    this.callbackUrl = this.config.get('PAYWAY_CALLBACK_URL') || '';
    this.breaker = new CircuitBreaker({
      failureThreshold: 5,
      windowMs: 30_000,
      openMs: 30_000,
      onStateChange: (state: CircuitState) => {
        this.metrics?.setAbaCircuitState(state === 'closed' ? 0 : state === 'half-open' ? 1 : 2);
        if (state === 'open') this.logger.error('ABA circuit OPEN: ABA unavailable, calls refused for 30 s');
        else if (state === 'closed') this.logger.log('ABA circuit closed: ABA reachable again');
        else this.logger.warn('ABA circuit half-open: trying one call');
      },
    });
  }

  /** Every ABA call goes through the breaker. Only GatewayUnavailableError counts as a failure. */
  private async guarded<T>(operation: string, call: () => Promise<T>): Promise<T> {
    if (!this.breaker.tryAcquire()) {
      throw new GatewayUnavailableError(`PayWay circuit open: ${operation} not sent (ABA was unavailable)`);
    }
    try {
      const result = await call();
      this.breaker.onSuccess();
      return result;
    } catch (err) {
      if (err instanceof GatewayUnavailableError) this.breaker.onFailure();
      else this.breaker.onSuccess(); // ABA answered (business rejection / duplicate): it is reachable
      throw err;
    }
  }

  private async postJson<T>(path: string, body: Record<string, unknown>, operation = 'unknown'): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const start = Date.now();
    let outcome: 'ok' | 'error' = 'ok';
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(8000), // 8 s timeout per D7 / C10
      });
    } catch (err: unknown) {
      outcome = 'error';
      this.metrics?.observeAbaRequest(operation, outcome, (Date.now() - start) / 1000);
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`PayWay request failed to ${path}: ${msg}`);
      throw new GatewayUnavailableError(`PayWay network error: ${msg}`);
    }

    const durationSec = (Date.now() - start) / 1000;
    const text = await res.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      outcome = 'error';
      this.metrics?.observeAbaRequest(operation, outcome, durationSec);
      throw new GatewayUnavailableError(`PayWay returned non-JSON (HTTP ${res.status}): ${text.slice(0, 200)}`);
    }

    this.metrics?.observeAbaRequest(operation, outcome, durationSec);
    return json as T;
  }

  async createQr(input: CreateQrInput): Promise<CreateQrResult> {
    const time = reqTime();
    const effectiveCallbackUrl = input.callbackUrl ?? this.callbackUrl;
    const b64Callback = effectiveCallbackUrl ? Buffer.from(effectiveCallbackUrl, 'utf8').toString('base64') : '';

    const f: Record<string, string | number> = {
      req_time: time,
      merchant_id: this.merchantId,
      tran_id: input.tranId,
      amount: input.amount,
      items: '',
      first_name: '',
      last_name: '',
      email: '',
      phone: '',
      purchase_type: 'purchase',
      payment_option: 'abapay_khqr',
      callback_url: b64Callback,
      return_deeplink: '',
      currency: input.currency,
      custom_fields: '',
      return_params: '',
      payout: '',
      lifetime: Math.max(3, input.lifetimeMin),
      qr_image_template: 'template3_color',
    };

    const order = [
      'req_time',
      'merchant_id',
      'tran_id',
      'amount',
      'items',
      'first_name',
      'last_name',
      'email',
      'phone',
      'purchase_type',
      'payment_option',
      'callback_url',
      'return_deeplink',
      'currency',
      'custom_fields',
      'return_params',
      'payout',
      'lifetime',
      'qr_image_template',
    ];

    const message = order.map((k) => String(f[k] ?? '')).join('');
    const hash = sign(message, this.apiKey);

    const body: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(f)) {
      if (v !== '') body[k] = v;
    }
    body.hash = hash;

    const executeCall = async () => {
      const json = await this.postJson<any>('/api/payment-gateway/v1/payments/generate-qr', body, 'generate-qr');
      const code = String(json?.status?.code ?? '');

      if (code === '0') {
        return {
          qrString: json.qrString,
          qrMd5: json.qrImageMd5 ?? json.qrMd5,
          qrImage: json.qrImage,
          deeplink: json.abapay_deeplink,
        };
      }

      if (code === '403') {
        throw new DuplicateTranIdError(`Duplicate tran_id: ${json?.status?.message ?? ''}`);
      }

      if (code === '8' || code === '429') {
        throw new GatewayUnavailableError(`PayWay unavailable (code ${code}): ${json?.status?.message ?? ''}`);
      }

      throw new GatewayRejectedError(`PayWay rejected generate-qr (code ${code}): ${json?.status?.message ?? ''}`, json);
    };

    if (this.tracer) {
      return this.tracer.startActiveSpan('aba.generate_qr', async (span) => {
        span.setAttribute('wrm.tran_id', input.tranId);
        span.setAttribute('wrm.amount', input.amount);
        span.setAttribute('wrm.currency', input.currency);
        return this.guarded('generate-qr', executeCall);
      });
    }

    return this.guarded('generate-qr', executeCall);
  }

  async checkTransaction(tranId: string): Promise<CheckTransactionResult> {
    const time = reqTime();
    const hash = sign(`${time}${this.merchantId}${tranId}`, this.apiKey);

    const body = {
      req_time: time,
      merchant_id: this.merchantId,
      tran_id: tranId,
      hash,
    };

    const executeCall = async (): Promise<CheckTransactionResult> => {
      let json: any;
      try {
        json = await this.postJson<any>('/api/payment-gateway/v1/payments/check-transaction-2', body, 'check-transaction');
      } catch (err) {
        this.metrics?.abaCheckFailure();
        throw err;
      }

      const code = String(json?.status?.code ?? '');

      // Per D7 / C10.3: code 6 means transaction not found yet -> customer has not paid
      if (code === '6') {
        return { status: 'not_found', raw: json };
      }

      if (code === '11' || code === '429') {
        this.metrics?.abaCheckFailure();
        throw new GatewayUnavailableError(`PayWay unavailable (code ${code}): ${json?.status?.message ?? ''}`);
      }

      if (code !== '00' && code !== '0') {
        this.metrics?.abaCheckFailure();
        throw new GatewayRejectedError(`PayWay rejected check-transaction (code ${code}): ${json?.status?.message ?? ''}`, json);
      }

      const psc = Number(json?.data?.payment_status_code);
      const paymentStatus = json?.data?.payment_status;
      const apv = json?.data?.apv ?? json?.data?.approval_code;

      if (psc === 0) {
        return { status: 'approved', paymentStatusCode: psc, paymentStatus, apv, raw: json };
      }
      if (psc === 2) {
        return { status: 'pending', paymentStatusCode: psc, paymentStatus, raw: json };
      }
      if (psc === 3 || psc === 7) {
        return { status: 'declined', paymentStatusCode: psc, paymentStatus, raw: json };
      }
      if (psc === 4) {
        return { status: 'refunded', paymentStatusCode: psc, paymentStatus, raw: json };
      }

      return { status: 'pending', paymentStatusCode: psc, paymentStatus, raw: json };
    };

    if (this.tracer) {
      return this.tracer.startActiveSpan('aba.check_transaction', async (span) => {
        span.setAttribute('wrm.tran_id', tranId);
        return this.guarded('check-transaction', executeCall);
      });
    }

    return this.guarded('check-transaction', executeCall);
  }

  /**
   * Close (cancel) an unpaid ABA transaction so its QR can no longer be paid.
   * ABA docs (confirmed by ABA, 2026-11-30): codes 00 success, 1 wrong hash, 5 not found, 26 invalid merchant.
   * HTTP is 200 even on errors, so the body's status.code decides.
   */
  async closeTransaction(tranId: string): Promise<CloseTransactionResult> {
    return this.guarded('close-transaction', async () => {
      const time = reqTime();
      const hash = sign(`${time}${this.merchantId}${tranId}`, this.apiKey);
      const json = await this.postJson<any>(
        '/api/payment-gateway/v1/payments/close-transaction',
        { req_time: time, merchant_id: this.merchantId, tran_id: tranId, hash },
        'close-transaction',
      );
      const code = String(json?.status?.code ?? '');
      const message = String(json?.status?.message ?? '');
      if (code === '00' || code === '0') return 'closed';
      if (code === '5') return 'not_found';
      if (code === '11' || code === '429') {
        throw new GatewayUnavailableError(`PayWay unavailable for close-transaction (code ${code}): ${message}`);
      }
      throw new GatewayRejectedError(`PayWay rejected close-transaction (code ${code}): ${message}`, json);
    });
  }

  /**
   * ABA transaction-detail (confirmed by ABA 2026-11-30): any past transaction, max 10 requests/minute.
   * Codes: 00 ok, 6 not found, 5 wrong hash, 8 invalid merchant, 11 internal error, 429 rate limit.
   */
  async getTransactionDetail(tranId: string): Promise<TransactionDetail> {
    return this.guarded('transaction-detail', async () => {
      const time = reqTime();
      const hash = sign(`${time}${this.merchantId}${tranId}`, this.apiKey);
      const json = await this.postJson<any>(
        '/api/payment-gateway/v1/payments/transaction-detail',
        { req_time: time, merchant_id: this.merchantId, tran_id: tranId, hash },
        'transaction-detail',
      );
      const code = String(json?.status?.code ?? '');
      const message = String(json?.status?.message ?? '');
      if (code === '6') return { found: false };
      if (code === '11' || code === '429') {
        throw new GatewayUnavailableError(`PayWay unavailable for transaction-detail (code ${code}): ${message}`);
      }
      if (code !== '00' && code !== '0') {
        throw new GatewayRejectedError(`PayWay rejected transaction-detail (code ${code}): ${message}`, json);
      }
      const d = json?.data ?? {};
      const num = (v: unknown) => (v === undefined || v === null || v === '' ? undefined : Number(v));
      return {
        found: true,
        paymentStatusCode: num(d.payment_status_code),
        paymentStatus: d.payment_status,
        paymentAmount: num(d.payment_amount) ?? num(d.original_amount),
        refundAmount: num(d.refund_amount) ?? 0,
        currency: d.payment_currency ?? d.original_currency,
        apv: d.apv,
      };
    });
  }

  async refund(tranId: string, amount: number, currency: Currency): Promise<void> {
    // ABA has not confirmed a KHQR refund API, its endpoint, fields or hash (Plan C10.5, F3 Q7).
    // Never call a guessed endpoint and treat the result as success: refunds stay manual (REFUND_MODE=manual).
    throw new GatewayRejectedError(
      `ABA refund API not confirmed (C10.5); refund ${tranId} ${amount} ${currency} manually`,
      null,
    );
  }
}
