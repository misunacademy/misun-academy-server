import mongoose from 'mongoose';
import { MemoryStore, type IncrementResponse, type Options, type Store } from 'express-rate-limit';
import { logger } from '../config/logger.js';

const COLLECTION = 'rate_limits';

type RateLimitDoc = { _id: string; hits: number; resetAt: Date };

let ttlIndexEnsured = false;

/**
 * express-rate-limit store backed by MongoDB, so limits hold across every
 * instance (Vercel functions, multiple containers). The default MemoryStore
 * counts per process, which turns "20 login attempts / 15 min" into
 * "20 × number of instances".
 *
 * - Increment is a single atomic upsert (pipeline update), so concurrent
 *   requests can't both read a stale count.
 * - Expired windows are reset in the same update; a TTL index deletes old docs.
 * - If MongoDB isn't connected yet (boot) or a call fails, it falls back to a
 *   per-process MemoryStore instead of failing open or blocking everyone.
 */
export class MongoRateLimitStore implements Store {
    prefix: string;
    localKeys = false;
    private windowMs = 60_000;
    private readonly fallback = new MemoryStore();

    constructor(prefix: string) {
        this.prefix = prefix;
    }

    init(options: Options): void {
        this.windowMs = options.windowMs;
        this.fallback.init(options);
    }

    private key(key: string) {
        return `${this.prefix}:${key}`;
    }

    private collection() {
        if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) return null;
        const coll = mongoose.connection.db.collection<RateLimitDoc>(COLLECTION);
        if (!ttlIndexEnsured) {
            ttlIndexEnsured = true;
            coll.createIndex({ resetAt: 1 }, { expireAfterSeconds: 0 }).catch((err) => {
                ttlIndexEnsured = false;
                logger.warn({ err }, 'Failed to ensure rate limit TTL index');
            });
        }
        return coll;
    }

    async increment(key: string): Promise<IncrementResponse> {
        const coll = this.collection();
        if (!coll) return this.fallback.increment(key);

        const now = new Date();
        const nextReset = new Date(now.getTime() + this.windowMs);
        const expired = {
            $or: [{ $eq: [{ $type: '$resetAt' }, 'missing'] }, { $lte: ['$resetAt', now] }],
        };

        try {
            const doc = await coll.findOneAndUpdate(
                { _id: this.key(key) },
                [
                    {
                        $set: {
                            hits: { $cond: [expired, 1, { $add: ['$hits', 1] }] },
                            resetAt: { $cond: [expired, nextReset, '$resetAt'] },
                        },
                    },
                ],
                { upsert: true, returnDocument: 'after' }
            );
            if (!doc) return this.fallback.increment(key);
            return { totalHits: doc.hits, resetTime: doc.resetAt };
        } catch (err) {
            logger.warn({ err, prefix: this.prefix }, 'Rate limit store unavailable; using in-memory fallback');
            return this.fallback.increment(key);
        }
    }

    async decrement(key: string): Promise<void> {
        const coll = this.collection();
        if (!coll) return this.fallback.decrement(key);
        try {
            await coll.updateOne({ _id: this.key(key), hits: { $gt: 0 } }, { $inc: { hits: -1 } });
        } catch {
            await this.fallback.decrement(key);
        }
    }

    async resetKey(key: string): Promise<void> {
        await this.fallback.resetKey(key);
        const coll = this.collection();
        if (!coll) return;
        try {
            await coll.deleteOne({ _id: this.key(key) });
        } catch {
            // best effort
        }
    }
}
