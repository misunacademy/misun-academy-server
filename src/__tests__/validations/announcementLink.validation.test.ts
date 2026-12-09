import { describe, it, expect } from '@jest/globals';
import { createAnnouncementSchema } from '../../modules/Announcement/announcement.validation.js';

const parseLink = (link: string) =>
    createAnnouncementSchema.safeParse({
        body: { title: 'Notice', message: 'Something important happened', link },
    }).success;

describe('announcement link validation', () => {
    it.each(['', 'https://misun-academy.com/bootcamp', 'http://example.com', '/checkout?course=x'])(
        'accepts %j',
        (link) => {
            expect(parseLink(link)).toBe(true);
        }
    );

    it.each(['javascript:alert(1)', 'data:text/html,hi', '//evil.com', '/\\evil.com', 'evil.com', 'JaVaScRiPt:alert(1)'])(
        'rejects %j',
        (link) => {
            expect(parseLink(link)).toBe(false);
        }
    );
});
