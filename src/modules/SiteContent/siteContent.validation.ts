import { z } from 'zod';
import { CMS_ICON_NAMES, SITE_CONTENT_KEYS, SITE_CONTENT_SECTIONS, SOCIAL_PLATFORMS, type SiteContentKey } from './siteContent.constants.js';

// Everything here is rendered on the public home page, so lengths are capped
// and links are restricted to site paths or https (no javascript:/data: URLs).
const text = (max: number) => z.string().trim().min(1, 'Required').max(max);
const optionalText = (max: number) => z.string().trim().max(max);
const icon = z.enum(CMS_ICON_NAMES);

const href = z
    .string()
    .trim()
    .max(300)
    .refine((v) => /^\/(?!\/)[^\s]*$/.test(v) || /^https:\/\/[^\s]+$/i.test(v), {
        message: 'Use a site path like /course-details or an https:// link',
    });

const imageUrl = z
    .string()
    .trim()
    .max(2048)
    .refine((v) => v === '' || /^https:\/\/[^\s]+$/i.test(v), { message: 'Image URL must start with https://' });

export const heroSchema = z.object({
    badges: z.array(z.object({ label: text(40) })).length(3),
    showAiBadge: z.boolean(),
    titleMain: text(80),
    titleHighlight: optionalText(80),
    subtitleBefore: optionalText(80),
    subtitleHighlight: optionalText(40),
    subtitleAfter: optionalText(80),
    description: text(600),
    highlights: z.array(z.object({ title: text(40), subtitle: text(40) })).length(3),
    ctaLabel: text(40),
    ctaHref: href,
    imageUrl,
    imageAlt: text(120),
});

export const courseStatsSchema = z
    .array(
        z.object({
            icon,
            value: z.number().int().min(0).max(1_000_000),
            suffix: optionalText(4),
            label: text(40),
        })
    )
    .min(1)
    .max(6);

export const featureCardsSchema = z
    .array(z.object({ icon, title: text(60), description: text(240) }))
    .min(1)
    .max(6);

export const whyUsSchema = z.object({
    features: z
        .array(z.object({ icon, title: text(80), description: text(400), highlight: text(30) }))
        .min(1)
        .max(16),
    stats: z
        .array(z.object({ icon, value: text(12), label: text(40) }))
        .min(1)
        .max(4),
});

const httpsUrl = z
    .string()
    .trim()
    .max(2048)
    .refine((v) => /^https:\/\/[^\s]+$/i.test(v), { message: 'Must be an https:// link' });

const phone = z.string().trim().min(5).max(20).regex(/^\+?[0-9 ()-]+$/, 'Digits, spaces, + ( ) - only');

// ── Home headings ──
const heading = z.object({
    eyebrow: optionalText(40),
    title: text(80),
    titleHighlight: optionalText(40),
    titleAfter: optionalText(60),
    intro: optionalText(500),
});
export const headingsSchema = z.object({
    whyThisCourse: heading,
    skills: heading,
    whyUs: heading.extend({ ctaTitle: text(80), ctaText: text(400) }),
});

// ── Site info ──
export const contactSchema = z.object({
    address: text(200),
    phone,
    email: z.string().trim().email().max(120),
    website: text(80),
    tradeLicense: optionalText(40),
    tradeLicenseAuthority: optionalText(80),
});
export const socialSchema = z
    .array(z.object({ platform: z.enum(SOCIAL_PLATFORMS), url: httpsUrl, label: text(80) }))
    .max(8);
export const paymentSchema = z.object({
    bkashNumber: phone,
    nagadNumber: phone,
    phonePeNumber: phone,
    phonePeRecipient: text(80),
    phonePeQrUrl: imageUrl,
});

// ── FAQs ──
export const faqListSchema = z
    .array(z.object({ question: text(200), answer: text(1200) }))
    .min(1)
    .max(30);

// ── Legal documents (structured: no raw HTML is ever stored or rendered) ──
const legalBlock = z.discriminatedUnion('type', [
    z.object({ type: z.literal('paragraph'), text: text(2000) }),
    z.object({ type: z.literal('subheading'), text: text(150) }),
    z.object({ type: z.literal('bullets'), items: z.array(text(500)).min(1).max(30) }),
    z.object({
        type: z.literal('numbered'),
        items: z.array(z.object({ title: text(200), body: text(1200) })).min(1).max(30),
    }),
]);
export const legalDocSchema = z.object({
    title: text(60),
    titleHighlight: optionalText(40),
    lastUpdated: text(60),
    intro: z.array(text(2000)).max(5),
    sections: z
        .array(z.object({ heading: text(150), blocks: z.array(legalBlock).min(1).max(20) }))
        .min(1)
        .max(20),
    closing: optionalText(600),
    signature: optionalText(80),
});

// ── SEO ──
export const seoPageSchema = z.object({
    title: text(70),
    description: text(300),
    image: imageUrl,
});

const seoPages = Object.fromEntries(SITE_CONTENT_SECTIONS.seo.map((p) => [p, seoPageSchema])) as Record<
    (typeof SITE_CONTENT_SECTIONS.seo)[number],
    typeof seoPageSchema
>;

export const SECTION_SCHEMAS = {
    home: {
        hero: heroSchema,
        courseStats: courseStatsSchema,
        featureCards: featureCardsSchema,
        whyUs: whyUsSchema,
        headings: headingsSchema,
    },
    site: { contact: contactSchema, social: socialSchema, payment: paymentSchema },
    faq: { course: faqListSchema, bootcamp: faqListSchema },
    legal: { refund: legalDocSchema, terms: legalDocSchema, privacy: legalDocSchema },
    seo: seoPages,
} satisfies { [K in SiteContentKey]: Record<(typeof SITE_CONTENT_SECTIONS)[K][number], z.ZodTypeAny> };

/** Phase-1 name, still used by tests. */
export const HOME_SECTION_SCHEMAS = SECTION_SCHEMAS.home;

export function getSectionSchema(key: SiteContentKey, section: string): z.ZodTypeAny | undefined {
    return (SECTION_SCHEMAS[key] as Record<string, z.ZodTypeAny>)[section];
}

const keyParam = z.object({ key: z.enum(SITE_CONTENT_KEYS) });

/**
 * Save or reset one section. `data: null` removes the override so the site
 * falls back to its built-in default. The allowed sections depend on the key.
 */
const updateSection = z
    .object({
        params: keyParam,
        body: z.object({ section: z.string().max(40), data: z.unknown() }).strict(),
    })
    .passthrough()
    .superRefine((req, ctx) => {
        const schema = getSectionSchema(req.params.key, req.body.section);
        if (!schema) {
            ctx.addIssue({ code: 'custom', message: `Unknown section for ${req.params.key}`, path: ['body', 'section'] });
            return;
        }
        if (req.body.data === null) return;
        const result = schema.safeParse(req.body.data);
        if (!result.success) {
            for (const issue of result.error.issues) {
                ctx.addIssue({ code: 'custom', message: issue.message, path: ['body', 'data', ...issue.path] });
            }
        }
    })
    .transform((req) => ({
        ...req,
        body: {
            section: req.body.section,
            data: req.body.data === null ? null : getSectionSchema(req.params.key, req.body.section)!.parse(req.body.data),
        },
    }));

const getContent = z.object({ params: keyParam }).passthrough();

export const SiteContentValidation = { updateSection, getContent };
