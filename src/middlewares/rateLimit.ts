import { NextFunction, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { MongoRateLimitStore } from './mongoRateLimitStore.js';
import env from '../config/env.js';

interface RateLimiterOptions {
    prefix: string;
    max: number;
    windowMs: number;
    message?: string;
    keyByUser?: boolean;
    /** Return true to bypass this limiter for a request. */
    skip?: (req: Request) => boolean;
}

// NOTE on keyByUser: app-level limiters (app.ts) run before auth, so they
// always fall back to IP. Route-level limiters mounted AFTER requireAuth
// (e.g. chat, manual enrollment) do see req.user and key by user correctly.
const requestKey = (req: Request, keyByUser?: boolean): string => {
    if (keyByUser && (req as any).user?.id) {
        return `user:${(req as any).user.id}`;
    }
    return req.ip || 'unknown';
};

/**
 * Load tests run from a single IP and would only measure the limiter. Staging
 * can set RATE_LIMIT_DISABLED=true; production always enforces limits, even
 * if the flag is set by mistake.
 */
export const rateLimitsDisabled = (nodeEnv: string = env.NODE_ENV, flag = env.RATE_LIMIT_DISABLED): boolean =>
    nodeEnv !== 'production' && flag === 'true';

export const createRateLimiter = (options: RateLimiterOptions) => {
    const { prefix, max, windowMs, message, keyByUser, skip } = options;

    return rateLimit({
        windowMs,
        max,
        message: message || 'Too many requests, please try again later',
        standardHeaders: true,
        legacyHeaders: false,
        keyGenerator: (req: Request) => requestKey(req, keyByUser),
        // Shared across instances; keys are namespaced by `prefix` so each
        // limiter keeps its own counters in the one collection.
        store: new MongoRateLimitStore(prefix),
        skip: (req: Request) => rateLimitsDisabled() || (skip ? skip(req) : false),
        handler: (_req: Request, res: Response, _next: NextFunction) => {
            res.setHeader('Retry-After', String(Math.ceil(windowMs / 1000)));
            res.status(429).json({
                success: false,
                message: message || 'Too many requests, please try again later',
            });
        },
    });
};
