import { Injectable, OnModuleInit, OnApplicationBootstrap, OnModuleDestroy, Logger, Inject } from '@nestjs/common';
import { QueueService } from '../queues/queue.service';
import { ConfigService } from '../config/config.service';
import { Queue } from 'bullmq';

export interface RepeatableScheduleDef {
  name: string;
  everyMs?: number;
  cronPattern?: string;
  processor: () => Promise<void>;
}

@Injectable()
export class SweepsScheduler implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(SweepsScheduler.name);
  private sweepQueue!: Queue;
  private readonly registeredSchedules: RepeatableScheduleDef[] = [];
  private resyncTimer?: NodeJS.Timeout;

  constructor(
    @Inject(QueueService) private readonly queues: QueueService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  registerSchedule(schedule: RepeatableScheduleDef): void {
    const existingIndex = this.registeredSchedules.findIndex((s) => s.name === schedule.name);
    if (existingIndex >= 0) {
      this.registeredSchedules[existingIndex] = schedule;
    } else {
      this.registeredSchedules.push(schedule);
    }

    if (this.sweepQueue) {
      this.upsertSchedule(schedule).catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.error(`Failed to upsert schedule [${schedule.name}]: ${msg}`);
      });
    }
  }

  async onModuleInit() {
    const runMode = this.config.get('RUN_MODE');
    if (runMode === 'api') {
      this.logger.log('SweepsScheduler disabled in RUN_MODE=api');
      return;
    }

    this.sweepQueue = this.queues.getQueue('sweeps.repeatable');

    this.queues.createWorker(
      'sweeps.repeatable',
      async (job) => {
        const schedule = this.registeredSchedules.find((s) => s.name === job.name);
        if (schedule) {
          await schedule.processor();
        } else {
          this.logger.warn(`No schedule handler found for repeatable job [${job.name}]`);
        }
      },
      { concurrency: 5 },
    );

    await this.upsertAllSchedulers();
  }

  async onApplicationBootstrap() {
    const runMode = this.config.get('RUN_MODE');
    if (runMode === 'api') {
      return;
    }
    await this.upsertAllSchedulers();

    // Redis can lose its data (FLUSHALL, failover, new volume) while the worker keeps running: the job
    // schedulers would then be gone for good and no sweep (expiry, offline, reconcile) would run again.
    // Re-upserting is idempotent, so do it periodically (Deployment §7: Redis loss only delays work).
    const everyMs = this.config.get('SWEEP_RESYNC_SECONDS') * 1000;
    this.resyncTimer = setInterval(() => {
      this.upsertAllSchedulers(true).catch((err: unknown) => {
        this.logger.error(`Sweep schedule resync failed: ${err instanceof Error ? err.message : String(err)}`);
      });
    }, everyMs);
    this.resyncTimer.unref();
  }

  onModuleDestroy() {
    if (this.resyncTimer) clearInterval(this.resyncTimer);
  }

  async upsertAllSchedulers(quiet = false): Promise<void> {
    if (!this.sweepQueue) {
      return;
    }

    if (!quiet) this.logger.log(`Upserting ${this.registeredSchedules.length} repeatable sweep schedules into Redis...`);
    for (const schedule of this.registeredSchedules) {
      await this.upsertSchedule(schedule);
    }
    if (!quiet) this.logger.log('All sweep schedules registered.');
  }

  private async upsertSchedule(schedule: RepeatableScheduleDef): Promise<void> {
    if (!this.sweepQueue) return;
    if (schedule.everyMs) {
      await this.sweepQueue.upsertJobScheduler(
        `scheduler:${schedule.name}`,
        { every: schedule.everyMs },
        { name: schedule.name },
      );
    } else if (schedule.cronPattern) {
      await this.sweepQueue.upsertJobScheduler(
        `scheduler:${schedule.name}`,
        { pattern: schedule.cronPattern },
        { name: schedule.name },
      );
    }
  }
}
