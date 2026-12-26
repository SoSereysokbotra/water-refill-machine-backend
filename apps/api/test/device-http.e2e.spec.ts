import { randomBytes, randomInt } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { connectAsync } from 'mqtt';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import { MockPayWayGateway } from '../src/contexts/payments/infrastructure/gateways/mock-payway.gateway';
import { PrismaService } from '../src/platform/database/prisma.service';
import { ConfigService } from '../src/platform/config/config.service';
import { GlobalExceptionFilter } from '../src/platform/errors/http-exception.filter';
import { MqttService } from '../src/platform/mqtt/mqtt.service';

describe('FC41D device HTTP API', () => {
  let app: NestFastifyApplication | undefined;
  let prisma: PrismaService | undefined;
  let baseUrl: string;
  let tranId: string | undefined;
  const machineId = `WRM-${randomInt(800000, 900000)}`;
  const otherId = 'WRM-999998';
  const key = randomBytes(32).toString('base64url');
  const otherKey = randomBytes(32).toString('base64url');
  const headers = { 'x-machine-id': machineId, authorization: `Bearer ${key}` };
  const paymentsUrl = '/v1/device/payments';

  beforeAll(async () => {
    vi.stubEnv('DEVICE_API_KEYS', JSON.stringify({ [machineId]: key, [otherId]: otherKey }));
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), { logger: false });
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
    const db = app.get<PrismaService>(PrismaService);
    prisma = db;
    await db.machine.create({
      data: {
        id: machineId,
        name: 'HTTP test machine',
        mqttUsername: machineId,
        prices: { create: [500, 750, 1000].map((volumeMl) => ({ volumeMl, amountMinor: 15 })) },
      },
    });
  });

  afterAll(async () => {
    try {
      if (!prisma) return;
      if (tranId) {
        await prisma.dispense.deleteMany({ where: { tranId } });
        await prisma.paymentEvent.deleteMany({ where: { tranId } });
        await prisma.payment.deleteMany({ where: { tranId } });
      }
      await prisma.dispenseRejection.deleteMany({ where: { machineId } });
      await prisma.heartbeat.deleteMany({ where: { machineId } });
      await prisma.alert.deleteMany({ where: { machineId } });
      await prisma.machinePrice.deleteMany({ where: { machineId } });
      await prisma.machine.deleteMany({ where: { id: machineId } });
    } finally {
      await app?.close();
      vi.unstubAllEnvs();
    }
  });

  function post(path: string, body: unknown, auth: Record<string, string> = headers) {
    return fetch(baseUrl + path, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  it('keeps MQTT flowing for legacy machines and excludes the enrolled HTTP machine', async () => {
    const config = app!.get(ConfigService);
    const backend = app!.get(MqttService);
    await backend.waitUntilReady();
    const client = await connectAsync(config.get('MQTT_URL'), {
      protocolVersion: 5,
      username: config.get('MQTT_USERNAME'),
      password: config.get('MQTT_PASSWORD'),
    });
    const enrolled = `wrm/${machineId}/transport-check`;
    const legacy = 'wrm/WRM-900/transport-check';
    const backendReceived = new Set<string>();
    const brokerReceived = new Set<string>();
    try {
      client.on('message', (topic, payload) => {
        if (payload.toString() === 'from-backend') brokerReceived.add(topic);
      });
      await client.subscribeAsync([enrolled, legacy], { qos: 1 });
      for (const topic of [enrolled, legacy]) {
        await backend.subscribe(topic, (name, payload) => {
          if (payload.toString() === 'from-client') backendReceived.add(name);
        });
        await backend.publish(topic, 'from-backend');
        await client.publishAsync(topic, 'from-client', { qos: 1 });
      }
      await expect.poll(() => brokerReceived.has(legacy) && backendReceived.has(legacy)).toBe(true);
      expect(brokerReceived.has(enrolled)).toBe(false);
      expect(backendReceived.has(enrolled)).toBe(false);
    } finally {
      await client.endAsync();
    }
  });

  it('authorizes the machine, returns a QR, polls verified payment, and acknowledges repeated outcomes', async () => {
    const paymentRequest = { v: 1, request_id: randomBytes(8).toString('hex'), volume_ml: 500 };
    expect((await post(paymentsUrl, paymentRequest, {})).status).toBe(401);
    expect((await post(paymentsUrl, paymentRequest, { ...headers, 'x-machine-id': otherId })).status).toBe(401);

    const created = await post(paymentsUrl, paymentRequest);
    expect(created.status).toBe(200);
    expect(created.headers.get('cache-control')).toBe('no-store');
    const qr = await created.json() as { tran_id: string };
    expect(qr).toMatchObject({
      request_id: paymentRequest.request_id, status: 'pending', qr_string: expect.any(String), amount: 0.15,
    });
    const id: string = qr.tran_id;
    tranId = id;
    expect(await (await post(paymentsUrl, paymentRequest)).json()).toEqual(qr);

    const paymentUrl = baseUrl + paymentsUrl + '/' + id;
    expect((await fetch(paymentUrl, {
      headers: { 'x-machine-id': otherId, authorization: `Bearer ${otherKey}` },
    })).status).toBe(404);
    expect(await (await fetch(paymentUrl, { headers })).json()).toMatchObject({ status: 'pending' });

    const outcome = { v: 1, tran_id: id, result: 'ok', flow_ml: 500, weight_g: 500 };
    const outcomeUrl = `${paymentsUrl}/${id}/outcome`;
    expect(await (await post(outcomeUrl, outcome)).json()).toMatchObject({
      tran_id: id, status: 'rejected', reason: 'DSP_NOT_PAID',
    });
    expect(await prisma!.dispense.count({ where: { tranId: id } })).toBe(0);

    app!.get(MockPayWayGateway).setTransactionStatus(id, 'approved');
    expect((await post('/v1/payway/callback', { tran_id: id }, {})).status).toBe(200);
    await expect.poll(async () => {
      const response = await fetch(paymentUrl, { headers });
      return (await response.json() as { status?: string }).status;
    }, {
      timeout: 10_000,
    }).toBe('paid');

    expect((await post(outcomeUrl, { ...outcome, tran_id: 'wrong-id' })).status).toBe(400);
    const ack = { v: 1, tran_id: id, status: 'ok' };
    expect(await (await post(outcomeUrl, outcome)).json()).toEqual(ack);
    expect(await (await post(outcomeUrl, outcome)).json()).toEqual(ack);
    expect(await (await fetch(paymentUrl, { headers })).json()).toMatchObject({ status: 'dispensed' });
    expect(await prisma!.dispense.count({ where: { tranId: id } })).toBe(1);

    const heartbeat = {
      v: 1, fw: 'http-test', uptime_s: 10, rssi: -55, heap: 12000, stm32: { link: 'ok', state: 'IDLE' },
      pending_outcomes: 1, rejected_outcomes: 0, dropped_outcomes: 0,
    };
    const response = await post('/v1/device/heartbeat', heartbeat);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      v: 1, config: { currency: 'USD', enabled: true, prices: { '500': '0.15' } },
    });
    expect(await prisma!.machine.findUnique({ where: { id: machineId } })).toMatchObject({
      online: true, pendingOutcomes: 1, firmware: 'http-test',
    });
  });
});
