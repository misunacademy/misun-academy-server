import { describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import mongoose from 'mongoose';
import { connectTestDB, disconnectTestDB, clearTestDB } from '../helpers/db.js';
import { EmailLogModel } from '../../models/email.model.js';
import { runExclusive, JOB_LOCK_COLLECTION } from '../../utils/jobLock.js';
import {
    SystemHealthService,
    classifyJob,
    overallHealth,
    maskEmail,
} from '../../modules/SystemHealth/systemHealth.service.js';

const HOUR = 60 * 60 * 1000;

beforeAll(async () => {
    await connectTestDB();
});

afterAll(async () => {
    await disconnectTestDB();
});

beforeEach(async () => {
    await clearTestDB();
});

describe('job run recording (runExclusive)', () => {
    const lockDoc = (name: string) =>
        mongoose.connection.db!.collection(JOB_LOCK_COLLECTION).findOne({ _id: name as never });

    it('records a successful run', async () => {
        await runExclusive('job-ok', 60_000, async () => 'done');
        const doc = await lockDoc('job-ok');
        expect(doc?.lastStatus).toBe('success');
        expect(doc?.lastFinishedAt).toBeInstanceOf(Date);
        expect(doc?.lastSuccessAt).toBeInstanceOf(Date);
        expect(typeof doc?.lastDurationMs).toBe('number');
        expect(doc?.lastError).toBeUndefined();
    });

    it('records a failed run, still rethrows, and clears the error after a later success', async () => {
        await expect(
            runExclusive('job-x', 60_000, async () => {
                throw new Error('boom');
            })
        ).rejects.toThrow('boom');
        let doc = await lockDoc('job-x');
        expect(doc?.lastStatus).toBe('failed');
        expect(doc?.lastError).toBe('boom');

        await runExclusive('job-x', 60_000, async () => undefined);
        doc = await lockDoc('job-x');
        expect(doc?.lastStatus).toBe('success');
        expect(doc?.lastError).toBeUndefined();
    });
});

describe('classifyJob', () => {
    const now = Date.now();
    it('flags never-run, running, failed, late and ok', () => {
        expect(classifyJob(undefined, HOUR, now)).toBe('never');
        expect(classifyJob({ lockedUntil: new Date(now + 1000) }, HOUR, now)).toBe('running');
        expect(classifyJob({ lockedUntil: new Date(0), lastStatus: 'failed', lastFinishedAt: new Date(now) }, HOUR, now)).toBe('failed');
        expect(classifyJob({ lockedUntil: new Date(0), lastStatus: 'success', lastFinishedAt: new Date(now - 3 * HOUR) }, 2 * HOUR, now)).toBe('late');
        expect(classifyJob({ lockedUntil: new Date(0), lastStatus: 'success', lastFinishedAt: new Date(now - HOUR) }, 2 * HOUR, now)).toBe('ok');
    });

    it('falls back to acquiredAt for lock docs written before run tracking', () => {
        expect(classifyJob({ lockedUntil: new Date(0), acquiredAt: new Date(now - HOUR) }, 2 * HOUR, now)).toBe('ok');
    });
});

describe('overallHealth', () => {
    const base = {
        dbState: 'connected',
        dbPingMs: 5,
        email: { failed24h: 0, oldestPendingMinutes: null },
        cloudinary: { state: 'ok' as const },
        jobs: [{ health: 'ok' as const }],
    };

    it('is ok when everything is fine', () => {
        expect(overallHealth(base)).toEqual({ status: 'ok', issues: [] });
    });

    it('is down when the database is not connected', () => {
        expect(overallHealth({ ...base, dbState: 'disconnected' }).status).toBe('down');
    });

    it('is degraded and explains why', () => {
        const r = overallHealth({
            ...base,
            email: { failed24h: 2, oldestPendingMinutes: 45 },
            cloudinary: { state: 'error', message: 'unknown api_key' },
            jobs: [{ health: 'failed' }, { health: 'late' }],
        });
        expect(r.status).toBe('degraded');
        expect(r.issues).toHaveLength(5);
        expect(r.issues.join(' ')).toContain('unknown api_key');
    });
});

describe('maskEmail', () => {
    it('keeps the domain and hides most of the name', () => {
        expect(maskEmail('rahim.uddin@gmail.com')).toBe('rah***@gmail.com');
        expect(maskEmail('ab@x.com')).toBe('a***@x.com');
        expect(maskEmail('not-an-email')).toBe('***');
    });
});

describe('SystemHealthService.getSystemHealth', () => {
    it('summarises the email queue and lists every known job', async () => {
        const old = new Date(Date.now() - 2 * HOUR);
        await EmailLogModel.create([
            { to: 'learner1@example.com', subject: 'Welcome', html: '<p/>', status: 'pending' },
            { to: 'learner2@example.com', subject: 'Receipt', html: '<p/>', status: 'failed', attempts: 3, lastError: 'SMTP 550' },
            { to: 'learner3@example.com', subject: 'Done', html: '<p/>', status: 'sent' },
        ]);
        await EmailLogModel.collection.updateOne({ status: 'pending' }, { $set: { createdAt: old } });

        const health = await SystemHealthService.getSystemHealth();

        expect(health.database.state).toBe('connected');
        expect(health.email).toMatchObject({ pending: 1, sent24h: 1, failed24h: 1 });
        expect(health.email!.oldestPendingMinutes).toBeGreaterThanOrEqual(119);
        expect(health.email!.recentFailures[0]).toMatchObject({ to: 'lea***@example.com', lastError: 'SMTP 550' });
        expect(health.jobs.map((j) => j.name)).toContain('payment-maintenance');
        expect(health.jobs.every((j) => j.health === 'never')).toBe(true);
        expect(health.status).toBe('degraded');
        expect(health.api.uptimeSeconds).toBeGreaterThanOrEqual(0);
    });
});
