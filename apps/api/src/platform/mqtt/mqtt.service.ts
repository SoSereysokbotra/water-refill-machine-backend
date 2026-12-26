import { Injectable, OnModuleInit, OnModuleDestroy, Logger, Inject } from '@nestjs/common';
import * as mqtt from 'mqtt';
import { ConfigService } from '../config/config.service';
import * as fs from 'fs';

export type MqttMessageHandler = (topic: string, payload: Buffer) => Promise<void> | void;

export interface MqttPublishOptions {
  qos?: 0 | 1 | 2;
  retain?: boolean;
  messageExpiryInterval?: number; // MQTT 5 message expiry in seconds
}

@Injectable()
export class MqttService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MqttService.name);
  private client!: mqtt.MqttClient;
  private readonly handlers = new Map<string, MqttMessageHandler[]>();
  private isConnected = false;
  private pendingSubscriptions: Promise<void> = Promise.resolve();
  private readonly subscribedTopics = new Set<string>();
  private readonly inFlight = new Set<Promise<void>>();

  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  onModuleInit() {
    const url = this.config.get('MQTT_URL');
    const username = this.config.get('MQTT_USERNAME');
    const password = this.config.get('MQTT_PASSWORD');
    const caFile = this.config.get('MQTT_CA_FILE');

    const opts: mqtt.IClientOptions = {
      clientId: `wrm-backend-${process.pid}-${Math.random().toString(36).substring(2, 8)}`,
      username: username || undefined,
      password: password || undefined,
      protocolVersion: 5,
      reconnectPeriod: 2000,
      connectTimeout: 10000,
      clean: false, // Persistent session
    };

    if (caFile && fs.existsSync(caFile)) {
      opts.ca = fs.readFileSync(caFile);
      this.logger.log(`Loaded CA certificate from ${caFile}`);
    }

    this.logger.log(`Connecting to MQTT broker at ${url}...`);
    this.client = mqtt.connect(url, opts);

    this.client.on('connect', () => {
      this.isConnected = true;
      this.logger.log('Connected to MQTT broker.');
      void this.resubscribeAll();
    });

    this.client.on('reconnect', () => {
      this.logger.warn('Reconnecting to MQTT broker...');
    });

    this.client.on('offline', () => {
      this.isConnected = false;
      this.logger.warn('MQTT broker is offline.');
    });

    this.client.on('error', (err) => {
      this.logger.error(`MQTT error: ${err.message}`, err.stack);
    });

    this.client.on('message', (topic, payload) => {
      const work = this.dispatch(topic, payload).finally(() => this.inFlight.delete(work));
      this.inFlight.add(work);
    });
  }

  isHealthy(): boolean {
    return this.isConnected;
  }

  async publish(
    topic: string,
    message: string | Buffer | object,
    options?: MqttPublishOptions,
  ): Promise<void> {
    if (this.usesDeviceHttp(topic)) return;

    const payload =
      typeof message === 'object' && !Buffer.isBuffer(message)
        ? JSON.stringify(message)
        : message;

    const opts: mqtt.IClientPublishOptions = {
      qos: options?.qos ?? 1,
      retain: options?.retain ?? false,
      properties: options?.messageExpiryInterval
        ? { messageExpiryInterval: options.messageExpiryInterval }
        : undefined,
    };

    return new Promise((resolve, reject) => {
      this.client.publish(topic, payload, opts, (err) => {
        if (err) {
          this.logger.error(`Failed to publish to [${topic}]: ${err.message}`);
          return reject(err);
        }
        resolve();
      });
    });
  }

  subscribe(topic: string, handler: MqttMessageHandler): Promise<void> {
    const list = this.handlers.get(topic) ?? [];
    list.push(handler);
    this.handlers.set(topic, list);

    if (this.isConnected) {
      return this.subscribeTopic(topic);
    }
    return Promise.resolve();
  }

  private subscribeTopic(topic: string): Promise<void> {
    const sharedGroup = this.config.get('MQTT_SHARED_GROUP');
    // If not already a shared subscription and contains wildcards, use shared subscription
    const hasWildcards = topic.includes('+') || topic.includes('#');
    const fullTopic =
      topic.startsWith('$share/') || !hasWildcards
        ? topic
        : `$share/${sharedGroup}/${topic}`;

    return new Promise<void>((resolve, reject) => {
      this.client.subscribe(fullTopic, { qos: 1 }, (err) => {
        if (err) {
          this.logger.error(`Subscription failed for [${fullTopic}]: ${err.message}`);
          reject(err);
        } else {
          this.logger.log(`Subscribed to MQTT topic [${fullTopic}]`);
          this.subscribedTopics.add(fullTopic);
          resolve();
        }
      });
    });
  }

  async waitUntilReady(): Promise<void> {
    for (let i = 0; i < 50; i++) {
      if (this.isConnected) {
        await this.pendingSubscriptions;
        return;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  private resubscribeAll(): Promise<void> {
    const promises = Array.from(this.handlers.keys()).map((topic) =>
      this.subscribeTopic(topic).catch((err: unknown) => {
        this.logger.error(`Resubscribe error for ${topic}: ${err instanceof Error ? err.message : String(err)}`);
      }),
    );
    this.pendingSubscriptions = Promise.all(promises).then(() => {});
    return this.pendingSubscriptions;
  }

  private async dispatch(topic: string, payload: Buffer): Promise<void> {
    if (this.usesDeviceHttp(topic)) return;

    for (const [pattern, handlerList] of this.handlers.entries()) {
      if (this.topicMatches(pattern, topic)) {
        for (const handler of handlerList) {
          try {
            await handler(topic, payload);
          } catch (err) {
            this.logger.error(`Error in MQTT handler for topic [${topic}]: ${(err as Error).message}`, (err as Error).stack);
          }
        }
      }
    }
  }

  private usesDeviceHttp(topic: string): boolean {
    const machineId = /^wrm\/(WRM-\d{3,6})\//.exec(topic)?.[1];
    return machineId !== undefined && Object.hasOwn(this.config.get('DEVICE_API_KEYS'), machineId);
  }

  private topicMatches(pattern: string, topic: string): boolean {
    const cleanPattern = pattern.replace(/^\$share\/[^/]+\//, '');
    const patternParts = cleanPattern.split('/');
    const topicParts = topic.split('/');

    for (let i = 0; i < patternParts.length; i++) {
      if (patternParts[i] === '#') return true;
      if (patternParts[i] === '+') continue;
      if (patternParts[i] !== topicParts[i]) return false;
    }

    return patternParts.length === topicParts.length;
  }

  /**
   * Graceful shutdown (rolling deploys): 1) unsubscribe, so the broker hands new messages to the other backend
   * instances of the shared group; 2) let messages already received finish (DB is closed later, in
   * onApplicationShutdown); 3) disconnect cleanly. Each step is bounded by SHUTDOWN_GRACE_MS.
   */
  async onModuleDestroy() {
    if (!this.client) return;
    const graceMs = this.config.get('SHUTDOWN_GRACE_MS');
    const within = <T>(p: Promise<T>) =>
      Promise.race([p.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), graceMs))]);

    if (this.isConnected && this.subscribedTopics.size > 0) {
      this.logger.log(`Unsubscribing from ${this.subscribedTopics.size} MQTT topics...`);
      const topics = [...this.subscribedTopics];
      await within(new Promise<void>((resolve) => this.client.unsubscribe(topics, () => resolve())));
    }

    if (this.inFlight.size > 0) {
      this.logger.log(`Waiting for ${this.inFlight.size} MQTT message(s) to finish...`);
      if (!(await within(Promise.allSettled([...this.inFlight])))) {
        this.logger.warn(`${this.inFlight.size} MQTT message(s) still running after ${graceMs} ms`);
      }
    }

    this.logger.log('Disconnecting from MQTT broker...');
    const closed = await within(new Promise<void>((resolve) => this.client.end(false, {}, () => resolve())));
    if (!closed) {
      this.client.end(true);
      this.logger.warn('MQTT client force-closed.');
    } else {
      this.logger.log('MQTT client closed.');
    }
  }
}
