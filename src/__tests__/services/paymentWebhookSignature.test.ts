import { describe, it, expect } from '@jest/globals';
import crypto from 'crypto';
import env from '../../config/env.js';
import { PaymentService } from '../../modules/Payment/payment.service.js';

const md5 = (v: string) => crypto.createHash('md5').update(v).digest('hex');

const baseIpn = {
    tran_id: 'MA-TEST-1',
    val_id: 'VAL123',
    amount: '5000.00',
    currency: 'BDT',
    status: 'VALID',
    store_id: 'teststore',
    card_type: 'VISA-Dutch Bangla',
};

// Reference implementation of SSLCommerz's documented hash check.
const signDocumented = (body: Record<string, string>, keys: string[], password: string) => {
    const pairs: Record<string, string> = {};
    for (const k of keys) pairs[k] = body[k] ?? '';
    pairs.store_passwd = md5(password);
    return md5(Object.keys(pairs).sort().map((k) => `${k}=${pairs[k]}`).join('&'));
};

const KEYS = ['amount', 'card_type', 'currency', 'status', 'store_id', 'tran_id', 'val_id'];

describe('PaymentService.verifyWebhookSignature', () => {
    const password = env.SSL_STORE_PASSWORD!;

    it('accepts an IPN signed with the documented SSLCommerz scheme', () => {
        const body = { ...baseIpn, verify_key: KEYS.join(','), verify_sign: signDocumented(baseIpn, KEYS, password) };
        expect(PaymentService.verifyWebhookSignature(body)).toBe(true);
    });

    it('rejects a tampered amount', () => {
        const body = {
            ...baseIpn,
            verify_key: KEYS.join(','),
            verify_sign: signDocumented(baseIpn, KEYS, password),
            amount: '1.00',
        };
        expect(PaymentService.verifyWebhookSignature(body)).toBe(false);
    });

    it('rejects a signature made with the wrong store password', () => {
        const body = { ...baseIpn, verify_key: KEYS.join(','), verify_sign: signDocumented(baseIpn, KEYS, 'guess') };
        expect(PaymentService.verifyWebhookSignature(body)).toBe(false);
    });

    it('rejects a verify_key that omits the payment-identifying fields', () => {
        const keys = ['status'];
        const body = { ...baseIpn, verify_key: keys.join(','), verify_sign: signDocumented(baseIpn, keys, password) };
        expect(PaymentService.verifyWebhookSignature(body)).toBe(false);
    });

    it('still accepts the legacy scheme (fallback, logged)', () => {
        const legacy = md5(password + KEYS.map((k) => (baseIpn as Record<string, string>)[k] ?? '').join(''));
        const body = { ...baseIpn, verify_key: KEYS.join(','), verify_sign: legacy };
        expect(PaymentService.verifyWebhookSignature(body)).toBe(true);
    });

    it('rejects missing signature params', () => {
        expect(PaymentService.verifyWebhookSignature({ ...baseIpn })).toBe(false);
    });
});
