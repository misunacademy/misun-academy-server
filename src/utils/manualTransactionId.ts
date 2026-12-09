import { StatusCodes } from 'http-status-codes';
import ApiError from '../errors/ApiError.js';
import { escapeRegExp } from './escapeRegExp.js';
import { PaymentModel } from '../modules/Payment/payment.model.js';
import { BootcampPurchaseModel } from '../modules/Bootcamp/bootcampPurchase.model.js';
import { DigitalProductOrderModel } from '../modules/DigitalProduct/digitalProductOrder.model.js';

/**
 * Canonical form of a manually submitted payment reference (PhonePe / UPI /
 * bKash transaction ID): no whitespace, upper case. "abc 123" and "ABC123"
 * are the same payment.
 */
export const normalizeManualTxnId = (value: string): string => value.replace(/\s+/g, '').toUpperCase();

// Exact match ignoring case — older rows were stored trimmed only, so they may
// be mixed case. (Anchored + escaped, so user input can't act as a pattern.)
const sameIdIgnoringCase = (normalized: string) => ({
    $regex: `^${escapeRegExp(normalized)}$`,
    $options: 'i',
});

/**
 * One real payment can only pay for one thing. Reject a manual transaction ID
 * that was already submitted for a course enrollment, a bootcamp recording or
 * a digital product, unless that earlier submission was rejected. Admin review
 * is the last line of defence; this stops the obvious reuse up front.
 */
export const assertManualTxnIdUnused = async (normalized: string): Promise<void> => {
    if (!normalized) {
        throw new ApiError(StatusCodes.BAD_REQUEST, 'Transaction ID is required');
    }
    const pattern = sameIdIgnoringCase(normalized);

    const [coursePayment, bootcampPurchase, digitalOrder] = await Promise.all([
        PaymentModel.exists({ 'gatewayResponse.phonePeTransactionId': pattern }),
        BootcampPurchaseModel.exists({ transactionId: pattern, status: { $ne: 'rejected' } }),
        DigitalProductOrderModel.exists({ transactionId: pattern, status: { $ne: 'rejected' } }),
    ]);

    if (coursePayment || bootcampPurchase || digitalOrder) {
        throw new ApiError(
            StatusCodes.CONFLICT,
            'This transaction ID has already been submitted. Please use your original submission or contact support.'
        );
    }
};
