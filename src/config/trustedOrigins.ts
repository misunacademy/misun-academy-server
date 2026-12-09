import env from './env.js';

// Local dev frontends. Trusting them in production would let any page served
// from a visitor's own machine (or a malicious local app) make credentialed
// cross-origin calls and pass CSRF/redirect checks.
const DEV_FRONTEND_ORIGINS = ['http://localhost:3000', 'http://localhost:3001'];

export const isDevLikeEnv = (nodeEnv: string = env.NODE_ENV): boolean =>
    nodeEnv === 'development' || nodeEnv === 'test';

/**
 * Single source of truth for frontend origins allowed by CORS, Socket.IO,
 * CSRF Origin checks and auth redirect allowlists.
 */
export const getTrustedFrontendUrls = (nodeEnv: string = env.NODE_ENV): string[] =>
    [
        env.MA_FRONTEND_URL,
        env.EP_FRONTEND_URL,
        env.CLIENT_URL,
        ...(isDevLikeEnv(nodeEnv) ? DEV_FRONTEND_ORIGINS : []),
    ].filter((s): s is string => Boolean(s));
