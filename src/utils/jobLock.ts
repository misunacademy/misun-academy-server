import crypto from 'crypto';
import os from 'os';
import mongoose from 'mongoose';
import { logger } from '../config/logger.js';

export const JOB_LOCK_COLLECTION = 'job_locks';
const COLLECTION = JOB_LOCK_COLLECTION;
const INSTANCE_ID = `${os.hostname()}:${process.pid}:${crypto.randomBytes(4).toString('hex')}`;

/**
 * One document per job. Besides the lease, it keeps the outcome of the last
 * run so the admin System Health page can show when each job last ran and
 * whether it worked (the lock doc is the one place every instance writes).
 */
export type JobLockDoc = {
    _id: string;
    owner: string;
    lockedUntil: Date;
    acquiredAt: Date;
    lastFinishedAt?: Date;
    lastStatus?: 'success' | 'failed';
    lastDurationMs?: number;
    lastError?: string;
    lastSuccessAt?: Date;
};
type LockDoc = JobLockDoc;

const MAX_ERROR_LENGTH = 500;

/**
 * Run `fn` only if no other instance currently holds the lock `name`.
 *
 * Every server instance runs the same in-process schedulers, so without this
 * two containers (or old + new during a rolling deploy) would run the same
 * job at the same time. The lock lives in MongoDB with a lease (`ttlMs`): a
 * crashed holder can't block the job forever — the lease simply expires.
 *
 * Returns `{ ran: false }` when another instance holds the lock.
 */
export async function runExclusive<T>(
    name: string,
    ttlMs: number,
    fn: () => Promise<T>
): Promise<{ ran: true; result: T } | { ran: false }> {
    const db = mongoose.connection.db;
    if (mongoose.connection.readyState !== 1 || !db) {
        logger.warn({ job: name }, 'Skipping scheduled job: database not connected');
        return { ran: false };
    }
    const coll = db.collection<LockDoc>(COLLECTION);
    const now = new Date();

    try {
        await coll.findOneAndUpdate(
            { _id: name, lockedUntil: { $lte: now } },
            { $set: { owner: INSTANCE_ID, lockedUntil: new Date(now.getTime() + ttlMs), acquiredAt: now } },
            { upsert: true }
        );
    } catch (err) {
        // Duplicate key: the doc exists with an unexpired lease → held elsewhere.
        if ((err as { code?: number }).code === 11000) {
            logger.info({ job: name }, 'Scheduled job already running on another instance; skipping');
            return { ran: false };
        }
        throw err;
    }

    const startedAt = Date.now();
    let outcome: Partial<LockDoc> = {};
    try {
        const result = await fn();
        outcome = { lastStatus: 'success', lastSuccessAt: new Date(), lastError: undefined };
        return { ran: true, result };
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        outcome = { lastStatus: 'failed', lastError: message.slice(0, MAX_ERROR_LENGTH) };
        throw error;
    } finally {
        const { lastError, ...rest } = outcome;
        // Release only our own lease (it may have expired and been taken over)
        // and record how the run went.
        await coll
            .updateOne(
                { _id: name, owner: INSTANCE_ID },
                {
                    $set: {
                        lockedUntil: new Date(0),
                        lastFinishedAt: new Date(),
                        lastDurationMs: Date.now() - startedAt,
                        ...rest,
                        ...(lastError ? { lastError } : {}),
                    },
                    ...(lastError ? {} : { $unset: { lastError: '' } }),
                }
            )
            .catch((err) => logger.warn({ err, job: name }, 'Failed to release job lock'));
    }
}

/** Fire-and-forget wrapper for timers/cron callbacks: never throws. */
export const runScheduledJob = (name: string, ttlMs: number, fn: () => Promise<unknown>): Promise<void> =>
    runExclusive(name, ttlMs, fn).then(
        () => undefined,
        (error) => {
            logger.error({ err: error, job: name }, 'Scheduled job failed');
        }
    );

// ── Timer registry so graceful shutdown can stop every scheduler ──

type Stoppable = { stop: () => void };
const stoppables = new Set<Stoppable>();

export const registerScheduler = (handle: Stoppable): void => {
    stoppables.add(handle);
};

export const timeoutHandle = (timer: NodeJS.Timeout): Stoppable => ({ stop: () => clearTimeout(timer) });
export const intervalHandle = (timer: NodeJS.Timeout): Stoppable => ({ stop: () => clearInterval(timer) });

export const stopAllSchedulers = (): void => {
    for (const handle of stoppables) {
        try {
            handle.stop();
        } catch {
            // ignore
        }
    }
    stoppables.clear();
};
