import { Types } from 'mongoose';
import { SiteContentModel } from './siteContent.model.js';
import type { SiteContentKey } from './siteContent.constants.js';

const toResponse = (doc: { key: string; sections?: Record<string, unknown>; updatedAt?: Date } | null, key: SiteContentKey) => ({
    key,
    sections: doc?.sections ?? {},
    updatedAt: doc?.updatedAt ? new Date(doc.updatedAt).toISOString() : null,
});

const getContent = async (key: SiteContentKey) => {
    const doc = await SiteContentModel.findOne({ key }).lean();
    return toResponse(doc, key);
};

/** Save one section's override, or remove it (`data === null`) to restore the default. */
const updateSection = async (key: SiteContentKey, section: string, data: unknown, actorId?: string) => {
    const update: Record<string, unknown> =
        data === null
            ? { $unset: { [`sections.${section}`]: '' } }
            : { $set: { [`sections.${section}`]: data } };
    if (actorId && Types.ObjectId.isValid(actorId)) {
        update.$set = { ...((update.$set as object) ?? {}), updatedBy: new Types.ObjectId(actorId) };
    }
    const doc = await SiteContentModel.findOneAndUpdate({ key }, update, {
        upsert: true,
        new: true,
        setDefaultsOnInsert: true,
    }).lean();
    return toResponse(doc, key);
};

export const SiteContentService = { getContent, updateSection };
