import { FilterQuery, Types } from 'mongoose';
import crypto from 'crypto';
import path from 'path';
import { StatusCodes } from 'http-status-codes';
import ApiError from '../../errors/ApiError.js';
import config from '../../config/env.js';
import { logger } from '../../config/logger.js';
import cloudinary, { isCloudinaryConfigured } from '../../config/cloudinary.js';
import { paymentGatewayAdapter } from '../../services/paymentGatewayAdapter.js';
import { toSearchPattern } from '../../utils/escapeRegExp.js';
import { normalizeManualTxnId, assertManualTxnIdUnused } from '../../utils/manualTransactionId.js';
import { DigitalProductModel } from './digitalProduct.model.js';
import { DigitalProductOrderModel } from './digitalProductOrder.model.js';
import { IDigitalProduct } from './digitalProduct.interface.js';
import {
    IDigitalProductOrder,
    DigitalProductOrderStatus,
} from './digitalProductOrder.interface.js';
import {
    sendDigitalProductPurchasedEmail,
    sendDigitalProductManualSubmittedEmail,
    sendDigitalProductRejectedEmail,
} from '../../services/misunAcademyEmails.js';

const generateOrderNumber = (): string => {
    const timestamp = Date.now().toString(36).toUpperCase();
    const random = crypto.randomBytes(3).toString('hex').toUpperCase();
    return `DP-${timestamp}-${random}`;
};

const generateTransactionId = (): string => {
    return `DP_TRX_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
};

const getCallbackKey = (transactionId: string): string => {
    // Never fall back to a hard-coded string: a known secret makes every
    // callback key forgeable.
    const secret = config.SSL_STORE_PASSWORD || config.BETTER_AUTH_SECRET;
    return crypto.createHmac('sha256', secret).update(transactionId).digest('hex').slice(0, 16);
};

const buildOrdersFilter = (query: {
    status?: DigitalProductOrderStatus;
    paymentMethod?: string;
    search?: string;
}): FilterQuery<IDigitalProductOrder> => {
    const filter: FilterQuery<IDigitalProductOrder> = {};
    if (query.status) {
        filter.status = query.status;
    }
    if (query.paymentMethod) {
        filter.paymentMethod = query.paymentMethod;
    }
    const search = toSearchPattern(query.search);
    if (search) {
        filter.$or = [
            { orderNumber: { $regex: search, $options: 'i' } },
            { transactionId: { $regex: search, $options: 'i' } },
            { 'customer.name': { $regex: search, $options: 'i' } },
            { 'customer.email': { $regex: search, $options: 'i' } },
            { 'customer.phone': { $regex: search, $options: 'i' } },
        ];
    }
    return filter;
};

const escapeCsvValue = (value: unknown): string => {
    const text = value === null || value === undefined ? '' : String(value);
    return `"${text.replace(/"/g, '""')}"`;
};

export class DigitalProductService {
    // --- Public Catalog ---

    static async getBootcampProducts(): Promise<IDigitalProduct[]> {
        return DigitalProductModel.find({
            isPublished: true,
        })
            .sort({ sortOrder: 1, createdAt: -1 })
            .lean();
    }

    /**
     * Paginated public catalog for the /digital-products page. Category pills
     * and search run on the server so pagination stays correct, and counts are
     * returned alongside the page meta.
     */
    static async getPublishedProducts(query: {
        page?: number;
        limit?: number;
        software?: string;
        search?: string;
    }) {
        const searchFilter: FilterQuery<IDigitalProduct> = { isPublished: true };
        // Public endpoint: never feed raw input to $regex (ReDoS / regex injection).
        const search = toSearchPattern(query.search);
        if (search) {
            searchFilter.$or = [
                { title: { $regex: search, $options: 'i' } },
                { tagline: { $regex: search, $options: 'i' } },
                { software: { $regex: search, $options: 'i' } },
            ];
        }

        const filter: FilterQuery<IDigitalProduct> = { ...searchFilter };
        if (query.software && query.software !== 'all') {
            filter.software = query.software;
        }

        const page = Math.max(1, Number(query.page) || 1);
        const limit = Math.max(1, Math.min(100, Number(query.limit) || 9));
        const skip = (page - 1) * limit;

        const [data, total, allCount, photoshopCount, illustratorCount, bundleCount] =
            await Promise.all([
                DigitalProductModel.find(filter)
                    .sort({ sortOrder: 1, createdAt: -1 })
                    .skip(skip)
                    .limit(limit)
                    .lean(),
                DigitalProductModel.countDocuments(filter),
                DigitalProductModel.countDocuments(searchFilter),
                DigitalProductModel.countDocuments({ ...searchFilter, software: 'photoshop' }),
                DigitalProductModel.countDocuments({ ...searchFilter, software: 'illustrator' }),
                DigitalProductModel.countDocuments({ ...searchFilter, software: 'bundle' }),
            ]);

        return {
            data,
            meta: {
                page,
                limit,
                total,
                totalPage: Math.ceil(total / limit),
                counts: {
                    all: allCount,
                    photoshop: photoshopCount,
                    illustrator: illustratorCount,
                    bundle: bundleCount,
                },
            },
        };
    }

    static async getProductBySlug(slug: string): Promise<IDigitalProduct> {
        const product = await DigitalProductModel.findOne({ slug: slug.toLowerCase() }).lean();
        if (!product) {
            throw new ApiError(StatusCodes.NOT_FOUND, 'Digital product not found');
        }
        return product;
    }

    // --- Admin Product CRUD ---

    static async getAllProductsAdmin(query: {
        search?: string;
        software?: string;
        isPublished?: boolean;
        status?: string;
        page?: number;
        limit?: number;
    }) {
        const filter: FilterQuery<IDigitalProduct> = {};
        const search = toSearchPattern(query.search);
        if (search) {
            filter.$or = [
                { title: { $regex: search, $options: 'i' } },
                { slug: { $regex: search, $options: 'i' } },
                { tagline: { $regex: search, $options: 'i' } },
            ];
        }
        if (query.software) {
            filter.software = query.software;
        }
        if (query.status === 'draft') {
            filter.isPublished = false;
        } else if (query.status === 'published') {
            filter.isPublished = true;
        } else if (typeof query.isPublished === 'boolean') {
            filter.isPublished = query.isPublished;
        }

        const page = Math.max(1, Number(query.page) || 1);
        const limit = Math.max(1, Math.min(500, Number(query.limit) || 20));
        const skip = (page - 1) * limit;

        const [data, total] = await Promise.all([
            DigitalProductModel.find(filter)
                .sort({ sortOrder: 1, createdAt: -1 })
                .skip(skip)
                .limit(limit)
                .lean(),
            DigitalProductModel.countDocuments(filter),
        ]);

        return {
            data,
            meta: {
                page,
                limit,
                total,
                totalPage: Math.ceil(total / limit),
            },
        };
    }

    static async createProduct(payload: Partial<IDigitalProduct>, adminUserId?: string) {
        if (payload.status) {
            payload.isPublished = payload.status === 'published';
        } else if (typeof payload.isPublished === 'boolean') {
            payload.status = payload.isPublished ? 'published' : 'draft';
        } else {
            payload.status = 'published';
            payload.isPublished = true;
        }

        const requestedSlug = (payload.slug || '').toLowerCase().trim().replace(/^-+|-+$/g, '');
        let baseSlug = requestedSlug;
        if (baseSlug.length < 2 && payload.title) {
            baseSlug = payload.title
                .toLowerCase()
                .trim()
                .replace(/[^a-z0-9\s-]/g, '')
                .replace(/\s+/g, '-')
                .replace(/-+/g, '-')
                .replace(/^-+|-+$/g, '');
        }
        if (baseSlug.length < 2) {
            baseSlug = `${payload.software || 'product'}-${Date.now().toString(36)}`;
        }
        let uniqueSlug = baseSlug;
        let counter = 1;
        while (await DigitalProductModel.exists({ slug: uniqueSlug })) {
            uniqueSlug = `${baseSlug}-${counter++}`;
        }
        payload.slug = uniqueSlug;

        if (payload.sortOrder === undefined) {
            // Append new products to the end of the admin-controlled order.
            const lastProduct = await DigitalProductModel.findOne()
                .sort({ sortOrder: -1 })
                .select('sortOrder')
                .lean();
            payload.sortOrder = (lastProduct?.sortOrder ?? -1) + 1;
        }

        const product = await DigitalProductModel.create({
            ...payload,
            slug: payload.slug,
            createdBy: adminUserId ? new Types.ObjectId(adminUserId) : undefined,
        });
        return product;
    }

    static async updateProduct(id: string, payload: Partial<IDigitalProduct>) {
        if (payload.status !== undefined) {
            payload.isPublished = payload.status === 'published';
        } else if (payload.isPublished !== undefined) {
            payload.status = payload.isPublished ? 'published' : 'draft';
        }

        if (payload.isPublished === true || payload.status === 'published') {
            const existing = await DigitalProductModel.findById(id).lean();
            if (!existing) {
                throw new ApiError(StatusCodes.NOT_FOUND, 'Digital product not found');
            }
            const scriptUrl = payload.scriptFile?.url ?? existing.scriptFile?.url;
            const guideUrl = payload.guidePdf?.url ?? existing.guidePdf?.url;
            if (!scriptUrl || !guideUrl) {
                throw new ApiError(
                    StatusCodes.BAD_REQUEST,
                    'Cannot publish product without script file and instruction guide PDF'
                );
            }
        }

        if (payload.slug) {
            const existing = await DigitalProductModel.findOne({
                slug: payload.slug.toLowerCase(),
                _id: { $ne: new Types.ObjectId(id) },
            });
            if (existing) {
                throw new ApiError(StatusCodes.CONFLICT, 'Slug already taken by another product');
            }
            payload.slug = payload.slug.toLowerCase();
        }

        const updated = await DigitalProductModel.findByIdAndUpdate(id, payload, {
            new: true,
            runValidators: true,
        }).lean();

        if (!updated) {
            throw new ApiError(StatusCodes.NOT_FOUND, 'Digital product not found');
        }
        return updated;
    }

    static async deleteProduct(id: string) {
        const deleted = await DigitalProductModel.findByIdAndDelete(id).lean();
        if (!deleted) {
            throw new ApiError(StatusCodes.NOT_FOUND, 'Digital product not found');
        }
        return deleted;
    }

    /**
     * Persist a manually arranged display order (admin drag & drop).
     *
     * Two modes:
     * 1. Page-wise reorder (existing): send items for one page + page/limit options.
     * 2. Global reorder: send ALL products with new sortOrder values — no page/limit needed.
     *
     * For global reorder, items should be [{ id: string, sortOrder: number }] covering ALL
     * products. Each product's sortOrder becomes its new position (0, 1, 2, ...).
     */
    static async reorderProducts(
        items: { id: string; sortOrder: number }[],
        options?: { page?: number; limit?: number }
    ) {
        if (!items.length) {
            return { reordered: 0 };
        }

        // Global reorder: no page/limit — place provided items in order and append
        // any remaining products so sortOrder stays contiguous (0..N-1).
        if (!options?.page && !options?.limit) {
            const all = await DigitalProductModel.find()
                .sort({ sortOrder: 1, createdAt: -1 })
                .select('_id')
                .lean();

            const allIdsSet = new Set(all.map((product) => product._id.toString()));
            const providedIds = items
                .map((item) => item.id)
                .filter((id) => allIdsSet.has(id));

            if (!providedIds.length) {
                return { reordered: 0 };
            }

            const providedSet = new Set(providedIds);
            const remainingIds = all
                .map((product) => product._id.toString())
                .filter((id) => !providedSet.has(id));

            const finalIds = [...providedIds, ...remainingIds];

            const result = await DigitalProductModel.bulkWrite(
                finalIds.map((id, index) => ({
                    updateOne: {
                        filter: { _id: new Types.ObjectId(id) },
                        update: { $set: { sortOrder: index } },
                    },
                }))
            );

            return { reordered: result.modifiedCount };
        }

        // Page-wise reorder (existing behavior preserved).
        const limit = Math.max(1, Math.min(100, options?.limit ?? items.length));
        const page = Math.max(1, options?.page ?? 1);
        const offset = (page - 1) * limit;

        const all = await DigitalProductModel.find()
            .sort({ sortOrder: 1, createdAt: -1 })
            .select('_id')
            .lean();

        const allIds = all.map((product) => product._id.toString());
        const allIdsSet = new Set(allIds);

        const orderedPageIds = items
            .map((item) => item.id)
            .filter((id) => allIdsSet.has(id));

        if (!orderedPageIds.length) {
            return { reordered: 0 };
        }

        const pageIds = new Set(orderedPageIds);
        const remainingIds = allIds.filter((id) => !pageIds.has(id));

        // The page's products occupied the [offset, offset + limit) slice, so
        // everything before the offset keeps its position after removal.
        const insertAt = Math.min(offset, remainingIds.length);
        const finalIds = [
            ...remainingIds.slice(0, insertAt),
            ...orderedPageIds,
            ...remainingIds.slice(insertAt),
        ];

        const result = await DigitalProductModel.bulkWrite(
            finalIds.map((id, index) => ({
                updateOne: {
                    filter: { _id: new Types.ObjectId(id) },
                    update: { $set: { sortOrder: index } },
                },
            }))
        );

        return { reordered: result.modifiedCount };
    }

    // --- Purchases & Checkout ---

    /**
     * Initiate SSLCommerz online payment for Bangladeshi / international cards & MFS
     */
    static async initiateSSLCommerzPayment(
        productId: string,
        customerData: { name: string; email: string; phone: string; address?: string; redirectPath?: string },
        userId?: string
    ) {
        const product = await DigitalProductModel.findById(productId).lean();
        if (!product || !product.isPublished) {
            throw new ApiError(StatusCodes.NOT_FOUND, 'Product not found or not available');
        }

        const amount = product.discountPriceBDT ?? product.priceBDT;
        if (amount <= 0) {
            throw new ApiError(
                StatusCodes.BAD_REQUEST,
                'This product is free. Please claim it without payment.'
            );
        }
        const orderNumber = generateOrderNumber();
        const transactionId = generateTransactionId();
        const callbackKey = getCallbackKey(transactionId);
        const downloadToken = crypto.randomBytes(24).toString('hex');

        const safeRedirectPath =
            customerData.redirectPath && customerData.redirectPath.startsWith('/')
                ? customerData.redirectPath
                : '/digital-products';

        const order = await DigitalProductOrderModel.create({
            orderNumber,
            product: product._id,
            productSnapshot: {
                title: product.title,
                slug: product.slug,
                software: product.software,
            },
            user: userId ? new Types.ObjectId(userId) : undefined,
            customer: {
                name: customerData.name,
                email: customerData.email.toLowerCase(),
                phone: customerData.phone,
                country: 'BD',
            },
            paymentMethod: 'SSLCommerz',
            currency: 'BDT',
            amount,
            transactionId,
            status: 'pending',
            downloadToken,
            gatewayResponse: { initiatedAt: new Date(), redirectPath: safeRedirectPath },
        });

        const paymentData = {
            store_id: config.SSL_STORE_ID,
            store_passwd: config.SSL_STORE_PASSWORD,
            total_amount: Number(amount).toFixed(2),
            currency: 'BDT',
            tran_id: transactionId,
            success_url: `${config.SERVER_URL}/api/v1/digital-products/payments/status?t=${transactionId}&k=${callbackKey}`,
            fail_url: `${config.SERVER_URL}/api/v1/digital-products/payments/status?t=${transactionId}&status=failed&k=${callbackKey}`,
            cancel_url: `${config.SERVER_URL}/api/v1/digital-products/payments/status?t=${transactionId}&status=cancel&k=${callbackKey}`,
            ipn_url: `${config.SERVER_URL}/api/v1/digital-products/payments/webhook`,
            product_name: product.title.slice(0, 50),
            cus_name: customerData.name || 'Student',
            cus_email: customerData.email,
            cus_add1: customerData.address || 'Dhaka, Bangladesh',
            cus_phone: customerData.phone || '01700000000',
            shipping_method: 'NO',
            product_category: 'Digital Goods',
            product_profile: 'non-physical-goods',
        };

        const response = await paymentGatewayAdapter.initiate(paymentData);

        if (response?.status === 'SUCCESS' && response?.GatewayPageURL) {
            order.gatewayResponse = {
                ...order.gatewayResponse,
                paymentUrl: response.GatewayPageURL,
                sessionKey: response.sessionkey,
                redirectPath: safeRedirectPath,
            };
            await order.save();
            return {
                paymentUrl: response.GatewayPageURL,
                orderNumber,
                transactionId,
            };
        }

        order.status = 'rejected';
        order.adminNote = response?.failedreason || 'Gateway initialization failed';
        await order.save();
        throw new ApiError(StatusCodes.BAD_GATEWAY, response?.failedreason || 'Failed to initiate payment gateway');
    }

    /**
     * Submit PhonePe manual payment exclusively for Indian customers
     */
    static async submitPhonePeManualOrder(
        productId: string,
        customerData: { name: string; email: string; phone: string },
        paymentData: { senderPhonePe: string; transactionId: string },
        userId?: string
    ) {
        const product = await DigitalProductModel.findById(productId).lean();
        if (!product || !product.isPublished) {
            throw new ApiError(StatusCodes.NOT_FOUND, 'Product not found or not available');
        }

        const amount = product.discountPriceINR ?? product.priceINR;
        if (amount <= 0) {
            throw new ApiError(
                StatusCodes.BAD_REQUEST,
                'This product is free for India. Please claim it without payment.'
            );
        }
        const orderNumber = generateOrderNumber();
        const downloadToken = crypto.randomBytes(24).toString('hex');

        // Normalized + checked across courses, bootcamps and digital products.
        const manualTxnId = normalizeManualTxnId(paymentData.transactionId);
        await assertManualTxnIdUnused(manualTxnId);

        const order = await DigitalProductOrderModel.create({
            orderNumber,
            product: product._id,
            productSnapshot: {
                title: product.title,
                slug: product.slug,
                software: product.software,
            },
            user: userId ? new Types.ObjectId(userId) : undefined,
            customer: {
                name: customerData.name,
                email: customerData.email.toLowerCase(),
                phone: customerData.phone,
                country: 'IN',
            },
            paymentMethod: 'PhonePe_Manual',
            currency: 'INR',
            amount,
            transactionId: manualTxnId,
            senderNumber: paymentData.senderPhonePe.trim(),
            status: 'pending',
            downloadToken,
        });

        // Trigger manual submission received email
        try {
            await sendDigitalProductManualSubmittedEmail(
                order.customer.email,
                order.customer.name,
                product.title,
                order.orderNumber
            );
        } catch (err) {
            logger.warn({ err }, 'Failed to queue manual order submission email');
        }

        return {
            orderNumber: order.orderNumber,
            status: 'pending',
            message: 'PhonePe manual payment submitted successfully. Your files will be unlocked upon verification.',
        };
    }

    /**
     * Claim a free product (effective price 0) without going through a payment
     * gateway. Creates an already-paid order so the standard download flow works.
     */
    static async claimFreeProduct(
        productId: string,
        customerData: { name: string; email: string; phone: string },
        userId?: string,
        preferredCurrency?: 'BDT' | 'INR'
    ) {
        const product = await DigitalProductModel.findById(productId).lean();
        if (!product || !product.isPublished) {
            throw new ApiError(StatusCodes.NOT_FOUND, 'Product not found or not available');
        }

        const bdtAmount = product.discountPriceBDT ?? product.priceBDT;
        const inrAmount = product.discountPriceINR ?? product.priceINR;
        const bdtFree = bdtAmount <= 0;
        const inrFree = inrAmount <= 0;

        if (!bdtFree && !inrFree) {
            throw new ApiError(
                StatusCodes.BAD_REQUEST,
                'This product is not free. Please complete the payment instead.'
            );
        }

        const currency: 'BDT' | 'INR' =
            preferredCurrency === 'BDT' && bdtFree
                ? 'BDT'
                : preferredCurrency === 'INR' && inrFree
                  ? 'INR'
                  : bdtFree
                    ? 'BDT'
                    : 'INR';

        // Idempotency: a customer who already owns the product just gets the
        // existing download token instead of creating duplicate orders.
        const existingFilter: FilterQuery<IDigitalProductOrder> = {
            product: product._id,
            status: 'paid',
        };
        if (userId) {
            existingFilter.user = new Types.ObjectId(userId);
        } else if (customerData.email) {
            existingFilter['customer.email'] = customerData.email.toLowerCase();
        }

        const existingOrder = await DigitalProductOrderModel.findOne(existingFilter)
            .sort({ createdAt: -1 })
            .lean();

        if (existingOrder) {
            return {
                orderNumber: existingOrder.orderNumber,
                downloadToken: existingOrder.downloadToken,
                alreadyClaimed: true,
            };
        }

        const orderNumber = generateOrderNumber();
        const downloadToken = crypto.randomBytes(24).toString('hex');

        const order = await DigitalProductOrderModel.create({
            orderNumber,
            product: product._id,
            productSnapshot: {
                title: product.title,
                slug: product.slug,
                software: product.software,
            },
            user: userId ? new Types.ObjectId(userId) : undefined,
            customer: {
                name: customerData.name || 'Student',
                email: customerData.email.toLowerCase(),
                phone: customerData.phone || 'N/A',
                country: currency === 'INR' ? 'IN' : 'BD',
            },
            paymentMethod: 'Free',
            currency,
            amount: 0,
            transactionId: `FREE-DP-${Date.now().toString(36).toUpperCase()}-${crypto
                .randomBytes(4)
                .toString('hex')
                .toUpperCase()}`,
            status: 'paid',
            downloadToken,
            reviewedAt: new Date(),
            adminNote: 'Free product claimed without payment',
            gatewayResponse: {
                source: 'free_claim',
                claimedAt: new Date(),
            },
        });

        await DigitalProductModel.findByIdAndUpdate(product._id, {
            $inc: { salesCount: 1 },
        });

        try {
            await sendDigitalProductPurchasedEmail({
                email: order.customer.email,
                name: order.customer.name,
                productTitle: product.title,
                orderNumber: order.orderNumber,
                scriptDownloadUrl: `${config.SERVER_URL}/api/v1/digital-products/download/${order.downloadToken}/script`,
                guideDownloadUrl: `${config.SERVER_URL}/api/v1/digital-products/download/${order.downloadToken}/guide`,
            });
        } catch (err) {
            logger.warn({ err }, 'Failed to send free digital product purchase email');
        }

        return {
            orderNumber: order.orderNumber,
            downloadToken: order.downloadToken,
            alreadyClaimed: false,
        };
    }

    /**
     * Finalize an SSLCommerz callback/webhook for a digital product order.
     *
     * Nothing the caller sends is trusted as proof of payment: an order only
     * becomes `paid` after the SSLCommerz validation API confirms `val_id` AND
     * the validated tran_id / amount / currency match this order. The IPN
     * endpoint is public and the browser can replay redirect URLs, so a bare
     * `{ tran_id, status: 'VALID' }` (or any made-up val_id) must not unlock
     * downloads.
     *
     * Failure/cancel reports without a val_id only move `pending → rejected`
     * when the caller proved knowledge of the HMAC callback key
     * (`trustedFailureReport`), so an anonymous POST can't kill a live order.
     */
    static async finalizeSSLCommerzPayment(
        transactionId: string,
        gatewayStatus: string | undefined,
        valId?: string,
        options: { trustedFailureReport?: boolean } = {}
    ): Promise<IDigitalProductOrder | null> {
        const order = await DigitalProductOrderModel.findOne({ transactionId });
        if (!order) {
            logger.warn({ transactionId }, 'SSLCommerz payment callback for unknown order');
            return null;
        }

        if (order.status === 'paid') {
            return order;
        }

        const normalizedStatus = String(gatewayStatus ?? '').trim().toLowerCase();
        const isFailureReport = ['failed', 'fail', 'cancel', 'cancelled', 'canceled'].includes(
            normalizedStatus
        );

        if (!valId) {
            if (isFailureReport && options.trustedFailureReport) {
                return DigitalProductService.markOrderRejected(
                    transactionId,
                    `SSLCommerz payment ${normalizedStatus}`
                );
            }
            logger.warn(
                { transactionId, gatewayStatus },
                'Digital product callback without val_id ignored (no gateway proof)'
            );
            return order;
        }

        // Network I/O happens outside any DB write; the paid transition below
        // is a conditional update so concurrent webhook + redirect only fire
        // the side effects once.
        let validation: Record<string, any>;
        try {
            validation = await paymentGatewayAdapter.validate(valId);
        } catch (err) {
            logger.error({ err, transactionId }, 'SSLCommerz validation API call failed');
            return order;
        }

        const validationStatus = String(validation?.status ?? '').toUpperCase();
        if (validationStatus !== 'VALID' && validationStatus !== 'VALIDATED') {
            logger.warn(
                { transactionId, valId, validationStatus },
                'SSLCommerz validation returned non-VALID status for digital product order'
            );
            if (validationStatus === 'FAILED' || validationStatus === 'CANCELLED') {
                return DigitalProductService.markOrderRejected(
                    transactionId,
                    `SSLCommerz validation: ${validationStatus}`
                );
            }
            return order;
        }

        if (
            String(validation.tran_id) !== String(order.transactionId) ||
            String(validation.currency ?? '').toUpperCase() !== String(order.currency).toUpperCase() ||
            Number(validation.amount) !== Number(order.amount)
        ) {
            logger.error(
                {
                    event: 'digital_product.payment_mismatch',
                    transactionId,
                    expected: { amount: order.amount, currency: order.currency },
                    received: {
                        tran_id: validation.tran_id,
                        amount: validation.amount,
                        currency: validation.currency,
                    },
                },
                'SSLCommerz validation data does not match digital product order'
            );
            return order;
        }

        const paidOrder = await DigitalProductOrderModel.findOneAndUpdate(
            { _id: order._id, status: { $ne: 'paid' } },
            {
                $set: {
                    status: 'paid',
                    valId,
                    gatewayResponse: {
                        ...(order.gatewayResponse ?? {}),
                        valId,
                        status: 'paid',
                        paidAt: new Date(),
                    },
                },
            },
            { new: true }
        );

        if (!paidOrder) {
            // Another finalizer won the race — return the current state.
            return DigitalProductOrderModel.findById(order._id);
        }

        await DigitalProductModel.findByIdAndUpdate(paidOrder.product, {
            $inc: { salesCount: 1 },
        });

        const product = await DigitalProductModel.findById(paidOrder.product).lean();
        if (product) {
            try {
                await sendDigitalProductPurchasedEmail({
                    email: paidOrder.customer.email,
                    name: paidOrder.customer.name,
                    productTitle: product.title,
                    orderNumber: paidOrder.orderNumber,
                    scriptDownloadUrl: `${config.SERVER_URL}/api/v1/digital-products/download/${paidOrder.downloadToken}/script`,
                    guideDownloadUrl: `${config.SERVER_URL}/api/v1/digital-products/download/${paidOrder.downloadToken}/guide`,
                });
            } catch (err) {
                logger.warn({ err }, 'Failed to send digital product purchase email');
            }
        }

        return paidOrder;
    }

    /** Conditionally move a pending order to rejected (never touches paid). */
    private static async markOrderRejected(transactionId: string, note: string) {
        const updated = await DigitalProductOrderModel.findOneAndUpdate(
            { transactionId, status: 'pending' },
            { $set: { status: 'rejected', adminNote: note } },
            { new: true }
        );
        return updated ?? DigitalProductOrderModel.findOne({ transactionId });
    }

    // --- Admin Orders Review ---

    /**
     * Export all orders matching the current filters as CSV — customer name,
     * email, phone (plus order/status context). No pagination so the admin gets
     * every matching row.
     */
    static async exportOrdersCsv(query: {
        status?: DigitalProductOrderStatus;
        paymentMethod?: string;
        search?: string;
    }): Promise<string> {
        const filter = buildOrdersFilter(query);

        const orders = await DigitalProductOrderModel.find(filter)
            .sort({ createdAt: -1 })
            .lean();

        const header = [
            'Order Number',
            'Customer Name',
            'Customer Email',
            'Customer Phone',
            'Country',
            'Product',
            'Payment Method',
            'Amount',
            'Currency',
            'Status',
            'Transaction ID',
            'Created At',
        ];

        const rows = orders.map((order) =>
            [
                order.orderNumber,
                order.customer?.name,
                order.customer?.email,
                order.customer?.phone,
                order.customer?.country,
                order.productSnapshot?.title,
                order.paymentMethod,
                order.amount,
                order.currency,
                order.status,
                order.transactionId,
                (order as { createdAt?: Date }).createdAt
                    ? new Date((order as { createdAt: Date }).createdAt).toISOString()
                    : '',
            ]
                .map(escapeCsvValue)
                .join(',')
        );

        // BOM prefix so Excel reads UTF-8 (Bangla names) correctly.
        return `\uFEFF${[header.map(escapeCsvValue).join(','), ...rows].join('\r\n')}\r\n`;
    }

    static async reviewOrderAdmin(
        orderId: string,
        status: 'paid' | 'rejected',
        adminNote?: string,
        adminUserId?: string
    ) {
        const order = await DigitalProductOrderModel.findById(orderId);
        if (!order) {
            throw new ApiError(StatusCodes.NOT_FOUND, 'Digital product order not found');
        }

        const wasAlreadyPaid = order.status === 'paid';
        order.status = status;
        if (adminNote) order.adminNote = adminNote;
        if (adminUserId) order.reviewedBy = new Types.ObjectId(adminUserId);
        order.reviewedAt = new Date();
        await order.save();

        if (status === 'paid' && !wasAlreadyPaid) {
            // Increment sales
            await DigitalProductModel.findByIdAndUpdate(order.product, {
                $inc: { salesCount: 1 },
            });

            // Trigger success email
            const product = await DigitalProductModel.findById(order.product).lean();
            if (product) {
                try {
                    await sendDigitalProductPurchasedEmail({
                        email: order.customer.email,
                        name: order.customer.name,
                        productTitle: product.title,
                        orderNumber: order.orderNumber,
                        scriptDownloadUrl: `${config.SERVER_URL}/api/v1/digital-products/download/${order.downloadToken}/script`,
                        guideDownloadUrl: `${config.SERVER_URL}/api/v1/digital-products/download/${order.downloadToken}/guide`,
                    });
                } catch (err) {
                    logger.warn({ err }, 'Failed to send order approval email');
                }
            }
        } else if (status === 'rejected') {
            const product = await DigitalProductModel.findById(order.product).lean();
            if (product) {
                try {
                    await sendDigitalProductRejectedEmail({
                        email: order.customer.email,
                        name: order.customer.name,
                        productTitle: product.title,
                        orderNumber: order.orderNumber,
                        reason: adminNote,
                    });
                } catch (err) {
                    logger.warn({ err }, 'Failed to send order rejection email');
                }
            }
        }

        return order;
    }

    static async listOrdersAdmin(query: {
        status?: DigitalProductOrderStatus;
        paymentMethod?: string;
        search?: string;
        page?: number;
        limit?: number;
    }) {
        const filter = buildOrdersFilter(query);

        const page = Math.max(1, Number(query.page) || 1);
        const limit = Math.max(1, Math.min(500, Number(query.limit) || 20));
        const skip = (page - 1) * limit;

        const [data, total] = await Promise.all([
            DigitalProductOrderModel.find(filter)
                .populate('product', 'title slug software thumbnail')
                .populate('reviewedBy', 'name email')
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(limit)
                .lean(),
            DigitalProductOrderModel.countDocuments(filter),
        ]);

        return {
            data,
            meta: {
                page,
                limit,
                total,
                totalPage: Math.ceil(total / limit),
            },
        };
    }

    static async getOrdersStatsAdmin() {
        const [totalRevenueBDTRes, totalRevenueINRRes, totalOrders, pendingManualOrders, paidOrders] =
            await Promise.all([
                DigitalProductOrderModel.aggregate([
                    { $match: { status: 'paid', currency: 'BDT' } },
                    { $group: { _id: null, total: { $sum: '$amount' } } },
                ]),
                DigitalProductOrderModel.aggregate([
                    { $match: { status: 'paid', currency: 'INR' } },
                    { $group: { _id: null, total: { $sum: '$amount' } } },
                ]),
                DigitalProductOrderModel.countDocuments(),
                DigitalProductOrderModel.countDocuments({ status: 'pending', paymentMethod: 'PhonePe_Manual' }),
                DigitalProductOrderModel.countDocuments({ status: 'paid' }),
            ]);

        return {
            totalRevenueBDT: totalRevenueBDTRes[0]?.total ?? 0,
            totalRevenueINR: totalRevenueINRRes[0]?.total ?? 0,
            totalOrders,
            pendingManualOrders,
            paidOrders,
        };
    }

    // --- Secure Downloads & Student Access ---

    static async verifyDownloadAccess(token: string, fileType: 'script' | 'guide') {
        const order = await DigitalProductOrderModel.findOne({ downloadToken: token });
        if (!order) {
            throw new ApiError(StatusCodes.NOT_FOUND, 'Invalid download link');
        }

        if (order.status !== 'paid') {
            throw new ApiError(StatusCodes.FORBIDDEN, 'Payment not confirmed yet. Access is locked.');
        }

        const product = await DigitalProductModel.findById(order.product).lean();
        if (!product) {
            throw new ApiError(StatusCodes.NOT_FOUND, 'Product file no longer exists');
        }

        // Increment download counter
        order.downloadCount += 1;
        await order.save();

        const file = fileType === 'script' ? product.scriptFile : product.guidePdf;
        if (!file?.url) {
            throw new ApiError(StatusCodes.NOT_FOUND, 'Product file is not available for download');
        }
        return {
            url: file.url,
            fileName: file.fileName || (fileType === 'script' ? 'script-file' : 'guide.pdf'),
            productTitle: product.title,
        };
    }

    static async getMyPurchasedProducts(userEmail: string, userId?: string) {
        const filter: FilterQuery<IDigitalProductOrder> = {
            $or: [{ 'customer.email': userEmail.toLowerCase() }],
        };
        if (userId) {
            filter.$or?.push({ user: new Types.ObjectId(userId) });
        }

        const orders = await DigitalProductOrderModel.find(filter)
            .populate('product')
            .sort({ createdAt: -1 })
            .lean();

        return orders.map((o) => {
            const prod = o.product as any;
            const isPaid = o.status === 'paid';
            return {
                orderNumber: o.orderNumber,
                transactionId: o.transactionId,
                paymentMethod: o.paymentMethod,
                status: o.status,
                adminNote: o.adminNote,
                createdAt: (o as any).createdAt,
                paidAt: o.reviewedAt || (o as any).updatedAt,
                amount: o.amount,
                currency: o.currency,
                product: prod
                    ? {
                          title: prod.title,
                          slug: prod.slug,
                          software: prod.software,
                          thumbnail: prod.thumbnail,
                          features: prod.features,
                          scriptFileName: prod.scriptFile?.fileName,
                          guideFileName: prod.guidePdf?.fileName,
                      }
                    : o.productSnapshot,
                downloadToken: o.downloadToken,
                scriptDownloadUrl: isPaid
                    ? `${config.SERVER_URL}/api/v1/digital-products/download/${o.downloadToken}/script`
                    : undefined,
                guideDownloadUrl: isPaid
                    ? `${config.SERVER_URL}/api/v1/digital-products/download/${o.downloadToken}/guide`
                    : undefined,
            };
        });
    }

    static async uploadAsset(file: Express.Multer.File) {
        if (!file || !file.buffer) {
            throw new ApiError(StatusCodes.BAD_REQUEST, 'No file buffer provided for upload');
        }

        if (!isCloudinaryConfigured) {
            throw new ApiError(
                StatusCodes.INTERNAL_SERVER_ERROR,
                'Cloudinary storage is not configured on the server. Please check Cloudinary credentials.'
            );
        }

        const ext = path.extname(file.originalname).toLowerCase();
        const isImage = file.mimetype?.startsWith('image/') || ['.jpg', '.jpeg', '.png', '.webp', '.svg'].includes(ext);

        const formatFileSize = (bytes: number): string => {
            if (!bytes || bytes <= 0) return '0 B';
            const k = 1024;
            const sizes = ['B', 'KB', 'MB', 'GB'];
            const i = Math.floor(Math.log(bytes) / Math.log(k));
            return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
        };

        const uploadBufferToCloudinary = (options: Record<string, unknown>): Promise<any> =>
            new Promise<any>((resolve, reject) => {
                const timeout = setTimeout(() => {
                    reject(new ApiError(StatusCodes.REQUEST_TIMEOUT, 'Cloudinary upload timeout - please try again'));
                }, 60000);

                const uploadStream = cloudinary.uploader.upload_stream(options, (error, result) => {
                    clearTimeout(timeout);
                    if (error) {
                        logger.error(error, 'Cloudinary digital asset upload error');
                        reject(
                            new ApiError(
                                StatusCodes.INTERNAL_SERVER_ERROR,
                                `Upload to Cloudinary failed: ${error.message || 'Unknown error'}`
                            )
                        );
                    } else {
                        resolve(result);
                    }
                });

                uploadStream.on('error', (err) => {
                    clearTimeout(timeout);
                    logger.error(err, 'Cloudinary upload stream error');
                    reject(new ApiError(StatusCodes.INTERNAL_SERVER_ERROR, 'Cloudinary upload stream failed'));
                });

                uploadStream.end(file.buffer);
            });

        let uploadOptions: Record<string, unknown>;
        if (isImage) {
            uploadOptions = {
                folder: 'misun-academy/digital-products/thumbnails',
                resource_type: 'image',
                allowed_formats: ['jpg', 'jpeg', 'png', 'webp', 'svg'],
            };
        } else {
            // raw file (.jsx, .js, .pdf, .zip, etc.)
            const sanitizedBase = path.parse(file.originalname).name.replace(/[^a-zA-Z0-9_-]/g, '_');
            const safePublicId = `${sanitizedBase}-${Date.now()}${ext}`;
            uploadOptions = {
                folder: 'misun-academy/digital-products/files',
                resource_type: 'raw',
                type: 'upload',          // explicitly public — prevents 'authenticated' default
                access_mode: 'public',   // ensure public access
                public_id: safePublicId,
            };
        }

        const result = await uploadBufferToCloudinary(uploadOptions);

        return {
            url: result.secure_url,
            publicId: result.public_id,
            fileName: file.originalname,
            fileSize: formatFileSize(file.size),
            fileSizeBytes: file.size,
            format: result.format || ext.replace('.', ''),
            resourceType: result.resource_type || (isImage ? 'image' : 'raw'),
        };
    }

    static getCallbackKey(transactionId: string): string {
        return getCallbackKey(transactionId);
    }
}
