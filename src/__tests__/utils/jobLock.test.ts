import { describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import mongoose from 'mongoose';
import { connectTestDB, disconnectTestDB, clearTestDB } from '../helpers/db.js';
import { runExclusive, registerScheduler, stopAllSchedulers } from '../../utils/jobLock.js';

beforeAll(async () => {
    await connectTestDB();
});

afterAll(async () => {
    await disconnectTestDB();
});

beforeEach(async () => {
    await clearTestDB();
});

describe('runExclusive (cross-instance job lock)', () => {
    it('lets only one of several concurrent runs execute', async () => {
        let executions = 0;
        const job = async () => {
            executions += 1;
            await new Promise((r) => setTimeout(r, 100));
        };

        const results = await Promise.all(Array.from({ length: 5 }, () => runExclusive('job-a', 60_000, job)));

        expect(executions).toBe(1);
        expect(results.filter((r) => r.ran)).toHaveLength(1);
    });

    it('releases the lock so the next scheduled run can execute', async () => {
        expect((await runExclusive('job-b', 60_000, async () => 1)).ran).toBe(true);
        expect((await runExclusive('job-b', 60_000, async () => 2)).ran).toBe(true);
    });

    it('releases the lock even when the job throws', async () => {
        await expect(
            runExclusive('job-c', 60_000, async () => {
                throw new Error('boom');
            })
        ).rejects.toThrow('boom');
        expect((await runExclusive('job-c', 60_000, async () => 'ok')).ran).toBe(true);
    });

    it('takes over a lease left behind by a crashed instance once it expires', async () => {
        await mongoose.connection.db!.collection('job_locks').insertOne({
            _id: 'job-d' as any,
            owner: 'dead-instance',
            lockedUntil: new Date(Date.now() - 1000),
            acquiredAt: new Date(Date.now() - 60_000),
        });
        expect((await runExclusive('job-d', 60_000, async () => 'ok')).ran).toBe(true);
    });

    it('does not run while another instance holds an unexpired lease', async () => {
        await mongoose.connection.db!.collection('job_locks').insertOne({
            _id: 'job-e' as any,
            owner: 'other-instance',
            lockedUntil: new Date(Date.now() + 60_000),
            acquiredAt: new Date(),
        });
        let ran = false;
        const res = await runExclusive('job-e', 60_000, async () => {
            ran = true;
        });
        expect(res.ran).toBe(false);
        expect(ran).toBe(false);
    });
});

describe('stopAllSchedulers', () => {
    it('stops every registered scheduler', () => {
        let stopped = 0;
        registerScheduler({ stop: () => (stopped += 1) });
        registerScheduler({ stop: () => (stopped += 1) });
        stopAllSchedulers();
        expect(stopped).toBe(2);
    });
});
