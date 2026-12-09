import { Schema, model, Types } from 'mongoose';
import { SITE_CONTENT_KEYS, type SiteContentKey } from './siteContent.constants.js';

export interface ISiteContent {
    key: SiteContentKey;
    /** Only sections an editor has changed; missing sections use site defaults. */
    sections: Record<string, unknown>;
    updatedBy?: Types.ObjectId;
    createdAt: Date;
    updatedAt: Date;
}

const siteContentSchema = new Schema<ISiteContent>(
    {
        key: { type: String, enum: SITE_CONTENT_KEYS, required: true, unique: true },
        sections: { type: Schema.Types.Mixed, default: {} },
        updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    },
    { timestamps: true, minimize: false }
);

export const SiteContentModel = model<ISiteContent>('SiteContent', siteContentSchema);
