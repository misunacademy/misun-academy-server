import { describe, it, expect } from '@jest/globals';
import env from '../../config/env.js';
import { getSharedDomain } from '../../middlewares/csrfProtection.js';

const configured = env.AUTH_COOKIE_DOMAIN?.trim().replace(/^\./, '');

describe('CSRF cookie domain', () => {
    it.each([
        ['api.misunacademy.com', '.misunacademy.com'],
        ['misunacademy.com', '.misunacademy.com'],
        ['api.example.com.bd', '.example.com.bd'],
        ['www.shop.co.uk', '.shop.co.uk'],
        ['localhost', undefined],
        ['127.0.0.1', undefined],
    ])('%s → %s', (host, expected) => {
        // A configured AUTH_COOKIE_DOMAIN that matches the host wins.
        if (configured && (host === configured || host.endsWith(`.${configured}`))) {
            expect(getSharedDomain(host)).toBe(`.${configured}`);
        } else {
            expect(getSharedDomain(host)).toBe(expected);
        }
    });

    it('never returns a bare multi-part public suffix', () => {
        expect(getSharedDomain('com.bd')).toBeUndefined();
    });
});
