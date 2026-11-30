import { describe, expect, it, vi } from 'vitest';
import { ConfigService } from '../src/platform/config/config.service';
import { PayWayGatewayAdapter } from '../src/contexts/payments/infrastructure/gateways/payway.gateway';
import { AbaCloseHandlers } from '../src/contexts/payments/interface/outbox/aba-close.handlers';
import {
  CloseAbaTransactionCommand,
  CloseAbaTransactionHandler,
} from '../src/contexts/payments/application/commands/close-aba-transaction.command';
import {
  GatewayRejectedError,
  GatewayUnavailableError,
  PaymentGateway,
} from '../src/contexts/payments/domain/ports/payment-gateway.port';

describe('ABA close-transaction (docs confirmed by ABA 2026-11-30)', () => {
  function gatewayReturning(json: unknown) {
    const config = {
      get: (key: string) =>
        ({ PAYWAY_BASE_URL: 'https://mock.payway', PAYWAY_MERCHANT_ID: 'm1', PAYWAY_API_KEY: 'k1' })[key] ?? '',
    } as unknown as ConfigService;
    const gw = new PayWayGatewayAdapter(config);
    const calls: Array<{ path: string; body: Record<string, string> }> = [];
    (gw as any).postJson = async (path: string, body: Record<string, string>) => {
      calls.push({ path, body });
      return json;
    };
    return { gw, calls };
  }

  describe('gateway response codes', () => {
    it('00 -> closed; sends req_time, merchant_id, tran_id and a hash to the documented endpoint', async () => {
      const { gw, calls } = gatewayReturning({ status: { code: '00', message: 'Success!' } });
      await expect(gw.closeTransaction('t1')).resolves.toBe('closed');
      expect(calls[0]!.path).toBe('/api/payment-gateway/v1/payments/close-transaction');
      expect(Object.keys(calls[0]!.body).sort()).toEqual(['hash', 'merchant_id', 'req_time', 'tran_id']);
      expect(calls[0]!.body.tran_id).toBe('t1');
    });

    it('5 (not found) -> not_found', async () => {
      const { gw } = gatewayReturning({ status: { code: '5', message: 'Transaction not found' } });
      await expect(gw.closeTransaction('t1')).resolves.toBe('not_found');
    });

    it('1 wrong hash / 26 invalid merchant -> rejected (HTTP 200 must not look like success)', async () => {
      for (const code of ['1', '26']) {
        const { gw } = gatewayReturning({ status: { code, message: 'x' } });
        await expect(gw.closeTransaction('t1')).rejects.toBeInstanceOf(GatewayRejectedError);
      }
    });

    it('11 / 429 -> unavailable (retry)', async () => {
      for (const code of ['11', '429']) {
        const { gw } = gatewayReturning({ status: { code, message: 'busy' } });
        await expect(gw.closeTransaction('t1')).rejects.toBeInstanceOf(GatewayUnavailableError);
      }
    });
  });

  describe('CloseAbaTransactionHandler + AbaCloseHandlers', () => {
    const event = (type: string) =>
      ({ eventId: 'e1', type, version: 1, occurredAt: new Date(), data: { tranId: 't1', machineId: 'WRM-1' } }) as any;

    function setup(checkStatus: string, close: () => Promise<any> = async () => 'closed') {
      const gateway = {
        checkTransaction: vi.fn(async () => ({ status: checkStatus })),
        closeTransaction: vi.fn(close),
      } as unknown as PaymentGateway;
      const registered: string[] = [];
      const registry = { register: (type: string, name: string) => registered.push(`${type}:${name}`) };
      const command = new CloseAbaTransactionHandler(gateway);
      new AbaCloseHandlers(registry as any, command).onModuleInit();
      const handlers = { close: (e: any) => command.execute(new CloseAbaTransactionCommand(e.data.tranId)) };
      return { handlers, gateway, registered };
    }

    it('runs for cancelled and expired payments', () => {
      const { registered } = setup('not_found');
      expect(registered).toEqual([
        'payments.PaymentCancelled:PaymentCancelledAbaCloseHandler',
        'payments.PaymentExpired:PaymentExpiredAbaCloseHandler',
      ]);
    });

    it('closes an unpaid transaction', async () => {
      const { handlers, gateway } = setup('not_found');
      await handlers.close(event('payments.PaymentCancelled'));
      expect(gateway.closeTransaction).toHaveBeenCalledWith('t1');
    });

    it('never closes a transaction ABA already shows as paid', async () => {
      const { handlers, gateway } = setup('approved');
      await handlers.close(event('payments.PaymentExpired'));
      expect(gateway.closeTransaction).not.toHaveBeenCalled();
    });

    it('ABA unavailable -> throws so the outbox retries', async () => {
      const { handlers } = setup('pending', async () => {
        throw new GatewayUnavailableError('down');
      });
      await expect(handlers.close(event('payments.PaymentCancelled'))).rejects.toBeInstanceOf(GatewayUnavailableError);
    });

    it('ABA rejects (e.g. wrong hash) -> logged, not retried', async () => {
      const { handlers } = setup('pending', async () => {
        throw new GatewayRejectedError('wrong hash');
      });
      await expect(handlers.close(event('payments.PaymentCancelled'))).resolves.toBeUndefined();
    });
  });
});
