/**
 * DEVELOPMENT ONLY — frozen copy of the EP03 Sally Flex builder (commit 1e84c59), kept solely
 * for the before/after comparison in /dev/sally-gallery. Never imported by production code;
 * excluded from production bundles with the rest of src/showcase.
 */
import {
  ALT_TEXT_MAX,
  CATEGORIES,
  type CategoryId,
  describeTimeUntilThai,
  formatMoneyThai,
  formatThaiLocalDate,
  formatThaiTime,
} from '@flow/shared';

type SallyTemplateId =
  | 'previous-day'
  | 'morning'
  | 'countdown'
  | 'at-time'
  | 'urgent'
  | 'bill-due'
  | 'changed'
  | 'cancelled';

const SALLY_COLORS = {
  forest: '#0B211C',
  emerald: '#16836B',
  mint: '#A5EFCB',
  mintSoft: '#E4F8EE',
  ivory: '#F8F7F2',
  muted: '#5B6560',
  faint: '#8A938E',
  urgent: '#B3261E',
  urgentSoft: '#FCE8E6',
  white: '#FFFFFF',
} as const;

/** Image path served by the web app (owner-approved Sally avatar, PNG 512×512). */
const SALLY_AVATAR_PATH = '/line/sally-avatar.png';

export interface LegacySallyInput {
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
  /** https origin serving SALLY_AVATAR_PATH; null = text-only header (no image). */
  assetBaseUrl?: string | null;
  /** changed: previous date/time. */
  previous?: { localDate: string; start: Date; allDay: boolean } | null;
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

interface Copy {
  header: string;
  sally: string;
  headerBg: string;
  headerFg: string;
  accent: string;
}

function copyFor(i: LegacySallyInput, minimal: boolean): Copy {
  const day = i.dayOffset ?? 0;
  const bill = i.kind === 'BILL' && !minimal;
  switch (i.template) {
    case 'previous-day':
      return {
        header: day === -1 ? 'แจ้งเตือนล่วงหน้า · พรุ่งนี้' : `แจ้งเตือนล่วงหน้า ${-day} วัน`,
        sally: day === -1 ? 'พรุ่งนี้มีนัดนะคะ' : `อีก ${-day} วันจะถึงวันนัดนะคะ`,
        headerBg: SALLY_COLORS.forest,
        headerFg: SALLY_COLORS.white,
        accent: SALLY_COLORS.emerald,
      };
    case 'morning': {
      const morning = Number(formatThaiTime(i.now, i.timeZone).slice(0, 2)) < 12;
      return {
        header: morning ? 'อรุณสวัสดิ์ · นัดวันนี้' : 'นัดหมายวันนี้',
        sally: morning ? 'สวัสดีตอนเช้าค่ะ วันนี้คุณมีนัดนะคะ' : 'วันนี้คุณมีนัดนะคะ',
        headerBg: SALLY_COLORS.ivory,
        headerFg: SALLY_COLORS.emerald,
        accent: SALLY_COLORS.forest,
      };
    }
    case 'countdown':
      return {
        header: 'ใกล้ถึงเวลานัด',
        sally: `${describeTimeUntilThai(i.start, i.now)}จะถึงเวลานัดแล้วค่ะ`,
        headerBg: SALLY_COLORS.emerald,
        headerFg: SALLY_COLORS.white,
        accent: SALLY_COLORS.emerald,
      };
    case 'at-time':
      return {
        header: 'ถึงเวลานัดแล้ว',
        sally: 'ถึงเวลานัดแล้วค่ะ',
        headerBg: SALLY_COLORS.emerald,
        headerFg: SALLY_COLORS.white,
        accent: SALLY_COLORS.forest,
      };
    case 'urgent':
      return {
        header: 'ด่วน · ใกล้ถึงเวลา',
        sally:
          i.start.getTime() - i.now.getTime() < 60_000
            ? 'ถึงเวลานัดแล้วค่ะ โปรดดำเนินการทันทีนะคะ'
            : `${describeTimeUntilThai(i.start, i.now)}จะถึงเวลานัดแล้วค่ะ`,
        headerBg: SALLY_COLORS.urgent,
        headerFg: SALLY_COLORS.white,
        accent: SALLY_COLORS.urgent,
      };
    case 'bill-due':
      if (!bill)
        return {
          header: 'แจ้งเตือนรายการ',
          sally: 'คุณมีรายการที่ต้องดูแลนะคะ',
          headerBg: SALLY_COLORS.forest,
          headerFg: SALLY_COLORS.white,
          accent: SALLY_COLORS.emerald,
        };
      return {
        header: 'ครบกำหนดชำระ',
        sally:
          day <= -2
            ? `อีก ${-day} วันจะครบกำหนดชำระนะคะ`
            : day === -1
              ? 'พรุ่งนี้ครบกำหนดชำระนะคะ'
              : 'วันนี้ถึงกำหนดชำระแล้วนะคะ',
        headerBg: SALLY_COLORS.mint,
        headerFg: SALLY_COLORS.forest,
        accent: SALLY_COLORS.forest,
      };
    case 'changed':
      return {
        header: 'นัดหมายมีการเปลี่ยนแปลง',
        sally: 'นัดหมายนี้มีการเปลี่ยนเวลา โปรดตรวจสอบอีกครั้งนะคะ',
        headerBg: SALLY_COLORS.forest,
        headerFg: SALLY_COLORS.mint,
        accent: SALLY_COLORS.emerald,
      };
    case 'cancelled':
      return {
        header: 'ยกเลิกนัดหมายแล้ว',
        sally: 'นัดหมายนี้ถูกยกเลิกแล้วค่ะ',
        headerBg: SALLY_COLORS.muted,
        headerFg: SALLY_COLORS.white,
        accent: SALLY_COLORS.muted,
      };
  }
}

function header(c: Copy, assetBaseUrl: string | null | undefined): Node {
  const label = t(c.header, {
    size: 'sm',
    weight: 'bold',
    color: c.headerFg,
    flex: 1,
    gravity: 'center',
  });
  const brand = t('Sally · FLOW', {
    size: 'xxs',
    color: c.headerFg,
    align: 'end',
    gravity: 'center',
    flex: 0,
  });
  const contents: Node[] = [];
  if (assetBaseUrl && /^https:\/\//.test(assetBaseUrl))
    contents.push({
      type: 'image',
      url: `${assetBaseUrl.replace(/\/$/, '')}${SALLY_AVATAR_PATH}`,
      size: '36px',
      aspectRatio: '1:1',
      aspectMode: 'cover',
      flex: 0,
    });
  contents.push(label, brand);
  return box('horizontal', contents, {
    backgroundColor: c.headerBg,
    paddingAll: '12px',
    spacing: 'md',
  });
}

/**
 * Builds the Flex message for one delivery. Throws only on programming errors (an invalid
 * local date); every content decision is made from the input policy.
 */
export function buildLegacySallyMessage(i: LegacySallyInput) {
  const minimal = i.policy === 'PRIVACY_SAFE';
  // Privacy-safe never derives the template from the category (it could hint the subject).
  const c = copyFor(i, minimal);
  const date = formatThaiLocalDate(i.localDate);
  const timeText = i.allDay ? 'ทั้งวัน' : formatThaiTime(i.start, i.timeZone);
  const isBill = i.kind === 'BILL' && !minimal;
  const title = minimal ? 'นัดหมายของคุณ' : i.title.trim();
  const categoryLabel =
    !minimal && i.category in CATEGORIES ? CATEGORIES[i.category as CategoryId].labelTh : null;

  const details: Node[] = [];
  details.push(t(title, { size: 'lg', weight: 'bold', color: SALLY_COLORS.forest }));
  details.push(
    t(isBill ? `ครบกำหนด ${date.short}` : `${date.short} · ${timeText}`, {
      size: 'sm',
      color: SALLY_COLORS.forest,
    }),
  );
  if (!minimal && i.location?.trim())
    details.push(t(`สถานที่: ${i.location.trim()}`, { size: 'xs', color: SALLY_COLORS.muted }));
  const meta = [!minimal && i.workspaceLabel ? i.workspaceLabel : null, categoryLabel].filter(
    (x): x is string => !!x,
  );
  if (meta.length) details.push(t(meta.join(' · '), { size: 'xxs', color: SALLY_COLORS.faint }));

  const body: Node[] = [t(c.sally, { size: 'sm', color: SALLY_COLORS.muted })];
  switch (i.template) {
    case 'previous-day':
      body.push(
        box(
          'horizontal',
          [
            box(
              'vertical',
              [
                t(date.day, {
                  size: 'xxl',
                  weight: 'bold',
                  color: SALLY_COLORS.forest,
                  align: 'center',
                }),
                t(date.month, { size: 'xs', color: SALLY_COLORS.emerald, align: 'center' }),
              ],
              {
                backgroundColor: SALLY_COLORS.mintSoft,
                cornerRadius: '12px',
                paddingAll: '8px',
                width: '64px',
                flex: 0,
              },
            ),
            box('vertical', details, { spacing: 'xs', flex: 1 }),
          ],
          { spacing: 'md' },
        ),
      );
      break;
    case 'morning':
      body.push(
        t(timeText, { size: '3xl', weight: 'bold', color: c.accent }),
        box('vertical', details, { spacing: 'xs' }),
      );
      break;
    case 'countdown':
    case 'urgent':
      body.push(
        box(
          'vertical',
          [
            t(describeTimeUntilThai(i.start, i.now), {
              size: 'xl',
              weight: 'bold',
              color: i.template === 'urgent' ? SALLY_COLORS.urgent : SALLY_COLORS.forest,
              align: 'center',
            }),
          ],
          {
            backgroundColor:
              i.template === 'urgent' ? SALLY_COLORS.urgentSoft : SALLY_COLORS.mintSoft,
            cornerRadius: '20px',
            paddingAll: '10px',
          },
        ),
        box('vertical', details, { spacing: 'xs' }),
      );
      break;
    case 'at-time':
      body.push(
        box(
          'vertical',
          [
            t('ได้เวลาแล้ว', {
              size: 'xl',
              weight: 'bold',
              color: SALLY_COLORS.white,
              align: 'center',
            }),
          ],
          { backgroundColor: SALLY_COLORS.emerald, cornerRadius: '12px', paddingAll: '12px' },
        ),
        box('vertical', details, { spacing: 'xs' }),
      );
      break;
    case 'bill-due':
      if (isBill)
        body.push(
          t(i.amount ? formatMoneyThai(i.amount) : 'ไม่ระบุจำนวนเงิน', {
            size: 'xxl',
            weight: 'bold',
            color: SALLY_COLORS.forest,
          }),
        );
      body.push(box('vertical', details, { spacing: 'xs' }));
      break;
    case 'changed':
      if (i.previous && !minimal)
        body.push(
          t(
            `เดิม ${formatThaiLocalDate(i.previous.localDate).short} · ${
              i.previous.allDay ? 'ทั้งวัน' : formatThaiTime(i.previous.start, i.timeZone)
            }`,
            { size: 'xs', color: SALLY_COLORS.faint, decoration: 'line-through' },
          ),
        );
      body.push(box('vertical', details, { spacing: 'xs' }));
      break;
    case 'cancelled':
      body.push(box('vertical', details, { spacing: 'xs' }));
      break;
  }

  const buttonLabel = isBill ? 'ดูบิลและบันทึกการชำระ' : minimal ? 'เปิด FLOW' : 'ดูรายละเอียดใน FLOW';
  const footer = box(
    'vertical',
    [
      {
        type: 'button',
        style: 'primary',
        height: 'sm',
        color: i.template === 'urgent' ? SALLY_COLORS.urgent : SALLY_COLORS.emerald,
        action: { type: 'uri', label: buttonLabel.slice(0, 40), uri: i.detailUri },
      },
      ...(minimal
        ? [
            t('รายละเอียดดูได้เฉพาะผู้มีสิทธิ์ใน FLOW', {
              size: 'xxs',
              color: SALLY_COLORS.faint,
              align: 'center',
            }),
          ]
        : []),
    ],
    { spacing: 'sm' },
  );

  const altLead = c.header.replace(/ · /g, ' ');
  const alt = minimal
    ? `[FLOW] ${isBill ? 'แจ้งเตือนรายการ' : altLead} ${date.short} ${i.allDay ? '' : timeText}`
    : `[FLOW] ${c.sally} ${title} · ${isBill ? `ครบกำหนด ${date.short}${i.amount ? ` · ${formatMoneyThai(i.amount)}` : ''}` : `${date.short} ${timeText}`}`;

  return {
    type: 'flex' as const,
    altText: clampAlt(alt),
    contents: {
      type: 'bubble' as const,
      size: 'mega' as const,
      header: header(c, i.assetBaseUrl),
      body: box('vertical', body, { spacing: 'md', paddingAll: '16px' }),
      footer,
      styles: { footer: { separator: true } },
    },
  };
}
