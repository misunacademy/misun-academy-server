import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import request from 'supertest';
import type { Express } from 'express';
import { connectTestDB, disconnectTestDB } from '../helpers/db.js';
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/test-placeholder';
process.env.BETTER_AUTH_SECRET = process.env.BETTER_AUTH_SECRET || 'test-secret-test-secret-test-secret';
process.env.BETTER_AUTH_URL = process.env.BETTER_AUTH_URL || 'http://localhost:5000/api/v1/auth';
process.env.GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || 'test-google-id';
process.env.GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || 'test-google-secret';
process.env.SUPER_ADMIN_EMAIL = process.env.SUPER_ADMIN_EMAIL || 'super@test.local';
process.env.SUPER_ADMIN_PASSWORD = process.env.SUPER_ADMIN_PASSWORD || 'superpass123';
process.env.SSL_STORE_ID = process.env.SSL_STORE_ID || 'test-store';
process.env.SSL_STORE_PASSWORD = process.env.SSL_STORE_PASSWORD || 'test-store-pass';
process.env.SSL_IS_LIVE = process.env.SSL_IS_LIVE || 'false';
process.env.SSL_VALIDATION_API = process.env.SSL_VALIDATION_API || 'https://sandbox.sslcommerz.com/validator/api/validationserverAPI.php';
process.env.SERVER_URL = process.env.SERVER_URL || 'http://localhost:5000';
process.env.MA_FRONTEND_URL = process.env.MA_FRONTEND_URL || 'http://localhost:3000';
process.env.EP_FRONTEND_URL = process.env.EP_FRONTEND_URL || 'http://localhost:3001';
process.env.EMAIL_USER = process.env.EMAIL_USER || 'test@example.com';
process.env.EMAIL_PASS = process.env.EMAIL_PASS || 'test-email-pass';

let app: Express;

beforeAll(async () => {
    await connectTestDB();
    const { initializeAuth } = await import('../../config/betterAuth.js');
    await initializeAuth();
    app = (await import('../../app.js')).default;
});

afterAll(async () => {
    await disconnectTestDB();
});

describe('health endpoints (Docker HEALTHCHECK uses /ready)', () => {
    it('/health and /ready report healthy with the DB connected', async () => {
        const health = await request(app).get('/health');
        expect(health.status).toBe(200);
        expect(health.body).toMatchObject({ success: true, db: 'connected' });

        const ready = await request(app).get('/ready');
        expect(ready.status).toBe(200);
        expect(ready.body).toMatchObject({ success: true, status: 'ready' });
    });

    it('do not expose internals (memory, uptime, versions, env)', async () => {
        const res = await request(app).get('/health');
        const body = JSON.stringify(res.body).toLowerCase();
        for (const word of ['memory', 'uptime', 'version', 'mongo_uri', 'heap']) {
            expect(body).not.toContain(word);
        }
    });

    it('are not rate limited or CSRF-blocked (outside /api/v1)', async () => {
        for (let i = 0; i < 5; i++) {
            expect((await request(app).get('/ready')).status).toBe(200);
        }
    });

    it('unknown routes return a JSON 404, not an HTML stack trace', async () => {
        const res = await request(app).get('/api/v1/definitely-not-a-route');
        expect(res.status).toBe(404);
        expect(res.headers['content-type']).toMatch(/json/);
        expect(JSON.stringify(res.body)).not.toMatch(/at .*\.(ts|js):\d+/);
    });
});
