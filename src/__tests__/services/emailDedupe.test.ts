import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, jest } from '@jest/globals';
import nodemailer from 'nodemailer';
import { connectTestDB, disconnectTestDB, clearTestDB } from '../helpers/db.js';
import { EmailLogModel } from '../../models/email.model.js';
import { queueEmail } from '../../services/emailService.js';

// Never talk to a real SMTP server from tests.
const sendMail = jest.fn(async () => ({ messageId: 'test' }));
const createTransportSpy = jest
    .spyOn(nodemailer, 'createTransport')
    .mockImplementation(() => ({ sendMail }) as any);

beforeAll(async () => {
    await connectTestDB();
    await EmailLogModel.syncIndexes();
});

afterAll(async () => {
    createTransportSpy.mockRestore();
    await disconnectTestDB();
});

beforeEach(async () => {
    await clearTestDB();
    await EmailLogModel.syncIndexes();
    sendMail.mockClear();
});

afterEach(() => {
    sendMail.mockClear();
});

describe('queueEmail idempotency under concurrency', () => {
    it('queues one email and sends nothing directly when the same event is queued concurrently', async () => {
        await Promise.all(
            Array.from({ length: 6 }, () =>
                queueEmail('learner@example.com', 'Batch starts tomorrow', '<p>hi</p>', {
                    eventType: 'batch-start-reminder',
                    eventId: 'batch-start:abc:2026-12-03',
                })
            )
        );

        expect(await EmailLogModel.countDocuments({ eventId: 'batch-start:abc:2026-12-03' })).toBe(1);
        // The duplicate-key path must not fall back to an immediate send.
        expect(sendMail).not.toHaveBeenCalled();
    });
});
