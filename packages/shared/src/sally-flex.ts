/**
 * Sally notification family — LINE Flex Message JSON for real deliveries (EP03, redesigned EP05,
 * refined EP05 final visual refinement).
 *
 * One compact composition, styled only through ./sally-design.ts tokens:
 *   header   gradient band in the category's mood · state chip · the key value (time left,
 *            start time, amount, "พรุ่งนี้") with ONE line of when (date and time) · Sally standing
 *            on the header's bottom edge in the pose that matches the mood (transparent artwork)
 *   body     Sally's own short line (never repeating the header) · category eyebrow · title
 *            (max 3 lines) · only the details the header does not already show (place, group)
 *   footer   one clear CTA in the mood colour + a quiet brand line
 *
 * Every fact appears once: the countdown and the appointment time live in the header, so Sally
 * speaks about what to do, not what the header already says.
 *
 * Categories (template id → mood → pose): previous-day → evening → calm · morning → morning /
 * today → portrait · countdown → upcoming → car · approaching → approaching → attentive ·
 * at-time → now → car · urgent → urgent → alert · bill-due → bill → thoughtful (neutral →
 * attentive when privacy-safe) · changed → changed → attentive · cancelled → cancelled → calm.
 * Group deliveries (FULL policy only) show the whole car, a group eyebrow and greet everyone;
 * group sending itself stays disabled in code.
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
  SALLY_BRAND,
  SALLY_MOODS,
  SALLY_RADIUS,
  SALLY_SPACE,
  SALLY_TYPE,
  type SallyArt,
  type SallyIcon,
  type SallyMood,
  type SallyMoodId,
  sallyCta,
  sallyIconPath,
} from './sally-design.js';
import {
  describeTimeUntilThai,
  formatThaiLocalDate,
  formatThaiTime,
  toLocalDateString,
} from './time.js';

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

/** What a category says: chip, the header's kicker/value/when line, Sally's line, alt lead. */
interface Copy {
  mood: SallyMoodId;
  chip: string;
  kicker: string;
  value: string;
  when: string;
  sally: string;
  /** Lock-screen lead (privacy-safe for PRIVACY_SAFE: no title, category or bill hint). */
  lead: string;
}

const until = (i: SallyMessageInput) => describeTimeUntilThai(i.start, i.now);
const untilValue = (i: SallyMessageInput) => until(i).replace(/^อีก /, '');

/** "ศ. 4 ธ.ค." — the year only when it is not the current year. */
function compactDate(i: SallyMessageInput): string {
  const d = formatThaiLocalDate(i.localDate);
  const sameYear = toLocalDateString(i.now, i.timeZone).slice(0, 4) === i.localDate.slice(0, 4);
  return sameYear ? d.short.replace(/ \d{4}$/, '') : d.short;
}

/** "วันนี้" / "พรุ่งนี้" / "อีก 3 วัน" from a calendar day offset (≤ 0). */
const relDay = (day: number) => (day >= 0 ? 'วันนี้' : day === -1 ? 'พรุ่งนี้' : `อีก ${-day} วัน`);

function copyFor(i: SallyMessageInput, minimal: boolean, timeText: string): Copy {
  const day = i.dayOffset ?? 0;
  const d = compactDate(i);
  const at = i.allDay ? `${d} · ทั้งวัน` : `${d} · ${timeText}`;
  const startLine = i.allDay ? `${d} · ทั้งวัน` : `เริ่ม ${timeText} · ${d}`;
  switch (i.template) {
    case 'previous-day':
      return {
        mood: 'evening',
        chip: 'แจ้งล่วงหน้า',
        kicker: 'นัดของคุณ',
        value: day === -1 ? 'พรุ่งนี้' : `อีก ${-day} วัน`,
        when: at,
        sally: day === -1 ? 'เตรียมตัวไว้ก่อน พรุ่งนี้จะได้ไม่ต้องรีบนะคะ' : 'บอกไว้ก่อน จะได้วางแผนได้สบายๆ ค่ะ',
        lead: day === -1 ? 'พรุ่งนี้มีนัด' : `อีก ${-day} วันมีนัด`,
      };
    case 'morning': {
      const morning = Number(formatThaiTime(i.now, i.timeZone).slice(0, 2)) < 12;
      return {
        mood: morning ? 'morning' : 'today',
        chip: 'นัดวันนี้',
        kicker: i.allDay ? 'วันนี้' : 'วันนี้ เวลา',
        value: timeText,
        when: d,
        sally: morning ? 'อรุณสวัสดิ์ค่ะ ขอให้วันนี้ราบรื่นนะคะ' : 'ยังมีเวลาเตรียมตัวสบายๆ ค่ะ',
        lead: 'วันนี้มีนัด',
      };
    }
    case 'countdown':
      return {
        mood: 'upcoming',
        chip: 'นัดถัดไป',
        kicker: 'อีก',
        value: untilValue(i),
        when: startLine,
        sally: 'เผื่อเวลาไว้สักหน่อยนะคะ',
        lead: until(i),
      };
    case 'approaching':
      return {
        mood: 'approaching',
        chip: 'ใกล้ถึงเวลา',
        kicker: 'อีก',
        value: untilValue(i),
        when: startLine,
        sally: 'ได้เวลาเตรียมตัวแล้วค่ะ เป็นกำลังใจให้นะคะ',
        lead: until(i),
      };
    case 'urgent': {
      const now = i.start.getTime() - i.now.getTime() < 60_000;
      const flagged = !minimal && i.category === 'urgent';
      return {
        mood: 'urgent',
        chip: flagged ? 'ด่วน' : 'ใกล้ถึงเวลามาก',
        kicker: now ? 'เวลานัด' : 'อีก',
        value: now ? 'ถึงเวลาแล้ว' : untilValue(i),
        when: startLine,
        sally: now
          ? 'ขอให้ทุกอย่างราบรื่นนะคะ'
          : flagged
            ? 'นัดนี้สำคัญ เตรียมให้พร้อมนะคะ'
            : 'พร้อมแล้วไปกันเลยค่ะ เอาใจช่วยนะคะ',
        lead: now ? 'ถึงเวลานัดแล้ว' : until(i),
      };
    }
    case 'at-time':
      return {
        mood: 'now',
        chip: 'ถึงเวลานัด',
        kicker: 'เริ่มตอนนี้',
        value: timeText,
        when: d,
        sally: 'ขอให้ทุกอย่างราบรื่นนะคะ',
        lead: 'ถึงเวลานัด',
      };
    case 'bill-due':
      if (minimal || i.kind !== 'BILL')
        return {
          mood: 'neutral',
          chip: 'แจ้งเตือนรายการ',
          kicker: 'กำหนด',
          value: relDay(day),
          when: i.allDay ? d : at,
          sally: 'มีรายการที่ต้องดูแลค่ะ',
          lead: 'แจ้งเตือนรายการ',
        };
      return {
        mood: 'bill',
        chip: 'บิลที่ต้องชำระ',
        // The unit lives in the kicker so the amount stays on one line in the header.
        kicker: i.amount ? 'ยอดชำระ (บาท)' : 'ครบกำหนดชำระ',
        value: i.amount ? formatMoneyThai(i.amount).replace(/\s*บาท$/, '') : relDay(day),
        when: i.amount
          ? `ครบกำหนด${day <= -2 ? 'ใน' : ''}${relDay(day)} · ${i.allDay ? d : at}`
          : i.allDay
            ? d
            : at,
        sally: 'ชำระแล้วอย่าลืมบันทึกไว้ใน FLOW นะคะ',
        lead: `ครบกำหนดชำระ${relDay(day)}`,
      };
    case 'changed':
      return {
        mood: 'changed',
        chip: 'อัปเดตนัดหมาย',
        kicker: 'เวลาใหม่',
        value: timeText,
        when: d,
        sally: 'รบกวนตรวจดูเวลาใหม่อีกครั้งนะคะ',
        lead: 'นัดหมายเปลี่ยนเวลา',
      };
    case 'cancelled':
      return {
        mood: 'cancelled',
        chip: 'แจ้งยกเลิก',
        kicker: 'นัดหมายนี้',
        value: 'ยกเลิกแล้ว',
        when: `เดิม ${at}`,
        sally: 'หากต้องการนัดใหม่ เพิ่มใน FLOW ได้เลยค่ะ',
        lead: 'นัดหมายถูกยกเลิก',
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

/**
 * The header. Sally's pose column has no bottom padding, so she stands on the header's bottom
 * edge (transparent artwork, no frame); the text column keeps its own bottom padding. With
 * alignItems flex-end both columns share the bottom line whichever is taller.
 */
function hero(c: Copy, m: SallyMood, art: SallyArt | null, base: string | null | undefined): Node {
  const text = box(
    'vertical',
    [
      box('horizontal', [chip(c.chip, m.chipBg, m.chipFg), { type: 'filler' }], {
        paddingBottom: '8px',
      }),
      t(c.kicker, { size: SALLY_TYPE.label, weight: 'bold', color: m.onHeroMuted }),
      // One line on every screen: LINE shrinks the text to fit (adjustMode needs wrap:false).
      t(c.value, {
        size: SALLY_TYPE.hero,
        weight: 'bold',
        color: m.onHero,
        wrap: false,
        adjustMode: 'shrink-to-fit',
      }),
      t(c.when, { size: SALLY_TYPE.value, weight: 'bold', color: m.onHero, maxLines: 2 }),
    ],
    { flex: 1, spacing: 'xs', paddingBottom: SALLY_SPACE.heroTextBottom },
  );
  const row: Node[] = [text];
  const pose = art ? SALLY_ART[art] : null;
  const url = pose ? asset(base, pose.path) : null;
  if (pose && url)
    row.push(
      box(
        'vertical',
        [{ type: 'image', url, size: 'full', aspectRatio: pose.ratio, aspectMode: 'fit' }],
        { width: pose.width, flex: 0 },
      ),
    );
  return box('horizontal', row, {
    background: {
      type: 'linearGradient',
      angle: '135deg',
      startColor: m.heroFrom,
      endColor: m.heroTo,
    },
    paddingTop: SALLY_SPACE.heroTop,
    paddingStart: SALLY_SPACE.heroStart,
    paddingEnd: SALLY_SPACE.heroEnd,
    paddingBottom: '0px',
    spacing: 'sm',
    alignItems: 'flex-end',
  });
}

/** A quiet detail line: icon + value (the icon names the field). */
function metaRow(
  base: string | null | undefined,
  m: SallyMood,
  icon: SallyIcon,
  value: string,
  extra: Node = {},
): Node {
  const url = asset(base, sallyIconPath(icon, m.icon));
  return box(
    'baseline',
    [
      ...(url ? [{ type: 'icon', url, size: 'sm' }] : []),
      t(value, { size: SALLY_TYPE.value, color: SALLY_BRAND.body, flex: 1, ...extra }),
    ],
    { spacing: 'sm' },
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
  const group = i.audience === 'group' && !minimal;
  const title = minimal ? 'นัดหมายของคุณ' : i.title.trim();
  const categoryLabel =
    !minimal && i.category in CATEGORIES ? CATEGORIES[i.category as CategoryId].labelTh : null;
  const base = i.assetBaseUrl;
  // Group messages show the whole car — Sally greeting everyone, professional and friendly.
  const art: SallyArt = group ? 'car' : m.art;

  const sally = `${group ? 'ทุกท่านคะ ' : ''}${c.sally}`;
  const content: Node[] = [
    {
      type: 'text',
      text: `Sally  ${sally}`,
      wrap: true,
      size: SALLY_TYPE.speech,
      contents: [
        { type: 'span', text: 'Sally  ', weight: 'bold', color: m.accent },
        { type: 'span', text: sally, color: SALLY_BRAND.body },
      ],
    },
  ];
  const eyebrow = [group ? 'แจ้งในกลุ่ม' : null, categoryLabel].filter(Boolean).join(' · ');
  content.push(
    box(
      'vertical',
      [
        ...(eyebrow
          ? [t(eyebrow, { size: SALLY_TYPE.chip, weight: 'bold', color: m.accent })]
          : []),
        t(title, { size: SALLY_TYPE.title, weight: 'bold', color: SALLY_BRAND.ink, maxLines: 3 }),
      ],
      { spacing: 'xs', margin: 'md' },
    ),
  );
  const rows: Node[] = [];
  if (i.template === 'changed' && i.previous && !minimal)
    rows.push(
      metaRow(
        base,
        m,
        'clock',
        `เดิม ${formatThaiLocalDate(i.previous.localDate).short.replace(/ \d{4}$/, '')} · ${
          i.previous.allDay ? 'ทั้งวัน' : formatThaiTime(i.previous.start, i.timeZone)
        }`,
        { color: SALLY_BRAND.muted, decoration: 'line-through' },
      ),
    );
  if (!minimal && i.location?.trim()) rows.push(metaRow(base, m, 'pin', i.location.trim()));
  if (!minimal && i.workspaceLabel)
    rows.push(metaRow(base, m, 'people', group ? `กลุ่ม ${i.workspaceLabel}` : i.workspaceLabel));
  if (rows.length) content.push(box('vertical', rows, { spacing: 'xs', margin: 'sm' }));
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
          margin: 'sm',
          backgroundColor: m.tint,
          cornerRadius: SALLY_RADIUS.tile,
          paddingAll: '8px',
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
    {
      spacing: 'sm',
      paddingTop: SALLY_SPACE.footerY,
      paddingBottom: SALLY_SPACE.footerY,
      paddingStart: SALLY_SPACE.footerX,
      paddingEnd: SALLY_SPACE.footerX,
      backgroundColor: SALLY_BRAND.ivory,
    },
  );

  const alt = minimal
    ? `[FLOW] ${c.lead} · ${date.short}${i.allDay ? '' : ` ${timeText}`}`
    : `[FLOW] ${c.lead} · ${title} · ${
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
          hero(c, m, art, base),
          box('vertical', content, {
            spacing: SALLY_SPACE.gap,
            paddingTop: SALLY_SPACE.bodyTop,
            paddingBottom: SALLY_SPACE.bodyBottom,
            paddingStart: SALLY_SPACE.bodyX,
            paddingEnd: SALLY_SPACE.bodyX,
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
const MARGINS = new Set(['none', 'xs', 'sm', 'md', 'lg', 'xl', 'xxl']);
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
    if (node.margin !== undefined && !MARGINS.has(node.margin as string))
      issues.push(`${path}: margin must be a LINE keyword`);
    // Spans: only inside a text, each non-empty with a hex colour (checked like any node).
    if (node.type === 'text' && node.contents !== undefined) {
      if (!Array.isArray(node.contents) || node.contents.length === 0)
        issues.push(`${path}: empty span list`);
      else
        node.contents.forEach((sp, k) => {
          const span = sp as Record<string, unknown>;
          if (span?.type !== 'span') issues.push(`${path}.${k}: only spans inside a text`);
          if (typeof span?.text !== 'string' || !span.text.trim())
            issues.push(`${path}.${k}: empty span`);
          if (span?.color !== undefined && !HEX.test(String(span.color)))
            issues.push(`${path}.${k}: color must be a hex colour`);
        });
    }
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
