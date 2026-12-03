/**
 * Sally notification family — LINE Flex Message JSON for real deliveries (EP03, redesigned EP05).
 *
 * One premium composition, styled only through ./sally-design.ts tokens:
 *   hero     gradient band in the category's mood · category chip · the key value (time left,
 *            start time, amount, "พรุ่งนี้") · Sally (approved artwork framing) in a ringed avatar
 *   speech   Sally's own line on a white card — she speaks, the system does not
 *   details  title (max 3 lines) and icon rows: date, time, place, group/space, category
 *   footer   one clear CTA in the mood colour + a quiet brand line
 *
 * Categories (template id → mood): previous-day → evening, morning → morning/today, countdown →
 * upcoming, approaching → approaching, at-time → now, urgent → urgent, bill-due → bill (or
 * neutral when privacy-safe), changed → changed, cancelled → cancelled. Group deliveries add a
 * group chip and group row (FULL policy only); group sending itself stays disabled in code.
 *
 * Privacy (docs/EP03-FLEX-MESSAGE-GUIDE.md, unchanged):
 *  - Notes are never included (there is no input field for them).
 *  - PRIVACY_SAFE removes title, location, workspace label, amount, category and any hint that
 *    the item is a bill; the alt text (lock-screen preview) carries only the reminder type, date
 *    and time.
 *  - Buttons are URI actions to the authenticated LIFF app only. No postback actions.
 * All appointment text is dynamic Flex text — nothing is baked into images.
 */
import { CATEGORIES, type CategoryId } from './domain.js';
import { ALT_TEXT_MAX } from './flex-preview.js';
import { formatMoneyThai } from './money.js';
import type { SallyTemplateId } from './notifications.js';
import {
  SALLY_ART,
  SALLY_AVATAR_PX,
  SALLY_BRAND,
  SALLY_MOODS,
  SALLY_RADIUS,
  SALLY_SPACE,
  SALLY_TYPE,
  type SallyIcon,
  type SallyMood,
  type SallyMoodId,
  sallyCta,
  sallyIconPath,
} from './sally-design.js';
import { describeTimeUntilThai, formatThaiLocalDate, formatThaiTime } from './time.js';

/** Our own payload cap — far below LINE's 30 KB bubble limit (verified 2026-11-29). */
export const SALLY_FLEX_MAX_BYTES = 10_000;

export interface SallyMessageInput {
  template: SallyTemplateId;
  policy: 'FULL' | 'PRIVACY_SAFE';
  kind: 'EVENT' | 'BILL';
  category: string;
  title: string;
  allDay: boolean;
  /** Local start date "YYYY-MM-DD". */
  localDate: string;
  /** Start instant (all-day: the reminder anchor instant). */
  start: Date;
  timeZone: string;
  location?: string | null;
  workspaceLabel?: string | null;
  amount?: string | null;
  /** CALENDAR rules: day offset (≤ 0). */
  dayOffset?: number | null;
  /** Send time — countdowns are calculated from it, never hard-coded. */
  now: Date;
  /** Authenticated LIFF deep link (https). */
  detailUri: string;
  /** https origin serving /line/sally/*; null = no images (text-only, still complete). */
  assetBaseUrl?: string | null;
  /** changed: previous date/time. */
  previous?: { localDate: string; start: Date; allDay: boolean } | null;
  /** Private chat (default) or a LINE group destination. */
  audience?: 'private' | 'group';
}

type Node = Record<string, unknown>;
const t = (text: string, extra: Node = {}): Node => ({ type: 'text', text, wrap: true, ...extra });
const box = (layout: string, contents: Node[], extra: Node = {}): Node => ({
  type: 'box',
  layout,
  contents,
  ...extra,
});

function clampAlt(s: string): string {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length <= ALT_TEXT_MAX ? flat : `${flat.slice(0, ALT_TEXT_MAX - 1)}…`;
}

/** What a category says: chip, the hero's kicker/value/sub line and Sally's sentence. */
interface Copy {
  mood: SallyMoodId;
  chip: string;
  kicker: string;
  value: string;
  sub: string;
  sally: string;
}

const until = (i: SallyMessageInput) => describeTimeUntilThai(i.start, i.now);
const untilValue = (i: SallyMessageInput) => until(i).replace(/^อีก /, '');

function copyFor(i: SallyMessageInput, minimal: boolean, timeText: string): Copy {
  const day = i.dayOffset ?? 0;
  const date = formatThaiLocalDate(i.localDate);
  const dayMonth = `${date.day} ${date.month}`;
  const startLine = i.allDay ? `${date.short} · ทั้งวัน` : `เริ่ม ${timeText}`;
  switch (i.template) {
    case 'previous-day':
      return {
        mood: 'evening',
        chip: 'แจ้งล่วงหน้า',
        kicker: 'นัดของคุณ',
        value: day === -1 ? 'พรุ่งนี้' : `อีก ${-day} วัน`,
        sub: `${date.short} · ${timeText}`,
        sally:
          day === -1
            ? 'พรุ่งนี้มีนัดนะคะ เตรียมตัวไว้ล่วงหน้าได้เลยค่ะ'
            : `อีก ${-day} วันจะถึงวันนัดนะคะ Sally เตือนไว้ก่อนค่ะ`,
      };
    case 'morning': {
      const morning = Number(formatThaiTime(i.now, i.timeZone).slice(0, 2)) < 12;
      return {
        mood: morning ? 'morning' : 'today',
        chip: morning ? 'อรุณสวัสดิ์' : 'นัดหมายวันนี้',
        kicker: 'วันนี้ เวลา',
        value: timeText,
        sub: date.short,
        sally: morning ? 'สวัสดีตอนเช้าค่ะ วันนี้คุณมีนัดนะคะ' : 'วันนี้คุณมีนัดนะคะ Sally เตือนไว้ให้แล้วค่ะ',
      };
    }
    case 'countdown':
      return {
        mood: 'upcoming',
        chip: 'ใกล้ถึงเวลานัด',
        kicker: 'อีก',
        value: untilValue(i),
        sub: startLine,
        sally: `${until(i)}จะถึงเวลานัดแล้วค่ะ`,
      };
    case 'approaching':
      return {
        mood: 'approaching',
        chip: 'อีกไม่นานแล้ว',
        kicker: 'อีก',
        value: untilValue(i),
        sub: startLine,
        sally: `${until(i)}จะถึงเวลานัดแล้วค่ะ เตรียมตัวได้เลยนะคะ`,
      };
    case 'urgent': {
      const now = i.start.getTime() - i.now.getTime() < 60_000;
      return {
        mood: 'urgent',
        chip: !minimal && i.category === 'urgent' ? 'ด่วน' : 'ใกล้ถึงเวลามาก',
        kicker: now ? 'เวลานัด' : 'อีก',
        value: now ? 'ถึงเวลาแล้ว' : untilValue(i),
        sub: startLine,
        sally: now ? 'ถึงเวลานัดแล้วค่ะ โปรดดำเนินการทันทีนะคะ' : `${until(i)}จะถึงเวลานัดแล้วค่ะ`,
      };
    }
    case 'at-time':
      return {
        mood: 'now',
        chip: 'ถึงเวลาแล้ว',
        kicker: 'เวลานัด',
        value: timeText,
        sub: date.short,
        sally: 'ถึงเวลานัดแล้วค่ะ ขอให้เป็นนัดที่ราบรื่นนะคะ',
      };
    case 'bill-due':
      if (minimal || i.kind !== 'BILL')
        return {
          mood: 'neutral',
          chip: 'แจ้งเตือนรายการ',
          kicker: 'กำหนดวันที่',
          value: dayMonth,
          sub: i.allDay ? date.short : `${date.short} · ${timeText}`,
          sally: 'คุณมีรายการที่ต้องดูแลนะคะ',
        };
      return {
        mood: 'bill',
        chip: 'ครบกำหนดชำระ',
        kicker: i.amount ? 'ยอดที่ต้องชำระ (บาท)' : 'ยอดที่ต้องชำระ',
        // The unit lives in the kicker so the amount stays on one line in the hero.
        value: i.amount ? formatMoneyThai(i.amount).replace(/\s*บาท$/, '') : 'ไม่ระบุ',
        sub: `ครบกำหนด ${date.short}`,
        sally:
          day <= -2
            ? `อีก ${-day} วันจะครบกำหนดชำระนะคะ`
            : day === -1
              ? 'พรุ่งนี้ครบกำหนดชำระนะคะ'
              : 'วันนี้ถึงกำหนดชำระแล้วนะคะ',
      };
    case 'changed':
      return {
        mood: 'changed',
        chip: 'มีการเปลี่ยนแปลง',
        kicker: 'เวลาใหม่',
        value: timeText,
        sub: date.short,
        sally: 'นัดหมายนี้มีการเปลี่ยนเวลา โปรดตรวจสอบอีกครั้งนะคะ',
      };
    case 'cancelled':
      return {
        mood: 'cancelled',
        chip: 'ยกเลิกแล้ว',
        kicker: 'นัดหมายนี้',
        value: 'ยกเลิก',
        sub: i.allDay ? date.short : `${date.short} · ${timeText}`,
        sally: 'นัดหมายนี้ถูกยกเลิกแล้วค่ะ',
      };
  }
}

const asset = (base: string | null | undefined, path: string): string | null =>
  base && /^https:\/\//.test(base) ? `${base.replace(/\/$/, '')}${path}` : null;

function chip(text: string, bg: string, fg: string): Node {
  return box('vertical', [t(text, { size: SALLY_TYPE.chip, weight: 'bold', color: fg })], {
    backgroundColor: bg,
    cornerRadius: SALLY_RADIUS.chip,
    paddingStart: SALLY_SPACE.chipPadX,
    paddingEnd: SALLY_SPACE.chipPadX,
    paddingTop: SALLY_SPACE.chipPadY,
    paddingBottom: SALLY_SPACE.chipPadY,
    flex: 0,
  });
}

function hero(c: Copy, m: SallyMood, chips: Node[], art: string | null): Node {
  const text = box(
    'vertical',
    [
      t(c.kicker, { size: SALLY_TYPE.label, weight: 'bold', color: m.onHeroMuted }),
      // One line on every screen: LINE shrinks the text to fit (adjustMode needs wrap:false).
      t(c.value, {
        size: SALLY_TYPE.hero,
        weight: 'bold',
        color: m.onHero,
        wrap: false,
        adjustMode: 'shrink-to-fit',
      }),
      t(c.sub, { size: SALLY_TYPE.value, color: m.onHero, maxLines: 2 }),
    ],
    { flex: 1, spacing: 'xs', justifyContent: 'center' },
  );
  const row: Node[] = [text];
  if (art)
    row.push(
      box(
        'vertical',
        [{ type: 'image', url: art, size: 'full', aspectRatio: '1:1', aspectMode: 'cover' }],
        {
          width: SALLY_AVATAR_PX,
          height: SALLY_AVATAR_PX,
          cornerRadius: SALLY_RADIUS.avatar,
          borderWidth: '3px',
          borderColor: m.ring,
          backgroundColor: SALLY_BRAND.ivory,
          flex: 0,
        },
      ),
    );
  return box(
    'vertical',
    [
      box(
        'horizontal',
        [
          ...chips,
          { type: 'filler' },
          t('FLOW', {
            size: SALLY_TYPE.fine,
            weight: 'bold',
            color: m.onHeroMuted,
            flex: 0,
            gravity: 'center',
          }),
        ],
        { spacing: 'sm' },
      ),
      box('horizontal', row, { spacing: 'lg', alignItems: 'center' }),
    ],
    {
      background: {
        type: 'linearGradient',
        angle: '135deg',
        startColor: m.heroFrom,
        endColor: m.heroTo,
      },
      paddingAll: SALLY_SPACE.heroPad,
      spacing: 'lg',
    },
  );
}

function infoRow(
  base: string | null | undefined,
  m: SallyMood,
  icon: SallyIcon,
  label: string,
  value: string,
): Node {
  const url = asset(base, sallyIconPath(icon, m.icon));
  return box(
    'baseline',
    [
      ...(url ? [{ type: 'icon', url, size: 'sm' }] : []),
      t(label, { size: SALLY_TYPE.label, color: SALLY_BRAND.muted, flex: 0, wrap: false }),
      t(value, { size: SALLY_TYPE.value, color: SALLY_BRAND.ink, weight: 'bold', flex: 1 }),
    ],
    { spacing: 'md' },
  );
}

/**
 * Builds the Flex message for one delivery. Throws only on programming errors (an invalid
 * local date); every content decision is made from the input policy.
 */
export function buildSallyMessage(i: SallyMessageInput) {
  const minimal = i.policy === 'PRIVACY_SAFE';
  const date = formatThaiLocalDate(i.localDate);
  const timeText = i.allDay ? 'ทั้งวัน' : formatThaiTime(i.start, i.timeZone);
  // Privacy-safe never derives anything from the category (it could hint the subject).
  const c = copyFor(i, minimal, timeText);
  const m: SallyMood = SALLY_MOODS[c.mood];
  const isBill = i.kind === 'BILL' && !minimal;
  const group = i.audience === 'group';
  const title = minimal ? 'นัดหมายของคุณ' : i.title.trim();
  const categoryLabel =
    !minimal && i.category in CATEGORIES ? CATEGORIES[i.category as CategoryId].labelTh : null;
  const base = i.assetBaseUrl;

  const chips = [chip(c.chip, m.chipBg, m.chipFg)];
  if (group && !minimal) chips.push(chip('แจ้งในกลุ่ม', SALLY_BRAND.white, SALLY_BRAND.forest));

  const speech = box(
    'vertical',
    [
      t(group && !minimal ? 'Sally · ถึงทุกคนในกลุ่ม' : 'Sally', {
        size: SALLY_TYPE.chip,
        weight: 'bold',
        color: m.accent,
      }),
      t(c.sally, { size: SALLY_TYPE.speech, color: SALLY_BRAND.ink }),
    ],
    {
      backgroundColor: SALLY_BRAND.white,
      cornerRadius: SALLY_RADIUS.card,
      paddingAll: SALLY_SPACE.cardPad,
      borderWidth: '1px',
      borderColor: SALLY_BRAND.hairline,
      spacing: 'xs',
    },
  );

  const rows: Node[] = [];
  rows.push(
    infoRow(base, m, 'calendar', isBill ? 'ครบกำหนด' : 'วันที่', date.short),
    infoRow(base, m, 'clock', 'เวลา', timeText),
  );
  if (!minimal && i.location?.trim())
    rows.push(infoRow(base, m, 'pin', 'สถานที่', i.location.trim()));
  if (!minimal && i.workspaceLabel)
    rows.push(infoRow(base, m, 'people', group ? 'กลุ่ม' : 'พื้นที่', i.workspaceLabel));

  const content: Node[] = [
    speech,
    t(title, {
      size: SALLY_TYPE.title,
      weight: 'bold',
      color: SALLY_BRAND.ink,
      maxLines: 3,
    }),
  ];
  if (categoryLabel)
    content.push(
      box(
        'horizontal',
        [
          box(
            'vertical',
            [t(categoryLabel, { size: SALLY_TYPE.chip, weight: 'bold', color: m.accent })],
            {
              backgroundColor: m.tint,
              cornerRadius: SALLY_RADIUS.chip,
              paddingStart: SALLY_SPACE.chipPadX,
              paddingEnd: SALLY_SPACE.chipPadX,
              paddingTop: SALLY_SPACE.chipPadY,
              paddingBottom: SALLY_SPACE.chipPadY,
              flex: 0,
            },
          ),
          { type: 'filler' },
        ],
        {},
      ),
    );
  if (i.template === 'changed' && i.previous && !minimal)
    content.push(
      box(
        'vertical',
        [
          t(
            `เดิม ${formatThaiLocalDate(i.previous.localDate).short} · ${
              i.previous.allDay ? 'ทั้งวัน' : formatThaiTime(i.previous.start, i.timeZone)
            }`,
            { size: SALLY_TYPE.label, color: SALLY_BRAND.muted, decoration: 'line-through' },
          ),
        ],
        { backgroundColor: m.tint, cornerRadius: SALLY_RADIUS.tile, paddingAll: '10px' },
      ),
    );
  content.push(box('vertical', rows, { spacing: 'sm' }));
  if (minimal) {
    const lock = asset(base, sallyIconPath('lock', 'emerald'));
    content.push(
      box(
        'baseline',
        [
          ...(lock ? [{ type: 'icon', url: lock, size: 'xs' }] : []),
          t('รายละเอียดดูได้เฉพาะผู้มีสิทธิ์ใน FLOW', {
            size: SALLY_TYPE.fine,
            color: SALLY_BRAND.muted,
          }),
        ],
        {
          spacing: 'sm',
          backgroundColor: m.tint,
          cornerRadius: SALLY_RADIUS.tile,
          paddingAll: '10px',
        },
      ),
    );
  }

  const buttonLabel = isBill
    ? 'ดูบิลและบันทึกการชำระ'
    : minimal || group
      ? 'เปิด FLOW'
      : 'ดูรายละเอียดนัดหมาย';
  const footer = box(
    'vertical',
    [
      sallyCta(m.cta, buttonLabel, i.detailUri),
      t('PDA BLISS FLOW · Sally ผู้ช่วยนัดหมายของคุณ', {
        size: SALLY_TYPE.fine,
        color: SALLY_BRAND.faint,
        align: 'center',
      }),
    ],
    { spacing: 'sm', paddingAll: '14px', backgroundColor: SALLY_BRAND.ivory },
  );

  const alt = minimal
    ? `[FLOW] ${c.chip} ${date.short} ${i.allDay ? '' : timeText}`
    : `[FLOW] ${c.sally} ${title} · ${
        isBill
          ? `ครบกำหนด ${date.short}${i.amount ? ` · ${formatMoneyThai(i.amount)}` : ''}`
          : `${date.short} ${timeText}`
      }`;

  return {
    type: 'flex' as const,
    altText: clampAlt(alt),
    contents: {
      type: 'bubble' as const,
      size: 'mega' as const,
      body: box(
        'vertical',
        [
          hero(c, m, chips, asset(base, SALLY_ART[m.art])),
          box('vertical', content, {
            spacing: SALLY_SPACE.gap,
            paddingAll: SALLY_SPACE.bodyPad,
            backgroundColor: SALLY_BRAND.ivory,
          }),
        ],
        { paddingAll: '0px', backgroundColor: SALLY_BRAND.ivory },
      ),
      footer,
      styles: {
        body: { backgroundColor: SALLY_BRAND.ivory },
        footer: {
          backgroundColor: SALLY_BRAND.ivory,
          separator: true,
          separatorColor: SALLY_BRAND.hairline,
        },
      },
    },
  };
}

export type SallyFlexMessage = ReturnType<typeof buildSallyMessage>;

const ALLOWED_NODES = new Set(['text', 'box', 'button', 'separator', 'image', 'filler', 'icon']);
const HEX = /^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$/;
const COLOR_KEYS = ['color', 'backgroundColor', 'borderColor', 'separatorColor'];

/** Structural validation against LINE Flex rules and FLOW's own stricter caps. */
export function validateSallyMessage(msg: unknown): string[] {
  const issues: string[] = [];
  const m = msg as { type?: unknown; altText?: unknown; contents?: Record<string, unknown> } | null;
  if (!m || m.type !== 'flex') issues.push('type must be "flex"');
  if (!m || typeof m.altText !== 'string' || !m.altText.trim()) issues.push('altText required');
  else if (m.altText.length > ALT_TEXT_MAX) issues.push('altText too long');
  const c = m?.contents;
  if (!c || c.type !== 'bubble') issues.push('contents must be a bubble');
  const walk = (n: unknown, path: string, depth: number, parent: string | null): void => {
    if (depth > 10) {
      issues.push(`${path}: nested too deeply`);
      return;
    }
    const node = n as Record<string, unknown> & {
      type?: string;
      text?: unknown;
      url?: unknown;
      layout?: string;
      contents?: unknown[];
      background?: { type?: string; startColor?: string; endColor?: string };
      action?: { type?: string; uri?: string; label?: string };
    };
    if (!node || typeof node.type !== 'string') {
      issues.push(`${path}: missing type`);
      return;
    }
    if (!ALLOWED_NODES.has(node.type)) issues.push(`${path}: unsupported ${node.type}`);
    for (const k of COLOR_KEYS)
      if (node[k] !== undefined && !(typeof node[k] === 'string' && HEX.test(node[k] as string)))
        issues.push(`${path}: ${k} must be a hex colour`);
    if (node.type === 'text' && (typeof node.text !== 'string' || !node.text.trim()))
      issues.push(`${path}: empty text`);
    if (
      node.adjustMode !== undefined &&
      (node.adjustMode !== 'shrink-to-fit' || node.wrap !== false)
    )
      issues.push(`${path}: adjustMode must be shrink-to-fit on a non-wrapping text`);
    if (
      (node.type === 'image' || node.type === 'icon') &&
      !(typeof node.url === 'string' && /^https:\/\/[^\s]+\.png$/.test(node.url))
    )
      issues.push(`${path}: ${node.type} url must be an https PNG`);
    if (node.type === 'icon' && parent !== 'baseline')
      issues.push(`${path}: icon only inside a baseline box`);
    if (node.background !== undefined) {
      const g = node.background;
      if (
        g.type !== 'linearGradient' ||
        !HEX.test(g.startColor ?? '') ||
        !HEX.test(g.endColor ?? '')
      )
        issues.push(`${path}: background must be a linearGradient with hex colours`);
    }
    if (node.type === 'box') {
      if (!Array.isArray(node.contents) || node.contents.length === 0)
        issues.push(`${path}: empty box`);
      else
        node.contents.forEach((x, k) =>
          walk(x, `${path}.${k}`, depth + 1, (node.layout as string) ?? null),
        );
    }
    if (node.type === 'button') {
      const a = node.action;
      if (!a || !a.label || a.label.length > 40) issues.push(`${path}: bad action label`);
      if (a?.type !== 'uri') issues.push(`${path}: only uri actions are allowed`);
      if (!/^https:\/\//.test(a?.uri ?? '')) issues.push(`${path}: uri must be https`);
    }
  };
  if (c && c.type === 'bubble')
    for (const part of ['header', 'hero', 'body', 'footer'] as const)
      if (c[part]) walk(c[part], part, 0, null);
  // UTF-8 byte length without platform APIs (shared code runs in Node and the browser).
  const size = unescape(encodeURIComponent(JSON.stringify(msg ?? null))).length;
  if (size > SALLY_FLEX_MAX_BYTES) issues.push('payload too large');
  return issues;
}
