/**
 * Regression tests for the digital-product payment bypass: an order may only
 * become `paid` after the SSLCommerz validation API confirms val_id and the
 * validated tran_id / amount / currency match the order.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, jest } from '@jest/globals';
import { Types } from 'mongoose';
import { connectTestDB, disconnectTestDB, clearTestDB } from '../helpers/db.js';
import { DigitalProductService } from '../../modules/DigitalProduct/digitalProduct.service.js';
import { DigitalProductOrderModel } from '../../modules/DigitalProduct/digitalProductOrder.model.js';
import { paymentGatewayAdapter } from '../../services/paymentGatewayAdapter.js';

const validateSpy = jest.spyOn(paymentGatewayAdapter, 'validate');

const TRAN_ID = 'DP_TRX_TEST_1';

const createPendingOrder = (overrides: Record<string, unknown> = {}) =>
    DigitalProductOrderModel.create({
        orderNumber: `DP-${Math.random().toString(36).slice(2)}`,
        product: new Types.ObjectId(),
        productSnapshot: { title: 'Script', slug: 'script', software: 'photoshop' },
        customer: { name: 'Buyer', email: 'buyer@example.com', phone: '01700000000' },
        paymentMethod: 'SSLCommerz',
        currency: 'BDT',
        amount: 500,
        transactionId: TRAN_ID,
        status: 'pending',
        downloadToken: `tok_${Math.random().toString(36).slice(2)}`,
        ...overrides,
    });

const statusOf = async () => (await DigitalProductOrderModel.findOne({ transactionId: TRAN_ID }))?.status;

beforeAll(async () => {
    await connectTestDB();
});

afterAll(async () => {
    await disconnectTestDB();
});

beforeEach(async () => {
    await clearTestDB();
    validateSpy.mockReset();
});

afterEach(() => {
    validateSpy.mockReset();
});

describe('DigitalProductService.finalizeSSLCommerzPayment', () => {
    it('does NOT mark paid from a bare status=VALID without val_id (forged IPN)', async () => {
        await createPendingOrder();
        await DigitalProductService.finalizeSSLCommerzPayment(TRAN_ID, 'VALID');
        expect(await statusOf()).toBe('pending');
        expect(validateSpy).not.toHaveBeenCalled();
    });

    it('does NOT mark paid when the gateway rejects a made-up val_id', async () => {
        await createPendingOrder();
        validateSpy.mockResolvedValueOnce({ status: 'INVALID_TRANSACTION' });
        await DigitalProductService.finalizeSSLCommerzPayment(TRAN_ID, 'VALID', 'fake-val-id');
        expect(await statusOf()).toBe('pending');
    });

    it('does NOT mark paid when the validated amount is lower than the order amount', async () => {
        await createPendingOrder();
        validateSpy.mockResolvedValueOnce({ status: 'VALID', tran_id: TRAN_ID, amount: '1.00', currency: 'BDT' });
        await DigitalProductService.finalizeSSLCommerzPayment(TRAN_ID, 'VALID', 'val-1');
        expect(await statusOf()).toBe('pending');
    });

    it('does NOT mark paid when the val_id belongs to another transaction', async () => {
        await createPendingOrder();
        validateSpy.mockResolvedValueOnce({ status: 'VALID', tran_id: 'OTHER_TRX', amount: '500.00', currency: 'BDT' });
        await DigitalProductService.finalizeSSLCommerzPayment(TRAN_ID, 'VALID', 'val-other');
        expect(await statusOf()).toBe('pending');
    });

    it('marks paid when the gateway validates a matching payment', async () => {
        await createPendingOrder();
        validateSpy.mockResolvedValueOnce({ status: 'VALID', tran_id: TRAN_ID, amount: '500.00', currency: 'BDT' });
        const order = await DigitalProductService.finalizeSSLCommerzPayment(TRAN_ID, 'VALID', 'val-ok');
        expect(order?.status).toBe('paid');
        expect(await statusOf()).toBe('paid');
    });

    it('ignores an anonymous failure report (no callback key) for a pending order', async () => {
        await createPendingOrder();
        await DigitalProductService.finalizeSSLCommerzPayment(TRAN_ID, 'failed');
        expect(await statusOf()).toBe('pending');
    });

    it('rejects a pending order on a trusted (HMAC-keyed) cancel report', async () => {
        await createPendingOrder();
        await DigitalProductService.finalizeSSLCommerzPayment(TRAN_ID, 'cancel', undefined, {
            trustedFailureReport: true,
        });
        expect(await statusOf()).toBe('rejected');
    });

    it('never downgrades a paid order', async () => {
        await createPendingOrder({ status: 'paid' });
        await DigitalProductService.finalizeSSLCommerzPayment(TRAN_ID, 'cancel', undefined, {
            trustedFailureReport: true,
        });
        expect(await statusOf()).toBe('paid');
    });
});
