import crypto from 'crypto';
import { NextFunction, Request, Response } from 'express';
import env from '../config/env.js';
import { requireAuth, requireAdmin } from './betterAuth.js';

// Constant-time compare so response timing doesn't leak the secret.
const safeEqual = (a: string, b: string): boolean => {
    const bufA = crypto.createHash('sha256').update(a).digest();
    const bufB = crypto.createHash('sha256').update(b).digest();
    return crypto.timingSafeEqual(bufA, bufB);
};

/**
 * Allow either a scheduler holding `Authorization: Bearer <CRON_SECRET>` (Vercel
 * Cron, external cron, ops runbook) or a signed-in admin triggering the job by
 * hand. When CRON_SECRET is unset the secret path is closed entirely and only
 * admins may call the endpoint.
 */
export const allowCronSecret = (
    req: Request,
    res: Response,
    next: NextFunction
) => {
    const authHeader = req.headers.authorization ?? '';
    if (env.CRON_SECRET && safeEqual(authHeader, `Bearer ${env.CRON_SECRET}`)) {
        return next();
    }
    requireAuth(req, res, () => requireAdmin(req, res, next));
};
