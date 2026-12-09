import { describe, it, expect } from '@jest/globals';
import { createQuizSchema, updateQuizSchema } from '../../validations/quiz.validation.js';

const payload = '<img src=x onerror="alert(document.cookie)">Read carefully<script>alert(1)</script>';

describe('quiz description/instructions are stored as plain text', () => {
    it('strips HTML from description and instructions on create', () => {
        const parsed = createQuizSchema.parse({
            body: { title: 'Quiz', description: payload, instructions: payload },
        });
        expect(parsed.body.description).toBe('Read carefully');
        expect(parsed.body.instructions).toBe('Read carefully');
    });

    it('strips HTML on update and keeps normal text (incl. Bangla) intact', () => {
        const parsed = updateQuizSchema.parse({ body: { description: 'সব প্রশ্নের উত্তর দিন <b>now</b>' } });
        expect(parsed.body.description).toBe('সব প্রশ্নের উত্তর দিন now');
    });

    it('rejects oversize descriptions', () => {
        expect(() => createQuizSchema.parse({ body: { title: 'Q', description: 'a'.repeat(2001) } })).toThrow();
    });
});
