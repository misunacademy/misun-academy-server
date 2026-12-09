import { describe, it, expect } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import env from '../../config/env.js';
import { allowCronSecret } from '../../middlewares/cronAuth.js';

const app = express();
app.get('/job', allowCronSecret, (_req, res) => {
    res.json({ ran: true });
});

const secretConfigured = Boolean(env.CRON_SECRET);

describe('allowCronSecret', () => {
    (secretConfigured ? it : it.skip)('runs the job with the correct bearer secret', async () => {
        const res = await request(app).get('/job').set('Authorization', `Bearer ${env.CRON_SECRET}`);
        expect(res.status).toBe(200);
    });

    it('falls through to admin auth (401) with a wrong or missing secret', async () => {
        expect((await request(app).get('/job').set('Authorization', 'Bearer nope')).status).toBe(401);
        expect((await request(app).get('/job')).status).toBe(401);
    });
});
