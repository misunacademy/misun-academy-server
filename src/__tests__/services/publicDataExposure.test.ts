/**
 * Regression tests for public endpoints that must not leak paid content or
 * accept raw regex input (audit findings N5 and N7).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import { connectTestDB, disconnectTestDB, clearTestDB } from '../helpers/db.js';
import { BootcampCatalogService } from '../../modules/Bootcamp/bootcampCatalog.service.js';
import { BootcampCatalogModel } from '../../modules/Bootcamp/bootcampCatalog.model.js';
import { BootcampStatus } from '../../modules/Bootcamp/bootcampCatalog.interface.js';
import { DigitalProductService } from '../../modules/DigitalProduct/digitalProduct.service.js';
import { DigitalProductModel } from '../../modules/DigitalProduct/digitalProduct.model.js';
import { escapeRegExp, toSearchPattern } from '../../utils/escapeRegExp.js';

beforeAll(async () => {
    await connectTestDB();
});

afterAll(async () => {
    await disconnectTestDB();
});

beforeEach(async () => {
    await clearTestDB();
});

describe('GET /bootcamp/current (public)', () => {
    it('never returns paid recording videos or internal fields', async () => {
        await BootcampCatalogModel.create({
            title: 'Live Bootcamp',
            season: 'S1',
            slug: `live-${Date.now()}`,
            status: BootcampStatus.Live,
            startDate: new Date(),
            certificateNote: 'internal',
            videos: [{ title: 'Day 1', videoSource: 'youtube', videoId: 'SECRETVIDEO' }],
        });

        const current: any = await BootcampCatalogService.getCurrentBootcamp();
        expect(current).toBeTruthy();
        expect(current.title).toBe('Live Bootcamp');
        expect(current.videos).toBeUndefined();
        expect(current.certificateNote).toBeUndefined();
        expect(JSON.stringify(current)).not.toContain('SECRETVIDEO');
    });
});

describe('search input is never used as a raw regex', () => {
    it('escapes regex metacharacters and ignores non-string input', () => {
        expect(toSearchPattern('(a+)+$')).toBe(escapeRegExp('(a+)+$'));
        expect(toSearchPattern(['a', 'b'])).toBe('');
        expect(toSearchPattern('   ')).toBe('');
        expect(toSearchPattern('x'.repeat(500)).length).toBe(100);
    });

    it('treats a catastrophic-backtracking pattern as plain text in the public product search', async () => {
        await DigitalProductModel.create({
            title: 'Photoshop Action Pack',
            slug: `ps-pack-${Date.now()}`,
            software: 'photoshop',
            priceBDT: 100,
            priceINR: 100,
            status: 'published',
            isPublished: true,
        });

        const evil = `${'a'.repeat(30)}(a+)+$`;
        const started = Date.now();
        const result: any = await DigitalProductService.getPublishedProducts({ search: evil });
        expect(Date.now() - started).toBeLessThan(2000);
        const items = result?.data ?? result?.products ?? result;
        expect(Array.isArray(items) ? items.length : 0).toBe(0);

        // As a raw regex '.*' would match every product; escaped it matches none.
        const wildcard: any = await DigitalProductService.getPublishedProducts({ search: '.*' });
        const wildcardItems = wildcard?.data ?? wildcard?.products ?? wildcard;
        expect(Array.isArray(wildcardItems) ? wildcardItems.length : -1).toBe(0);

        const hit: any = await DigitalProductService.getPublishedProducts({ search: 'Action Pack' });
        const hitItems = hit?.data ?? hit?.products ?? hit;
        expect(Array.isArray(hitItems) ? hitItems.length : 0).toBe(1);
    });
});
