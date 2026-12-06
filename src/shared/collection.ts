/**
 * Shared design settings for galleries and the blog post list.
 *
 * These values are stored as JSON on the gallery row (`galleries.settings`) and
 * in the `blog_list` setting, then rendered into a scoped CSS block. Keeping the
 * shape in one place lets the admin UI, the renderer, and AI style generation
 * agree on what a collection can look like.
 */

export const COLLECTION_LAYOUTS = ["grid", "masonry", "carousel", "list", "justified", "mosaic"] as const;
export type CollectionLayout = (typeof COLLECTION_LAYOUTS)[number];

export const COLLECTION_ASPECT_RATIOS = ["auto", "1/1", "4/3", "3/2", "16/9", "9/16"] as const;
export type CollectionAspectRatio = (typeof COLLECTION_ASPECT_RATIOS)[number];

export const COLLECTION_IMAGE_FITS = ["cover", "contain"] as const;
export type CollectionImageFit = (typeof COLLECTION_IMAGE_FITS)[number];

export const COLLECTION_CAPTIONS = ["below", "overlay", "none"] as const;
export type CollectionCaption = (typeof COLLECTION_CAPTIONS)[number];

export const COLLECTION_HOVERS = ["none", "zoom", "lift", "fade"] as const;
export type CollectionHover = (typeof COLLECTION_HOVERS)[number];

export const COLLECTION_IMAGE_ACTIONS = ["none", "lightbox", "file"] as const;
export type CollectionImageAction = (typeof COLLECTION_IMAGE_ACTIONS)[number];

export interface CollectionStyle {
  /** Visual arrangement of the items. */
  layout: CollectionLayout;
  /** Target column count (1-6). Used differently by each layout. */
  columns: number;
  /** CSS gap between items; accepts px/rem/em/%/vw. */
  gap: string;
  /** Media frame aspect ratio, or `auto` to use the image's own shape. */
  aspectRatio: CollectionAspectRatio;
  /** How images fill their frame. */
  imageFit: CollectionImageFit;
  /** Frame corner radius; empty falls back to the site radius token. */
  radius: string;
  /** Where captions appear. */
  captions: CollectionCaption;
  /** Hover treatment for items. */
  hover: CollectionHover;
  /** Clicking an image: open the built-in lightbox, open the file, or nothing. */
  imageAction: CollectionImageAction;
  /** Extra CSS scoped to this collection. Use `&` for the collection root. */
  customCss: string;
  /** Last AI prompt used to generate the style (kept for reference). */
  aiPrompt: string;
}

export interface GallerySettings extends CollectionStyle {}

export interface BlogListSettings extends CollectionStyle {
  heading: string;
  showHeading: boolean;
  /** Maximum number of posts to show in an embedded list. */
  limit: number;
  showImage: boolean;
  showExcerpt: boolean;
  showDate: boolean;
  showCategory: boolean;
  showReadMore: boolean;
  emptyText: string;
}

export const DEFAULT_COLLECTION_STYLE: CollectionStyle = {
  layout: "grid",
  columns: 3,
  gap: "1rem",
  aspectRatio: "4/3",
  imageFit: "cover",
  radius: "",
  captions: "below",
  hover: "zoom",
  imageAction: "lightbox",
  customCss: "",
  aiPrompt: "",
};

export const DEFAULT_GALLERY_SETTINGS: GallerySettings = { ...DEFAULT_COLLECTION_STYLE };

export const DEFAULT_BLOG_LIST_SETTINGS: BlogListSettings = {
  ...DEFAULT_COLLECTION_STYLE,
  layout: "grid",
  columns: 3,
  heading: "Latest articles",
  showHeading: true,
  limit: 6,
  showImage: true,
  showExcerpt: true,
  showDate: true,
  showCategory: false,
  showReadMore: true,
  emptyText: "No published posts yet.",
};

export interface CollectionPreset {
  key: string;
  label: string;
  description: string;
  settings: Partial<CollectionStyle>;
  /** Extra CSS using `&` as the collection root selector. */
  css: string;
}

/**
 * Ready-made looks. These work without an AI provider and give the AI
 * generator a known-good target when the site owner wants a starting point.
 */
export const COLLECTION_PRESETS: CollectionPreset[] = [
  {
    key: "clean",
    label: "Clean grid",
    description: "Balanced columns, soft rounded frames, and a gentle zoom on hover.",
    settings: {
      layout: "grid",
      columns: 3,
      gap: "1.25rem",
      aspectRatio: "4/3",
      radius: "1rem",
      captions: "below",
      hover: "zoom",
      imageAction: "lightbox",
    },
    css: "",
  },
  {
    key: "editorial",
    label: "Editorial",
    description: "Flush frames and overlay captions for a magazine feel.",
    settings: {
      layout: "justified",
      columns: 2,
      gap: "0.6rem",
      aspectRatio: "3/2",
      radius: "0",
      captions: "overlay",
      hover: "fade",
      imageAction: "lightbox",
    },
    css: "& .cf-caption{background:linear-gradient(to top,rgba(15,23,42,.88),transparent);color:#fff;padding:2.75rem 1rem 1rem}\n& .cf-frame{border-radius:0}",
  },
  {
    key: "masonry",
    label: "Masonry",
    description: "Pinterest-style columns that keep every image's natural shape.",
    settings: {
      layout: "masonry",
      columns: 3,
      gap: "1rem",
      aspectRatio: "auto",
      radius: "0.75rem",
      captions: "below",
      hover: "lift",
      imageAction: "lightbox",
    },
    css: "",
  },
  {
    key: "cinematic",
    label: "Cinematic",
    description: "Wide 16:9 frames, dark chrome, and a swipeable carousel.",
    settings: {
      layout: "carousel",
      columns: 2,
      gap: "1rem",
      aspectRatio: "16/9",
      radius: "1rem",
      captions: "overlay",
      hover: "none",
      imageAction: "lightbox",
    },
    css: "& .cf-caption{color:#fff;background:linear-gradient(to top,rgba(0,0,0,.78),transparent);padding:3.25rem 1rem 1rem}\n& .cf-frame{box-shadow:0 18px 40px -24px rgba(15,23,42,.75)}",
  },
  {
    key: "minimal-list",
    label: "Minimal list",
    description: "Single-column rows with a thumbnail and quiet metadata.",
    settings: {
      layout: "list",
      columns: 1,
      gap: "0.75rem",
      aspectRatio: "4/3",
      radius: "0.75rem",
      captions: "below",
      hover: "none",
      imageAction: "file",
    },
    css: "& .cf-item{background:var(--cf-surface)}",
  },
  {
    key: "mosaic",
    label: "Mosaic",
    description: "Feature the first image at double size, then a tidy grid.",
    settings: {
      layout: "mosaic",
      columns: 3,
      gap: "0.75rem",
      aspectRatio: "1/1",
      radius: "0.5rem",
      captions: "none",
      hover: "zoom",
      imageAction: "lightbox",
    },
    css: "",
  },
];

export function presetSettings(preset: CollectionPreset): CollectionStyle {
  return { ...DEFAULT_COLLECTION_STYLE, ...preset.settings, customCss: preset.css };
}
