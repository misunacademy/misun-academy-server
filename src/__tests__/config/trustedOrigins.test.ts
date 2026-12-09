import { describe, it, expect } from '@jest/globals';
import env from '../../config/env.js';
import { getTrustedFrontendUrls, isDevLikeEnv } from '../../config/trustedOrigins.js';

describe('getTrustedFrontendUrls', () => {
    it('does not trust localhost frontends in production or staging', () => {
        for (const nodeEnv of ['production', 'stage']) {
            expect(isDevLikeEnv(nodeEnv)).toBe(false);
            // Only the explicitly configured frontends — no implicit localhost.
            expect(getTrustedFrontendUrls(nodeEnv)).toEqual(
                [env.MA_FRONTEND_URL, env.EP_FRONTEND_URL, env.CLIENT_URL].filter(Boolean)
            );
        }
    });

    it('trusts localhost frontends in development and test', () => {
        expect(getTrustedFrontendUrls('development')).toEqual(
            expect.arrayContaining(['http://localhost:3000', 'http://localhost:3001'])
        );
        expect(isDevLikeEnv('test')).toBe(true);
    });
});
