import { describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import type { Options } from 'express-rate-limit';
import { connectTestDB, disconnectTestDB, clearTestDB } from '../helpers/db.js';
import { MongoRateLimitStore } from '../../middlewares/mongoRateLimitStore.js';
import { createRateLimiter } from '../../middlewares/rateLimit.js';

const makeStore = (prefix: string, windowMs = 60_000) => {
    const store = new MongoRateLimitStore(prefix);
    store.init({ windowMs } as Options);
    return store;
};

beforeAll(async () => {
    await connectTestDB();
});

afterAll(async () => {
    await disconnectTestDB();
});

beforeEach(async () => {
    await clearTestDB();
});

describe('MongoRateLimitStore', () => {
    it('counts hits in MongoDB so separate instances share one budget', async () => {
        const instanceA = makeStore('auth-strict');
        const instanceB = makeStore('auth-strict');
        await instanceA.increment('1.2.3.4');
        await instanceB.increment('1.2.3.4');
        const third = await instanceA.increment('1.2.3.4');
        expect(third.totalHits).toBe(3);

        const doc = await mongoose.connection.db!.collection('rate_limits').findOne({ _id: 'auth-strict:1.2.3.4' as any });
        expect(doc?.hits).toBe(3);
    });

    it('keeps limiter prefixes independent', async () => {
        await makeStore('auth-strict').increment('1.2.3.4');
        const other = await makeStore('api').increment('1.2.3.4');
        expect(other.totalHits).toBe(1);
    });

    it('starts a fresh window once the previous one expired', async () => {
        const store = makeStore('short', 50);
        await store.increment('k');
        await store.increment('k');
        await new Promise((r) => setTimeout(r, 80));
        const after = await store.increment('k');
        expect(after.totalHits).toBe(1);
    });

    it('is atomic under concurrent increments', async () => {
        const store = makeStore('race');
        await Promise.all(Array.from({ length: 25 }, () => store.increment('k')));
        const last = await store.increment('k');
        expect(last.totalHits).toBe(26);
    });

    it('decrement and resetKey adjust the shared counter', async () => {
        const store = makeStore('adj');
        await store.increment('k');
        await store.increment('k');
        await store.decrement('k');
        expect((await store.increment('k')).totalHits).toBe(2);
        await store.resetKey('k');
        expect((await store.increment('k')).totalHits).toBe(1);
    });
});

describe('createRateLimiter with the shared store', () => {
    it('returns 429 once the limit is exceeded', async () => {
        const app = express();
        app.use(createRateLimiter({ prefix: `e2e-${Date.now()}`, max: 2, windowMs: 60_000 }));
        app.get('/', (_req, res) => {
            res.json({ ok: true });
        });

        expect((await request(app).get('/')).status).toBe(200);
        expect((await request(app).get('/')).status).toBe(200);
        expect((await request(app).get('/')).status).toBe(429);
    });

    it('does not count requests the skip predicate exempts (gateway IPNs)', async () => {
        const app = express();
        app.use(
            createRateLimiter({
                prefix: `skip-${Date.now()}`,
                max: 1,
                windowMs: 60_000,
                skip: (req) => req.path === '/payments/webhook',
            })
        );
        app.post('/payments/webhook', (_req, res) => {
            res.json({ ok: true });
        });

        for (let i = 0; i < 3; i++) {
            expect((await request(app).post('/payments/webhook')).status).toBe(200);
        }
    });
});

describe('RATE_LIMIT_DISABLED (load testing)', () => {
    it('is never honoured in production', async () => {
        const { rateLimitsDisabled } = await import('../../middlewares/rateLimit.js');
        expect(rateLimitsDisabled('production', 'true')).toBe(false);
    });

    it('only disables limits outside production when explicitly "true"', async () => {
        const { rateLimitsDisabled } = await import('../../middlewares/rateLimit.js');
        expect(rateLimitsDisabled('stage', 'true')).toBe(true);
        expect(rateLimitsDisabled('stage', undefined)).toBe(false);
        expect(rateLimitsDisabled('development', '1')).toBe(false);
    });
});
