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
const TRUSTED_ORIGIN = 'http://localhost:3000';
const SIGN_IN = '/api/v1/auth/server/sign-in/email';

beforeAll(async () => {
    await connectTestDB();
    const { initializeAuth } = await import('../../config/betterAuth.js');
    await initializeAuth();
    app = (await import('../../app.js')).default;
});

afterAll(async () => {
    await disconnectTestDB();
});

describe('CSRF protection on /api/v1/auth/server/* (login/logout CSRF)', () => {
    it('rejects a cross-site urlencoded form POST to sign-in', async () => {
        const res = await request(app)
            .post(SIGN_IN)
            .set('Origin', 'https://evil.example')
            .type('form')
            .send({ email: 'attacker@test.local', password: 'Str0ngPassw0rd!' });
        expect(res.status).toBe(403);
    });

    it('rejects a sign-out POST with no Origin, Referer or CSRF token', async () => {
        const res = await request(app).post('/api/v1/auth/server/sign-out').send({});
        expect(res.status).toBe(403);
    });

    it('lets a trusted-origin request through to Better Auth', async () => {
        const res = await request(app)
            .post(SIGN_IN)
            .set('Origin', TRUSTED_ORIGIN)
            .send({ email: 'nobody@test.local', password: 'wrong-password-123' });
        expect(res.status).not.toBe(403);
    });

    it('accepts a matching double-submit token without Origin', async () => {
        const res = await request(app)
            .post(SIGN_IN)
            .set('Cookie', 'XSRF-TOKEN=abc123')
            .set('X-CSRF-Token', 'abc123')
            .send({ email: 'nobody@test.local', password: 'wrong-password-123' });
        expect(res.status).not.toBe(403);
    });
});

describe('server redirect allowlist', () => {
    it.each(['/\\evil.com', '/\\/evil.com', '/\t/evil.com', '//evil.com', 'https://evil.example/x', 'javascript:alert(1)'])(
        'rejects callbackURL %j',
        async (callbackURL) => {
            const res = await request(app)
                .post(SIGN_IN)
                .set('Origin', TRUSTED_ORIGIN)
                .send({ email: 'nobody@test.local', password: 'wrong-password-123', callbackURL });
            expect(res.status).toBe(400);
        }
    );

    it('accepts a same-origin path', async () => {
        const res = await request(app)
            .post(SIGN_IN)
            .set('Origin', TRUSTED_ORIGIN)
            .send({ email: 'nobody@test.local', password: 'wrong-password-123', callbackURL: '/my-classes' });
        expect(res.status).not.toBe(400);
    });
});
