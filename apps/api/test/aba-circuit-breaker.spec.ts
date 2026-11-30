import { describe, expect, it } from 'vitest';
import { CircuitBreaker, CircuitState } from '../src/contexts/payments/infrastructure/gateways/circuit-breaker';
import { PayWayGatewayAdapter } from '../src/contexts/payments/infrastructure/gateways/payway.gateway';
import { GatewayRejectedError, GatewayUnavailableError } from '../src/contexts/payments/domain/ports/payment-gateway.port';
import { ConfigService } from '../src/platform/config/config.service';

function breakerWithClock() {
  let t = 0;
  const states: CircuitState[] = [];
  const b = new CircuitBreaker({ failureThreshold: 5, windowMs: 30_000, openMs: 30_000, now: () => t, onStateChange: (s) => states.push(s) });
  return { b, states, advance: (ms: number) => (t += ms) };
}

describe('CircuitBreaker (Plan B4.5: 5 failures / 30 s -> open 30 s)', () => {
  it('opens after 5 failures inside 30 s and refuses calls', () => {
    const { b, states } = breakerWithClock();
    for (let i = 0; i < 4; i++) b.onFailure();
    expect(b.tryAcquire()).toBe(true);
    b.onFailure();
    expect(b.currentState).toBe('open');
    expect(b.tryAcquire()).toBe(false);
    expect(states).toEqual(['open']);
  });

  it('failures spread over more than 30 s do not open it', () => {
    const { b, advance } = breakerWithClock();
    for (let i = 0; i < 10; i++) {
      b.onFailure();
      advance(8_000);
    }
    expect(b.currentState).toBe('closed');
  });

  it('after 30 s lets exactly one trial through; success closes', () => {
    const { b, advance, states } = breakerWithClock();
    for (let i = 0; i < 5; i++) b.onFailure();
    advance(30_000);
    expect(b.tryAcquire()).toBe(true); // the trial
    expect(b.tryAcquire()).toBe(false); // others wait for the trial
    b.onSuccess();
    expect(b.currentState).toBe('closed');
    expect(states).toEqual(['open', 'half-open', 'closed']);
  });

  it('a failed trial opens it again for another 30 s', () => {
    const { b, advance } = breakerWithClock();
    for (let i = 0; i < 5; i++) b.onFailure();
    advance(30_000);
    b.tryAcquire();
    b.onFailure();
    expect(b.tryAcquire()).toBe(false);
    advance(29_000);
    expect(b.tryAcquire()).toBe(false);
    advance(1_000);
    expect(b.tryAcquire()).toBe(true);
  });
});

describe('PayWay adapter uses the breaker', () => {
  function adapter(reply: () => unknown) {
    const config = { get: (k: string) => ({ PAYWAY_BASE_URL: 'https://mock', PAYWAY_MERCHANT_ID: 'm', PAYWAY_API_KEY: 'k' })[k] ?? '' } as unknown as ConfigService;
    const gw = new PayWayGatewayAdapter(config);
    let calls = 0;
    (gw as any).postJson = async () => {
      calls++;
      const r = reply();
      if (r instanceof Error) throw r;
      return r;
    };
    return { gw, calls: () => calls };
  }

  it('5 x ABA unavailable -> the 6th call fails at once without reaching ABA', async () => {
    const { gw, calls } = adapter(() => new GatewayUnavailableError('timeout'));
    for (let i = 0; i < 5; i++) await expect(gw.checkTransaction(`t${i}`)).rejects.toBeInstanceOf(GatewayUnavailableError);
    expect(calls()).toBe(5);
    await expect(gw.checkTransaction('t6')).rejects.toThrow(/circuit open/);
    await expect(gw.closeTransaction('t7')).rejects.toThrow(/circuit open/);
    expect(calls()).toBe(5);
  });

  it('ABA busy codes (11 / 429) count as failures', async () => {
    const { gw } = adapter(() => ({ status: { code: '429', message: 'slow down' } }));
    for (let i = 0; i < 5; i++) await expect(gw.closeTransaction(`t${i}`)).rejects.toBeInstanceOf(GatewayUnavailableError);
    expect(gw.breaker.currentState).toBe('open');
  });

  it('business rejections mean ABA is reachable: the breaker stays closed', async () => {
    const { gw } = adapter(() => ({ status: { code: '1', message: 'wrong hash' } }));
    for (let i = 0; i < 8; i++) await expect(gw.closeTransaction(`t${i}`)).rejects.toBeInstanceOf(GatewayRejectedError);
    expect(gw.breaker.currentState).toBe('closed');
  });
});
