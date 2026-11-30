import { describe, expect, it } from 'vitest';
import { MqttService } from '../src/platform/mqtt/mqtt.service';
import { PrismaService } from '../src/platform/database/prisma.service';

function serviceWithFakeClient(graceMs: number, endCallsBack = true) {
  const steps: string[] = [];
  const config = { get: (k: string) => (k === 'SHUTDOWN_GRACE_MS' ? graceMs : undefined) };
  const svc = new MqttService(config as any);
  const client = {
    unsubscribe: (topics: string[], cb: () => void) => {
      steps.push(`unsubscribe:${topics.join(',')}`);
      cb();
    },
    end: (force: boolean, _opts?: unknown, cb?: () => void) => {
      steps.push(`end:${force ? 'force' : 'clean'}`);
      if (cb && endCallsBack) cb();
    },
  };
  Object.assign(svc as any, { client, isConnected: true });
  (svc as any).subscribedTopics.add('$share/backend/wrm/+/pay/request');
  return { svc, steps };
}

describe('graceful shutdown (rolling deploys)', () => {
  it('MQTT: unsubscribes first, lets a running message finish, then disconnects cleanly', async () => {
    const { svc, steps } = serviceWithFakeClient(2000);
    const running = new Promise<void>((resolve) =>
      setTimeout(() => {
        steps.push('message finished');
        resolve();
      }, 100),
    );
    (svc as any).inFlight.add(running);

    await svc.onModuleDestroy();

    expect(steps).toEqual(['unsubscribe:$share/backend/wrm/+/pay/request', 'message finished', 'end:clean']);
  });

  it('MQTT: a stuck message or close is cut after SHUTDOWN_GRACE_MS', async () => {
    const { svc, steps } = serviceWithFakeClient(50, false);
    (svc as any).inFlight.add(new Promise<void>(() => {})); // never finishes

    const start = Date.now();
    await svc.onModuleDestroy();

    expect(Date.now() - start).toBeLessThan(1000);
    expect(steps.at(-1)).toBe('end:force');
  });

  it('PostgreSQL disconnects in the last shutdown stage (after MQTT handlers and queue jobs)', () => {
    expect(typeof (PrismaService.prototype as any).onApplicationShutdown).toBe('function');
    expect((PrismaService.prototype as any).onModuleDestroy).toBeUndefined();
  });
});
