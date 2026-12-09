import { z } from 'zod';

// Announcement links render as <a href> on every page and go out in
// notification emails. Allow only http(s) URLs or same-site paths — never
// javascript:/data: URLs or protocol-relative "//evil.com" / "/\\evil.com".
const isSafeLink = (value: string): boolean => {
  // eslint-disable-next-line no-control-regex -- rejecting control chars is the point
  if (/[\\\u0000-\u001f\u007f]/.test(value)) return false;
  if (value.startsWith('/')) return !value.startsWith('//');
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
};

const announcementLink = z
  .string()
  .trim()
  .max(2048)
  .refine(isSafeLink, { message: 'Link must be an http(s) URL or a path starting with /' })
  .optional()
  .or(z.literal(''));

const withSaneWindow = <T extends z.ZodRawShape>(shape: T) =>
  z.object(shape).refine(
    (b: any) => {
      if (!b.publishAt || !b.expireAt) return true;
      return new Date(b.expireAt).getTime() > new Date(b.publishAt).getTime();
    },
    { message: 'expireAt must be after publishAt', path: ['expireAt'] }
  );

export { isSafeLink };

export const createAnnouncementSchema = z.object({
  body: withSaneWindow({
    title: z.string().trim().min(3).max(150),
    message: z.string().trim().min(10).max(2000),
    type: z.enum(['info', 'success', 'warning', 'critical']).optional(),
    audience: z.enum(['all', 'learner', 'instructor', 'employee', 'admin']).optional(),
    status: z.enum(['draft', 'published', 'scheduled', 'unpublished']).optional(),
    link: announcementLink,
    isDismissible: z.boolean().optional(),
    notifyByEmail: z.boolean().optional(),
    publishAt: z.string().datetime({ offset: true }).optional().or(z.literal('')),
    expireAt: z.string().datetime({ offset: true }).optional().or(z.literal('')),
  }),
});

export const updateAnnouncementSchema = z.object({
  params: z.object({ id: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id') }),
  body: withSaneWindow({
    title: z.string().trim().min(3).max(150).optional(),
    message: z.string().trim().min(10).max(2000).optional(),
    type: z.enum(['info', 'success', 'warning', 'critical']).optional(),
    audience: z.enum(['all', 'learner', 'instructor', 'employee', 'admin']).optional(),
    status: z.enum(['draft', 'published', 'scheduled', 'expired', 'unpublished']).optional(),
    link: announcementLink,
    isDismissible: z.boolean().optional(),
    notifyByEmail: z.boolean().optional(),
    publishAt: z.string().datetime({ offset: true }).optional().or(z.literal('')),
    expireAt: z.string().datetime({ offset: true }).optional().or(z.literal('')),
  }),
});

export const announcementIdParamSchema = z.object({
  params: z.object({ id: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id') }),
});

export const announcementQuerySchema = z.object({
  query: z.object({
    status: z.enum(['draft', 'published', 'scheduled', 'expired', 'unpublished']).optional(),
    audience: z.enum(['all', 'learner', 'instructor', 'employee', 'admin']).optional(),
    search: z.string().trim().max(100).optional(),
    page: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  }),
});
