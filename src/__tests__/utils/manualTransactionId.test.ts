import { describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import { Types } from 'mongoose';
import { connectTestDB, disconnectTestDB, clearTestDB } from '../helpers/db.js';
import { normalizeManualTxnId, assertManualTxnIdUnused } from '../../utils/manualTransactionId.js';
import { DigitalProductOrderModel } from '../../modules/DigitalProduct/digitalProductOrder.model.js';
import { BootcampPurchaseModel } from '../../modules/Bootcamp/bootcampPurchase.model.js';

beforeAll(async () => {
    await connectTestDB();
});

afterAll(async () => {
    await disconnectTestDB();
});

beforeEach(async () => {
    await clearTestDB();
});

const digitalOrder = (transactionId: string, status: 'pending' | 'paid' | 'rejected' = 'pending') =>
    DigitalProductOrderModel.create({
        orderNumber: `DP-${Math.random().toString(36).slice(2)}`,
        product: new Types.ObjectId(),
        productSnapshot: { title: 'Script', slug: 'script', software: 'photoshop' },
        customer: { name: 'Buyer', email: 'buyer@example.com', phone: '9999999999' },
        paymentMethod: 'PhonePe_Manual',
        currency: 'INR',
        amount: 199,
        transactionId,
        status,
        downloadToken: `tok_${Math.random().toString(36).slice(2)}`,
    });

describe('normalizeManualTxnId', () => {
    it('removes whitespace and upper-cases', () => {
        expect(normalizeManualTxnId('  t2401 abc 9x ')).toBe('T2401ABC9X');
    });
});

describe('assertManualTxnIdUnused', () => {
    it('rejects the same ID in a different letter case (legacy mixed-case rows)', async () => {
        await digitalOrder('t2401abc9x');
        await expect(assertManualTxnIdUnused('T2401ABC9X')).rejects.toMatchObject({ statusCode: 409 });
    });

    it('rejects an ID already used for a different product type (bootcamp)', async () => {
        await BootcampPurchaseModel.create({
            user: new Types.ObjectId(),
            bootcamp: new Types.ObjectId(),
            amount: 500,
            currency: 'INR',
            method: 'PhonePe_Manual',
            transactionId: 'UPI777',
            status: 'pending',
        });
        await expect(assertManualTxnIdUnused('UPI777')).rejects.toMatchObject({ statusCode: 409 });
    });

    it('allows reuse only when the earlier submission was rejected', async () => {
        await digitalOrder('REJ123', 'rejected');
        await expect(assertManualTxnIdUnused('REJ123')).resolves.toBeUndefined();
    });

    it('treats regex characters as literal text', async () => {
        await digitalOrder('ABC123');
        await expect(assertManualTxnIdUnused('.*')).resolves.toBeUndefined();
    });
});
