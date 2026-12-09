/**
 * Content groups editable from the admin CMS, and the sections inside each.
 * Only sections an editor changed are stored; the website ships defaults.
 */
export const SITE_CONTENT_SECTIONS = {
    home: ['hero', 'courseStats', 'featureCards', 'whyUs', 'headings'],
    site: ['contact', 'social', 'payment'],
    faq: ['course', 'bootcamp'],
    legal: ['refund', 'terms', 'privacy'],
    seo: ['home', 'courseDetails', 'about', 'feedback', 'bootcamp', 'digitalProducts', 'refund', 'terms', 'privacy'],
} as const;

export type SiteContentKey = keyof typeof SITE_CONTENT_SECTIONS;
export const SITE_CONTENT_KEYS = Object.keys(SITE_CONTENT_SECTIONS) as [SiteContentKey, ...SiteContentKey[]];
export type SiteContentSection<K extends SiteContentKey = SiteContentKey> = (typeof SITE_CONTENT_SECTIONS)[K][number];

/** Kept for callers written against phase 1. */
export const HOME_SECTIONS = SITE_CONTENT_SECTIONS.home;
export type HomeSection = SiteContentSection<'home'>;

/**
 * Icons an editor may pick. Stored as names; the website maps them to
 * lucide-react components and falls back to a default for unknown names.
 * Keep in sync with `src/lib/cms/icons.tsx` in the client.
 */
export const CMS_ICON_NAMES = [
    'Home', 'PenTool', 'Briefcase', 'UserCheck', 'Video', 'Clock', 'Projector', 'NotebookPen',
    'FolderArchive', 'Wrench', 'GitBranch', 'Headphones', 'Target', 'BookOpen', 'Star', 'Users',
    'Laptop', 'Search', 'UserCircle', 'Zap', 'PencilRuler', 'Gift', 'FileBadge', 'Rocket',
    'Award', 'Sparkles', 'Palette', 'Layers', 'Crop', 'GraduationCap', 'Trophy', 'ShieldCheck',
    'MessageCircle', 'Heart', 'CheckCircle2', 'Lightbulb',
] as const;

export const SOCIAL_PLATFORMS = ['facebook', 'youtube', 'instagram', 'linkedin', 'tiktok', 'whatsapp', 'website'] as const;
