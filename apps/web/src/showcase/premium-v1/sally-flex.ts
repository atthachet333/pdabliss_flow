/**
 * DEVELOPMENT ONLY — frozen copy of the EP05 premium Sally Flex builder as in release candidate 4f21ae9,
 * kept solely for the premium-v1 → refined before/after comparison in /dev/sally-gallery.
 * Never imported by production code; excluded from production bundles with src/showcase.
 */
import {
  ALT_TEXT_MAX,
  CATEGORIES,
  type CategoryId,
  describeTimeUntilThai,
  formatMoneyThai,
  formatThaiLocalDate,
  formatThaiTime,
  type SallyMessageInput,
} from '@flow/shared';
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
} from './design';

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
export function buildPremiumV1SallyMessage(i: SallyMessageInput) {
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
