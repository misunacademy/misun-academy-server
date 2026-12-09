import mongoose from 'mongoose';
import env from '../../config/env.js';
import { getCloudinaryStatus, type CloudinaryStatus } from '../../config/cloudinary.js';
import { EmailLogModel } from '../../models/email.model.js';
import { JOB_LOCK_COLLECTION, type JobLockDoc } from '../../utils/jobLock.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/**
 * Every job that runs through runScheduledJob(). `maxGapMs` is how long a
 * healthy job can go without finishing a run before it's flagged "late"
 * (the interval plus slack for restarts/deploys).
 */
export const KNOWN_JOBS: ReadonlyArray<{ name: string; label: string; schedule: string; maxGapMs: number }> = [
    { name: 'batch-auto-transition', label: 'Batch auto-transition', schedule: 'Every hour', maxGapMs: 2 * HOUR },
    { name: 'payment-maintenance', label: 'Payment maintenance', schedule: 'Every hour', maxGapMs: 2 * HOUR },
    { name: 'batch-start-reminders', label: 'Batch start reminders', schedule: 'Daily 09:00 (Dhaka)', maxGapMs: DAY + 2 * HOUR },
    { name: 'employee-birthday-reminders', label: 'Employee birthday reminders', schedule: 'Daily 09:00 (Dhaka)', maxGapMs: DAY + 2 * HOUR },
    { name: 'chat-conversation-purge', label: 'Chat conversation purge', schedule: 'Daily 03:00 (Dhaka)', maxGapMs: DAY + 2 * HOUR },
];

type Health = 'ok' | 'degraded' | 'down';
export type JobHealth = 'ok' | 'running' | 'late' | 'failed' | 'never';

const DB_STATES: Record<number, string> = { 0: 'disconnected', 1: 'connected', 2: 'connecting', 3: 'disconnecting' };
const SLOW_DB_MS = 1000;
const STUCK_EMAIL_MINUTES = 30;
const RECENT_FAILURES = 10;
const PROCESS_STARTED_AT = new Date(Date.now() - process.uptime() * 1000);

const mb = (bytes: number) => Math.round((bytes / 1024 / 1024) * 10) / 10;

/** "abc***@gmail.com" — enough to recognise, not a full address on screen. */
export const maskEmail = (email: string): string => {
    const [user, domain] = email.split('@');
    if (!domain) return '***';
    return `${user.slice(0, Math.min(3, Math.max(1, user.length - 1)))}***@${domain}`;
};

const toIso = (d?: Date | null) => (d ? new Date(d).toISOString() : null);

export function classifyJob(
    doc: Partial<JobLockDoc> | undefined,
    maxGapMs: number,
    now = Date.now()
): JobHealth {
    if (!doc) return 'never';
    if (doc.lockedUntil && new Date(doc.lockedUntil).getTime() > now) return 'running';
    if (doc.lastStatus === 'failed') return 'failed';
    // Older lock docs predate run tracking: fall back to the last start.
    const last = doc.lastFinishedAt ?? doc.acquiredAt;
    if (!last) return 'never';
    return now - new Date(last).getTime() > maxGapMs ? 'late' : 'ok';
}

async function databaseStatus() {
    const readyState = mongoose.connection.readyState;
    const state = DB_STATES[readyState] ?? 'unknown';
    if (readyState !== 1 || !mongoose.connection.db) return { state, pingMs: null as number | null };
    const started = performance.now();
    try {
        await mongoose.connection.db.admin().ping();
        return { state, pingMs: Math.round(performance.now() - started) };
    } catch {
        return { state: 'unreachable', pingMs: null as number | null };
    }
}

async function emailStatus() {
    const since = new Date(Date.now() - DAY);
    const [byStatus, sent24h, failed24h, oldestPending, recentFailures] = await Promise.all([
        EmailLogModel.aggregate<{ _id: string; count: number }>([
            { $match: { status: { $in: ['pending', 'processing'] } } },
            { $group: { _id: '$status', count: { $sum: 1 } } },
        ]),
        EmailLogModel.countDocuments({ status: 'sent', updatedAt: { $gte: since } }),
        EmailLogModel.countDocuments({ status: 'failed', updatedAt: { $gte: since } }),
        EmailLogModel.findOne({ status: 'pending' }).sort({ createdAt: 1 }).select('createdAt').lean(),
        EmailLogModel.find({ status: 'failed' })
            .sort({ updatedAt: -1 })
            .limit(RECENT_FAILURES)
            .select('to subject attempts lastError updatedAt')
            .lean(),
    ]);
    const count = (s: string) => byStatus.find((b) => b._id === s)?.count ?? 0;
    return {
        pending: count('pending'),
        processing: count('processing'),
        sent24h,
        failed24h,
        oldestPendingMinutes: oldestPending
            ? Math.round((Date.now() - new Date(oldestPending.createdAt).getTime()) / 60000)
            : null,
        recentFailures: recentFailures.map((f) => ({
            to: maskEmail(f.to),
            subject: f.subject,
            attempts: f.attempts,
            lastError: f.lastError?.slice(0, 300) ?? null,
            at: toIso(f.updatedAt as Date),
        })),
    };
}

async function jobStatus() {
    const db = mongoose.connection.db;
    const docs = db ? await db.collection<JobLockDoc>(JOB_LOCK_COLLECTION).find({}).toArray() : [];
    const byName = new Map(docs.map((d) => [d._id, d]));
    const now = Date.now();
    return KNOWN_JOBS.map((job) => {
        const doc = byName.get(job.name);
        return {
            name: job.name,
            label: job.label,
            schedule: job.schedule,
            health: classifyJob(doc, job.maxGapMs, now),
            lastStartedAt: toIso(doc?.acquiredAt),
            lastFinishedAt: toIso(doc?.lastFinishedAt),
            lastSuccessAt: toIso(doc?.lastSuccessAt),
            lastStatus: doc?.lastStatus ?? null,
            lastDurationMs: doc?.lastDurationMs ?? null,
            lastError: doc?.lastError ?? null,
        };
    });
}

export function overallHealth(input: {
    dbState: string;
    dbPingMs: number | null;
    email: { failed24h: number; oldestPendingMinutes: number | null };
    cloudinary: CloudinaryStatus;
    jobs: { health: JobHealth }[];
}): { status: Health; issues: string[] } {
    if (input.dbState !== 'connected') return { status: 'down', issues: [`Database is ${input.dbState}`] };
    const issues: string[] = [];
    if (input.dbPingMs != null && input.dbPingMs > SLOW_DB_MS) issues.push(`Database is slow (${input.dbPingMs} ms ping)`);
    if (input.email.failed24h > 0) issues.push(`${input.email.failed24h} email(s) failed in the last 24 hours`);
    if (input.email.oldestPendingMinutes != null && input.email.oldestPendingMinutes > STUCK_EMAIL_MINUTES) {
        issues.push(`Oldest queued email has waited ${input.email.oldestPendingMinutes} minutes`);
    }
    if (input.cloudinary.state === 'error' || input.cloudinary.state === 'not_configured') {
        issues.push(`Image uploads unavailable: ${input.cloudinary.message ?? 'Cloudinary unreachable'}`);
    }
    const failed = input.jobs.filter((j) => j.health === 'failed').length;
    const late = input.jobs.filter((j) => j.health === 'late').length;
    if (failed) issues.push(`${failed} scheduled job(s) failed on their last run`);
    if (late) issues.push(`${late} scheduled job(s) haven't run on time`);
    return { status: issues.length ? 'degraded' : 'ok', issues };
}

const getSystemHealth = async () => {
    const database = await databaseStatus();
    const connected = database.state === 'connected';
    const [email, jobs, cloudinary] = await Promise.all([
        connected ? emailStatus() : Promise.resolve(null),
        connected ? jobStatus() : Promise.resolve([]),
        getCloudinaryStatus(),
    ]);
    const mem = process.memoryUsage();
    const { status, issues } = overallHealth({
        dbState: database.state,
        dbPingMs: database.pingMs,
        email: email ?? { failed24h: 0, oldestPendingMinutes: null },
        cloudinary,
        jobs,
    });

    return {
        status,
        issues,
        checkedAt: new Date().toISOString(),
        api: {
            environment: env.NODE_ENV,
            nodeVersion: process.version,
            startedAt: PROCESS_STARTED_AT.toISOString(),
            uptimeSeconds: Math.round(process.uptime()),
            memory: { rssMb: mb(mem.rss), heapUsedMb: mb(mem.heapUsed), heapTotalMb: mb(mem.heapTotal) },
        },
        database,
        email,
        cloudinary,
        jobs,
    };
};

export const SystemHealthService = { getSystemHealth };
