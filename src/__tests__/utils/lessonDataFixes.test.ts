import { describe, it, expect } from '@jest/globals';
import {
    fixOrdinals,
    normalizeDescription,
    normalizeResourceUrl,
    normalizeTitle,
    planLessonFix,
} from '../../scripts/lessonDataFixes.js';

const cleanLesson = {
    _id: 'abc',
    title: '5th class',
    description: '5th class',
    videoUrl: '',
    videoDuration: 3000,
    isPublished: true,
    videoDrmProtected: false,
    videoWatermarked: false,
    resources: [{ title: 'sheet', type: 'link', url: 'https://drive.google.com/drive/folders/x' }],
};

describe('lesson data fixes', () => {
    it('fixes wrong ordinals and leaves correct ones alone', () => {
        expect(fixOrdinals('21th 22th 23th 31th 32th')).toBe('21st 22nd 23rd 31st 32nd');
        expect(fixOrdinals('11th 12th 13th 1st 2nd 3rd 111th')).toBe('11th 12th 13th 1st 2nd 3rd 111th');
        expect(fixOrdinals('11st')).toBe('11th');
    });

    it('normalizes whitespace in titles and descriptions', () => {
        expect(normalizeTitle('  6th class  MISUN Academy ')).toBe('6th class MISUN Academy');
        expect(normalizeDescription(' Lecture 10 : Email\n')).toBe('Lecture 10 : Email');
        expect(normalizeDescription('line  one\n\n\n\nline two')).toBe('line one\n\nline two');
    });

    it('strips account segment from Drive URLs only', () => {
        expect(normalizeResourceUrl('https://drive.google.com/drive/u/3/folders/abc'))
            .toBe('https://drive.google.com/drive/folders/abc');
        expect(normalizeResourceUrl('https://drive.google.com/file/d/abc/view')).toBe('https://drive.google.com/file/d/abc/view');
        expect(normalizeResourceUrl('https://miro.com/app/u/3/x')).toBe('https://miro.com/app/u/3/x');
    });

    it('produces no changes for a clean lesson', () => {
        const plan = planLessonFix(cleanLesson);
        expect(plan.set).toEqual({});
        expect(plan.warnings).toEqual([]);
    });

    it('backfills missing fields with schema defaults', () => {
        const { isPublished, videoDrmProtected, videoWatermarked, videoUrl, ...legacy } = cleanLesson;
        void isPublished; void videoDrmProtected; void videoWatermarked; void videoUrl;
        expect(planLessonFix(legacy).set).toEqual({
            isPublished: true,
            videoDrmProtected: false,
            videoWatermarked: false,
            videoUrl: '',
        });
    });

    it('never overwrites an existing isPublished=false', () => {
        expect(planLessonFix({ ...cleanLesson, isPublished: false }).set).toEqual({});
    });

    it('coerces null duration and flags implausible ones without changing them', () => {
        expect(planLessonFix({ ...cleanLesson, videoDuration: null }).set).toEqual({ videoDuration: 0 });
        const typo = planLessonFix({ ...cleanLesson, videoDuration: 30000 });
        expect(typo.set).toEqual({});
        expect(typo.warnings[0]).toMatch(/typo/);
    });

    it('applies duration overrides and rejects invalid ones', () => {
        expect(planLessonFix({ ...cleanLesson, videoDuration: 30000 }, { abc: 5400 }).set).toEqual({ videoDuration: 5400 });
        expect(() => planLessonFix(cleanLesson, { abc: 0 })).toThrow(/Invalid duration/);
    });

    it('sets only the changed resource URL and flags duplicate URLs', () => {
        const plan = planLessonFix({
            ...cleanLesson,
            resources: [
                { title: 'image', type: 'link', url: 'https://drive.google.com/drive/folders/same' },
                { title: 'font', type: 'link', url: 'https://drive.google.com/drive/u/1/folders/same' },
            ],
        });
        expect(plan.set).toEqual({ 'resources.1.url': 'https://drive.google.com/drive/folders/same' });
        expect(plan.warnings).toEqual(['resources "image" and "font" share the same URL']);
    });
});
