import { redactQueryParams } from '@forge/observability';
import { sql } from 'drizzle-orm';
import { fromDrizzle, type JobWithMetadata } from 'pg-boss';
import { db } from '../db/client.js';
import { traceStep } from '../lib/error-tracking.js';
import { logger } from '../lib/logger.js';
import { affectedBy, boss } from '../queue/boss.js';
import { consumerOf, type Delivery, registryMismatches } from './consumers.js';
import { CONSUMER_NAMES, type DeliveryJob, queueOf } from './queues.js';

/**
 * The backstop poll: a commit wakes its consumers in-process, so polling only covers the rest. A
 * test that waits on a retry the wake cannot reach (a delivery put back by pg-boss) passes a shorter
 * `pollSeconds` to `startOutboxWorker`; the server never does.
 */
const POLL_SECONDS = 10;

/** The `cause` of the error an inbox throws when pg-boss handed this attempt to another worker (its heartbeat lapsed), or it is settled. */
const LEASE_LOST = Symbol('lease-lost');

const workers = new Map<string, string>();

async function runDelivery(consumerName: string, job: JobWithMetadata<DeliveryJob>): Promise<void> {
  const queue = queueOf(consumerName);
  const { type, payload } = job.data;
  const attempt = { id: job.id, retryCount: job.retryCount };
  const delivery: Delivery = {
    id: job.id,
    eventId: job.data.eventId,
    createdAt: new Date(job.data.createdAt),
    attempt: job.retryCount + 1,
    run: job.data.run ?? null,
    inbox: (write) =>
      db.transaction(async (tx) => {
        const out = await write(tx);
        const completed = await boss.complete(queue, attempt, null, { db: fromDrizzle(tx, sql) });
        if (affectedBy(completed) !== 1)
          throw new Error(`delivery ${job.id} is no longer this worker's`, { cause: LEASE_LOST });
        return out;
      }),
  };

  const consumer = consumerOf(type, consumerName);
  // one line per delivery, so the last thing a process did before it died is in our own log
  logger.info(
    { queue, consumer: consumerName, type, eventId: job.data.eventId, attempt: delivery.attempt },
    'outbox.deliver',
  );
  try {
    if (!consumer) throw new Error(`no consumer \`${consumerName}\` is registered for \`${type}\``);
    await consumer.handle(payload, delivery);
  } catch (err) {
    if (err instanceof Error && err.cause === LEASE_LOST) {
      logger.warn({ deliveryId: job.id, consumer: consumerName }, err.message);
      throw err;
    }
    const error = redactQueryParams(err instanceof Error ? err.message : String(err), err);
    const died = job.retryCount >= job.retryLimit;
    logger.error(
      { err, deliveryId: job.id, eventId: job.data.eventId, type, consumer: consumerName },
      'outbox: consumer failed',
    );
    traceStep({
      category: died ? 'outbox.dead' : 'outbox.failed',
      level: died ? 'error' : 'warning',
      data: { deliveryId: job.id, type, consumer: consumerName, attempt: delivery.attempt, error },
    });
    if (died && consumer?.onDeadLetter) {
      await consumer
        .onDeadLetter(payload, error, delivery)
        .catch((hookErr: unknown) =>
          logger.error({ err: hookErr, deliveryId: job.id }, 'outbox: dead-letter handler failed'),
        );
    }
    throw err;
  }
}

/** Called after an emitting transaction commits. A no-op for a consumer this process does not work. */
export function wakeConsumers(consumers: Iterable<string>): void {
  for (const consumer of consumers) {
    const id = workers.get(consumer);
    if (id) boss.notifyWorker(id);
  }
}

/**
 * Starts one worker per consumer queue. Every consumer must be registered first: a registry that
 * disagrees with `OUTBOX_CONSUMERS` refuses to start, naming each disagreement. Idempotent.
 */
export async function startOutboxWorker(options: { pollSeconds?: number } = {}): Promise<void> {
  if (workers.size > 0) return;
  const mismatches = registryMismatches();
  if (mismatches.length > 0) {
    throw new Error(
      `outbox: the registered consumers disagree with OUTBOX_CONSUMERS: ${mismatches.join('; ')}`,
    );
  }
  for (const consumer of CONSUMER_NAMES) {
    const id = await boss.work(
      queueOf(consumer),
      {
        batchSize: 1,
        includeMetadata: true,
        pollingIntervalSeconds: options.pollSeconds ?? POLL_SECONDS,
      },
      async ([job]: JobWithMetadata<DeliveryJob>[]) => {
        if (!job) return;
        // an issue's deliveries are strict FIFO, so this one settling is what makes its successor
        // fetchable; pg-boss never bursts at batch size 1, so without this wake the successor waits
        // out the backstop poll — 10 s per event queued behind one issue
        try {
          await runDelivery(consumer, job);
        } finally {
          wakeConsumers([consumer]);
        }
      },
    );
    workers.set(consumer, id);
  }
}

export async function stopOutboxWorker(): Promise<void> {
  const running = [...workers];
  workers.clear();
  for (const [consumer, id] of running) {
    await boss
      .offWork(queueOf(consumer), { id })
      .catch((err) => logger.warn({ err, consumer }, 'outbox: offWork failed'));
  }
}
