/**
 * DEVELOPMENT ONLY — frozen copy of the EP05 premium design tokens as in release candidate 4f21ae9,
 * kept solely for the premium-v1 → refined before/after comparison in /dev/sally-gallery.
 * Never imported by production code; excluded from production bundles with src/showcase.
 */
/**
 * Sally design tokens for LINE Flex Messages (EP05 premium redesign).
 *
 * One source for every colour, type size, spacing, radius, CTA and image the Sally templates use,
 * so templates never restate styling. Everything here maps to properties the LINE Flex Message
 * format actually supports (box `background` linearGradient, `cornerRadius`, `borderWidth`,
 * paddings, text `size`/`weight`/`maxLines`, baseline `icon`, button `color`/`height`). LINE
 * renders text in the device font: there are no custom fonts, shadows or CSS effects in Flex.
 */

/** FLOW brand palette (EP00 identity). */
export const SALLY_BRAND = {
  forest: '#0B211C',
  forestDeep: '#071612',
  emerald: '#16836B',
  emeraldDeep: '#0E5E4C',
  mint: '#A5EFCB',
  mintSoft: '#E7F8EF',
  ivory: '#F8F7F2',
  ivoryDeep: '#EFECE3',
  white: '#FFFFFF',
  ink: '#0B211C',
  body: '#33403B',
  muted: '#5B6560',
  faint: '#8A938E',
  hairline: '#E3E0D6',
} as const;

/** Text hierarchy (LINE keyword sizes). */
export const SALLY_TYPE = {
  hero: '3xl',
  heroLong: 'xxl',
  title: 'lg',
  speech: 'sm',
  value: 'sm',
  label: 'xs',
  chip: 'xxs',
  fine: 'xxs',
} as const;

/** Spacing and radii (px strings, as Flex expects). */
export const SALLY_SPACE = {
  heroPad: '20px',
  bodyPad: '18px',
  cardPad: '12px',
  chipPadX: '10px',
  chipPadY: '4px',
  gap: 'md',
  tight: 'sm',
} as const;

export const SALLY_RADIUS = {
  chip: '20px',
  card: '14px',
  tile: '12px',
  avatar: '46px',
} as const;

export const SALLY_AVATAR_PX = '92px';

/** Mascot framings of the approved Sally artwork (scripts/sally-assets.mjs), 360 × 360 PNG. */
export const SALLY_ART = {
  face: '/line/sally/sally-face.png',
  drive: '/line/sally/sally-drive.png',
  clock: '/line/sally/sally-clock.png',
} as const;
export type SallyArt = keyof typeof SALLY_ART;

/** Line icons, 96 × 96 PNG with transparency, one file per tone. */
export const SALLY_ICONS = ['calendar', 'clock', 'pin', 'people', 'wallet', 'lock'] as const;
export type SallyIcon = (typeof SALLY_ICONS)[number];
export type SallyIconTone = 'emerald' | 'mint' | 'gold' | 'coral';
export const sallyIconPath = (icon: SallyIcon, tone: SallyIconTone) =>
  `/line/sally/icon-${icon}-${tone}.png`;

/**
 * Semantic moods. Each notification category has its own hero gradient, chip, ring and CTA so
 * the family reads as one brand with distinct meanings — warm for the morning, deep forest for
 * the evening before, emerald for "on the way", coral only when it is genuinely close.
 */
export interface SallyMood {
  heroFrom: string;
  heroTo: string;
  /** Text on the hero. */
  onHero: string;
  onHeroMuted: string;
  chipBg: string;
  chipFg: string;
  /** Avatar ring. */
  ring: string;
  /** Accent for labels and the speech "Sally" tag on the ivory body. */
  accent: string;
  /** Soft tint for highlight tiles on the body. */
  tint: string;
  cta: string;
  icon: SallyIconTone;
  art: SallyArt;
}

export const SALLY_MOODS = {
  evening: {
    heroFrom: '#0B211C',
    heroTo: '#1B4A3F',
    onHero: '#FFFFFF',
    onHeroMuted: '#A5EFCB',
    chipBg: '#16836B',
    chipFg: '#FFFFFF',
    ring: '#A5EFCB',
    accent: '#16836B',
    tint: '#E7F8EF',
    cta: '#16836B',
    icon: 'emerald',
    art: 'face',
  },
  morning: {
    heroFrom: '#FFF7E6',
    heroTo: '#F5D9A8',
    onHero: '#3A2A10',
    onHeroMuted: '#8A5A14',
    chipBg: '#3A2A10',
    chipFg: '#FFF7E6',
    ring: '#FFFFFF',
    accent: '#A8701A',
    tint: '#FBF1DC',
    cta: '#16836B',
    icon: 'gold',
    art: 'face',
  },
  today: {
    heroFrom: '#F8F7F2',
    heroTo: '#D9F3E6',
    onHero: '#0B211C',
    onHeroMuted: '#16836B',
    chipBg: '#0B211C',
    chipFg: '#A5EFCB',
    ring: '#FFFFFF',
    accent: '#16836B',
    tint: '#E7F8EF',
    cta: '#16836B',
    icon: 'emerald',
    art: 'face',
  },
  upcoming: {
    heroFrom: '#16836B',
    heroTo: '#0E5E4C',
    onHero: '#FFFFFF',
    onHeroMuted: '#CFF7E3',
    chipBg: '#A5EFCB',
    chipFg: '#0B211C',
    ring: '#A5EFCB',
    accent: '#16836B',
    tint: '#E7F8EF',
    cta: '#16836B',
    icon: 'emerald',
    art: 'drive',
  },
  approaching: {
    heroFrom: '#0B211C',
    heroTo: '#16836B',
    onHero: '#FFFFFF',
    onHeroMuted: '#A5EFCB',
    chipBg: '#F2B84B',
    chipFg: '#3A2A10',
    ring: '#F2B84B',
    accent: '#0E5E4C',
    tint: '#FDF3DD',
    cta: '#0E5E4C',
    icon: 'emerald',
    art: 'clock',
  },
  now: {
    heroFrom: '#16836B',
    heroTo: '#2FA884',
    onHero: '#FFFFFF',
    onHeroMuted: '#E7F8EF',
    chipBg: '#FFFFFF',
    chipFg: '#0E5E4C',
    ring: '#FFFFFF',
    accent: '#16836B',
    tint: '#E7F8EF',
    cta: '#0B211C',
    icon: 'emerald',
    art: 'clock',
  },
  urgent: {
    heroFrom: '#B5341F',
    heroTo: '#7E2214',
    onHero: '#FFFFFF',
    onHeroMuted: '#FFD9CF',
    chipBg: '#FFFFFF',
    chipFg: '#9C2B19',
    ring: '#FFD9CF',
    accent: '#B5341F',
    tint: '#FDECE8',
    cta: '#B5341F',
    icon: 'coral',
    art: 'clock',
  },
  bill: {
    heroFrom: '#0B211C',
    heroTo: '#2A2814',
    onHero: '#FFFFFF',
    onHeroMuted: '#E9C873',
    chipBg: '#E9C873',
    chipFg: '#2A2814',
    ring: '#E9C873',
    accent: '#A8701A',
    tint: '#FBF1DC',
    cta: '#0B211C',
    icon: 'gold',
    art: 'face',
  },
  changed: {
    heroFrom: '#1F3A4F',
    heroTo: '#2F5D73',
    onHero: '#FFFFFF',
    onHeroMuted: '#BFE2F2',
    chipBg: '#BFE2F2',
    chipFg: '#1F3A4F',
    ring: '#BFE2F2',
    accent: '#2F5D73',
    tint: '#E6F2F7',
    cta: '#16836B',
    icon: 'emerald',
    art: 'face',
  },
  cancelled: {
    heroFrom: '#4A524E',
    heroTo: '#2E3532',
    onHero: '#FFFFFF',
    onHeroMuted: '#D7DCD9',
    chipBg: '#D7DCD9',
    chipFg: '#2E3532',
    ring: '#D7DCD9',
    accent: '#5B6560',
    tint: '#EEF0EF',
    cta: '#5B6560',
    icon: 'emerald',
    art: 'face',
  },
  neutral: {
    heroFrom: '#0B211C',
    heroTo: '#16403A',
    onHero: '#FFFFFF',
    onHeroMuted: '#A5EFCB',
    chipBg: '#A5EFCB',
    chipFg: '#0B211C',
    ring: '#A5EFCB',
    accent: '#16836B',
    tint: '#E7F8EF',
    cta: '#16836B',
    icon: 'emerald',
    art: 'face',
  },
} as const satisfies Record<string, SallyMood>;
export type SallyMoodId = keyof typeof SALLY_MOODS;

/** Primary call to action (LINE button). */
export const sallyCta = (color: string, label: string, uri: string) => ({
  type: 'button',
  style: 'primary',
  height: 'md',
  color,
  action: { type: 'uri', label: label.slice(0, 40), uri },
});
