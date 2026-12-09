import { describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import { connectTestDB, disconnectTestDB, clearTestDB } from '../helpers/db.js';
import { SiteContentService } from '../../modules/SiteContent/siteContent.service.js';
import { HOME_SECTION_SCHEMAS } from '../../modules/SiteContent/siteContent.validation.js';

beforeAll(async () => {
    await connectTestDB();
});
afterAll(async () => {
    await disconnectTestDB();
});
beforeEach(async () => {
    await clearTestDB();
});

const featureCards = [{ icon: 'Wrench', title: 'Tools', description: 'Learn the tools pros use.' }];

describe('SiteContentService', () => {
    it('returns empty sections before anything is saved', async () => {
        const r = await SiteContentService.getContent('home');
        expect(r).toEqual({ key: 'home', sections: {}, updatedAt: null });
    });

    it('saves one section without touching the others, and resets it', async () => {
        await SiteContentService.updateSection('home', 'featureCards', featureCards);
        await SiteContentService.updateSection('home', 'courseStats', [{ icon: 'Projector', value: 60, suffix: '+', label: 'Classes' }]);
        let r = await SiteContentService.getContent('home');
        expect(Object.keys(r.sections).sort()).toEqual(['courseStats', 'featureCards']);
        expect(r.updatedAt).not.toBeNull();

        await SiteContentService.updateSection('home', 'featureCards', null);
        r = await SiteContentService.getContent('home');
        expect(Object.keys(r.sections)).toEqual(['courseStats']);
    });
});

describe('home section validation', () => {
    const hero = {
        badges: [{ label: 'A' }, { label: 'B' }, { label: 'C' }],
        showAiBadge: true,
        titleMain: 'Title',
        titleHighlight: '',
        subtitleBefore: '',
        subtitleHighlight: '',
        subtitleAfter: '',
        description: 'Desc',
        highlights: [
            { title: 'a', subtitle: 'b' },
            { title: 'c', subtitle: 'd' },
            { title: 'e', subtitle: 'f' },
        ],
        ctaLabel: 'Go',
        ctaHref: '/course-details',
        imageUrl: '',
        imageAlt: 'Hero',
    };

    it('accepts a valid hero', () => {
        expect(HOME_SECTION_SCHEMAS.hero.safeParse(hero).success).toBe(true);
    });

    it.each([
        ['javascript link', { ctaHref: 'javascript:alert(1)' }],
        ['protocol-relative link', { ctaHref: '//evil.example' }],
        ['http image', { imageUrl: 'http://img.example/a.png' }],
        ['two badges', { badges: [{ label: 'A' }, { label: 'B' }] }],
        ['empty title', { titleMain: '   ' }],
        ['overlong description', { description: 'x'.repeat(601) }],
    ])('rejects a %s', (_name, patch) => {
        expect(HOME_SECTION_SCHEMAS.hero.safeParse({ ...hero, ...patch }).success).toBe(false);
    });

    it('rejects unknown icons', () => {
        expect(HOME_SECTION_SCHEMAS.featureCards.safeParse([{ ...featureCards[0], icon: 'Skull' }]).success).toBe(false);
    });
});

describe('phase 2 section validation', () => {
    it('validates site contact and payment info', async () => {
        const { SECTION_SCHEMAS } = await import('../../modules/SiteContent/siteContent.validation.js');
        const contact = {
            address: '85 Sultan Ahmed Road, Khulna',
            phone: '+88 01778371211',
            email: 'hello@example.com',
            website: 'www.misun-academy.com',
            tradeLicense: '27/536',
            tradeLicenseAuthority: 'Khulna City Corporation',
        };
        expect(SECTION_SCHEMAS.site.contact.safeParse(contact).success).toBe(true);
        expect(SECTION_SCHEMAS.site.contact.safeParse({ ...contact, email: 'not-an-email' }).success).toBe(false);
        expect(SECTION_SCHEMAS.site.contact.safeParse({ ...contact, phone: 'call me' }).success).toBe(false);

        const payment = {
            bkashNumber: '01402409710',
            nagadNumber: '01758689064',
            phonePeNumber: '+91 9123944746',
            phonePeRecipient: 'Khokon Sarkar',
            phonePeQrUrl: '',
        };
        expect(SECTION_SCHEMAS.site.payment.safeParse(payment).success).toBe(true);
        expect(SECTION_SCHEMAS.site.payment.safeParse({ ...payment, phonePeQrUrl: 'http://x/y.png' }).success).toBe(false);

        expect(SECTION_SCHEMAS.site.social.safeParse([{ platform: 'facebook', url: 'https://facebook.com/x', label: 'FB' }]).success).toBe(true);
        expect(SECTION_SCHEMAS.site.social.safeParse([{ platform: 'facebook', url: 'javascript:alert(1)', label: 'FB' }]).success).toBe(false);
        expect(SECTION_SCHEMAS.site.social.safeParse([{ platform: 'myspace', url: 'https://x.y', label: 'X' }]).success).toBe(false);
    });

    it('validates legal documents as structured blocks only', async () => {
        const { SECTION_SCHEMAS } = await import('../../modules/SiteContent/siteContent.validation.js');
        const doc = {
            title: 'রিফান্ড',
            titleHighlight: 'নীতি',
            lastUpdated: '১৯ জুলাই, ২০২৫',
            intro: ['Intro'],
            sections: [
                {
                    heading: 'Window',
                    blocks: [
                        { type: 'paragraph', text: 'Until the course **starts**.' },
                        { type: 'subheading', text: 'Details' },
                        { type: 'bullets', items: ['a', 'b'] },
                        { type: 'numbered', items: [{ title: 'Rule', body: 'Body' }] },
                    ],
                },
            ],
            closing: '',
            signature: '— Team',
        };
        expect(SECTION_SCHEMAS.legal.refund.safeParse(doc).success).toBe(true);
        const html = { ...doc, sections: [{ heading: 'x', blocks: [{ type: 'html', text: '<script>' }] }] };
        expect(SECTION_SCHEMAS.legal.refund.safeParse(html).success).toBe(false);
        expect(SECTION_SCHEMAS.legal.terms.safeParse({ ...doc, sections: [] }).success).toBe(false);
    });

    it('validates FAQs, headings and SEO', async () => {
        const { SECTION_SCHEMAS } = await import('../../modules/SiteContent/siteContent.validation.js');
        expect(SECTION_SCHEMAS.faq.course.safeParse([{ question: 'Q?', answer: 'A.' }]).success).toBe(true);
        expect(SECTION_SCHEMAS.faq.course.safeParse([]).success).toBe(false);
        expect(SECTION_SCHEMAS.seo.home.safeParse({ title: 'Home', description: 'Desc', image: '' }).success).toBe(true);
        expect(SECTION_SCHEMAS.seo.home.safeParse({ title: 'x'.repeat(71), description: 'Desc', image: '' }).success).toBe(false);
        const h = { eyebrow: '', title: 'T', titleHighlight: '', titleAfter: '', intro: '' };
        expect(
            SECTION_SCHEMAS.home.headings.safeParse({ whyThisCourse: h, skills: h, whyUs: { ...h, ctaTitle: 'C', ctaText: 'Go' } }).success
        ).toBe(true);
    });

    it('stores sections per content group independently', async () => {
        await SiteContentService.updateSection('faq', 'course', [{ question: 'Q?', answer: 'A.' }]);
        await SiteContentService.updateSection('home', 'featureCards', featureCards);
        expect(Object.keys((await SiteContentService.getContent('faq')).sections)).toEqual(['course']);
        expect(Object.keys((await SiteContentService.getContent('home')).sections)).toEqual(['featureCards']);
    });
});
