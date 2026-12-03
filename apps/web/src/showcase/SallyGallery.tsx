/**
 * /dev/sally-gallery — DEVELOPMENT ONLY (FLOW_SALLY_GALLERY_DEV_ONLY).
 * Loaded lazily and only when import.meta.env.DEV or MODE === 'showcase', so it is excluded from
 * production bundles (verified by scripts/check-showcase-excluded.mjs).
 *
 * Every Sally notification category and edge case, built by the REAL production code path:
 * selectReminderTemplate (template choice from the rule and actual timing) → buildSallyMessage
 * → validateSallyMessage. Synthetic data only; nothing is sent. Rendering is a SIMULATION of the
 * LINE client (device fonts and metrics differ) — see SallyFlexView.
 *
 * Query: ?theme=dark · ?w=260 (small screen) · ?only=<id> · ?ids=<id>,<id>
 *        ?set=compare (EP03 production design → current) ·
 *        ?set=compare&base=premium (premium v1, candidate 4f21ae9 → refined)
 */
import {
  buildSallyMessage,
  type SallyMessageInput,
  selectReminderTemplate,
  type TemplateSelectionInput,
  validateSallyMessage,
  zonedLocalToUtc,
} from '@flow/shared';
import { SallyFlexView } from '../components/SallyFlexView';
import { buildLegacySallyMessage } from './legacy-sally-flex';
import { buildPremiumV1SallyMessage } from './premium-v1/sally-flex';

const TZ = 'Asia/Bangkok';
const ASSETS = 'https://flow.pdabliss.com';
const LIFF = 'https://liff.line.me/2012804685-QPWPdFGL';
const at = (date: string, time: string) => zonedLocalToUtc(date, time, TZ);
const minutesBefore = (d: Date, m: number) => new Date(d.getTime() - m * 60_000);

interface Scenario {
  id: string;
  label: string;
  rule: Pick<TemplateSelectionInput, 'ruleKind' | 'offsetMinutes' | 'dayOffset' | 'localTime'>;
  input: Omit<SallyMessageInput, 'template' | 'now' | 'detailUri'> & { id?: string };
  fireAt: Date;
  /** private chat + FULL → appointment page; group or privacy-safe → /today (engine rule). */
  path?: string;
}

const D = '2026-12-04';
const meeting = at(D, '10:00');
const evening = at(D, '18:40');
const base = {
  policy: 'FULL' as const,
  kind: 'EVENT' as const,
  category: 'business',
  title: 'ประชุมสรุปงานโครงการ PDA BLISS',
  allDay: false,
  localDate: D,
  start: meeting,
  timeZone: TZ,
  location: 'ห้องประชุม Emerald ชั้น 12',
  workspaceLabel: null,
  amount: null,
  assetBaseUrl: ASSETS,
};

const SCENARIOS: Scenario[] = [
  {
    id: 'previous-day',
    label: 'แจ้งล่วงหน้า — 1 วันก่อน 18:00',
    rule: { ruleKind: 'CALENDAR', offsetMinutes: null, dayOffset: -1, localTime: '18:00' },
    input: { ...base, dayOffset: -1 },
    fireAt: at('2026-12-03', '18:00'),
  },
  {
    id: 'morning',
    label: 'เช้าวันนัด — 06:00',
    rule: { ruleKind: 'CALENDAR', offsetMinutes: null, dayOffset: 0, localTime: '06:00' },
    input: { ...base, dayOffset: 0 },
    fireAt: at(D, '06:00'),
  },
  {
    id: 'today',
    label: 'วันนัด ช่วงบ่าย — 13:00 (นัด 18:40)',
    rule: { ruleKind: 'CALENDAR', offsetMinutes: null, dayOffset: 0, localTime: '13:00' },
    input: { ...base, start: evening, title: 'ทานข้าวเย็นกับลูกค้า', dayOffset: 0 },
    fireAt: at(D, '13:00'),
  },
  {
    id: 'countdown',
    label: 'ก่อนนัด 1 ชั่วโมง',
    rule: { ruleKind: 'RELATIVE', offsetMinutes: 60, dayOffset: null, localTime: null },
    input: { ...base },
    fireAt: minutesBefore(meeting, 60),
  },
  {
    id: 'approaching',
    label: 'ก่อนนัด 10 นาที',
    rule: { ruleKind: 'RELATIVE', offsetMinutes: 10, dayOffset: null, localTime: null },
    input: { ...base },
    fireAt: minutesBefore(meeting, 10),
  },
  {
    // The real test was a PRIVATE appointment in the owner's personal space: category
    // "ส่วนตัว", no workspace label (the engine never labels the personal space), no place.
    id: 'canary',
    label: 'กรณีทดสอบจริง 3 ธ.ค.: นัดส่วนตัว ตั้ง 18:30 สำหรับนัด 18:40',
    rule: { ruleKind: 'CALENDAR', offsetMinutes: null, dayOffset: 0, localTime: '18:30' },
    input: {
      ...base,
      category: 'personal',
      workspaceLabel: null,
      title: 'ทดสอบระบบแจ้งเตือน Sally',
      localDate: '2026-12-03',
      start: at('2026-12-03', '18:40'),
      location: null,
      dayOffset: 0,
    },
    fireAt: at('2026-12-03', '18:30'),
  },
  {
    id: 'urgent',
    label: 'ก่อนนัด 5 นาที',
    rule: { ruleKind: 'RELATIVE', offsetMinutes: 5, dayOffset: null, localTime: null },
    input: { ...base },
    fireAt: minutesBefore(meeting, 5),
  },
  {
    id: 'urgent-category',
    label: 'หมวด “ด่วน” ก่อน 30 นาที',
    rule: { ruleKind: 'RELATIVE', offsetMinutes: 30, dayOffset: null, localTime: null },
    input: { ...base, category: 'urgent', title: 'ส่งเอกสารประมูลก่อนเที่ยง' },
    fireAt: minutesBefore(meeting, 30),
  },
  {
    id: 'at-time',
    label: 'ตรงเวลานัด',
    rule: { ruleKind: 'RELATIVE', offsetMinutes: 0, dayOffset: null, localTime: null },
    input: { ...base },
    fireAt: meeting,
  },
  {
    id: 'bill',
    label: 'บิล — ครบกำหนดวันนี้ (มียอด)',
    rule: { ruleKind: 'CALENDAR', offsetMinutes: null, dayOffset: 0, localTime: '09:00' },
    input: {
      ...base,
      kind: 'BILL',
      category: 'business',
      title: 'ค่าบริการอินเทอร์เน็ตสำนักงาน',
      allDay: true,
      start: at(D, '09:00'),
      location: null,
      amount: '1290.00',
      dayOffset: 0,
    },
    fireAt: at(D, '09:00'),
  },
  {
    id: 'bill-tomorrow',
    label: 'บิล — พรุ่งนี้ครบกำหนด (ไม่ระบุยอด)',
    rule: { ruleKind: 'CALENDAR', offsetMinutes: null, dayOffset: -1, localTime: '18:00' },
    input: {
      ...base,
      kind: 'BILL',
      category: 'business',
      title: 'ค่าเช่าที่จอดรถ',
      allDay: true,
      start: at(D, '09:00'),
      location: null,
      dayOffset: -1,
    },
    fireAt: at('2026-12-03', '18:00'),
  },
  {
    id: 'bill-private',
    label: 'บิล — ปลายทางแบบไม่เปิดเผย (PRIVACY_SAFE)',
    rule: { ruleKind: 'CALENDAR', offsetMinutes: null, dayOffset: 0, localTime: '09:00' },
    input: {
      ...base,
      policy: 'PRIVACY_SAFE',
      kind: 'BILL',
      category: 'business',
      title: 'ค่ารักษาพยาบาล',
      allDay: true,
      start: at(D, '09:00'),
      amount: '8500.00',
      dayOffset: 0,
    },
    fireAt: at(D, '09:00'),
    path: '/today',
  },
  {
    id: 'group',
    label: 'กลุ่ม — นัดที่แชร์ในกลุ่ม (ตัวอย่าง ไม่ได้เปิดส่งจริง)',
    rule: { ruleKind: 'RELATIVE', offsetMinutes: 30, dayOffset: null, localTime: null },
    input: {
      ...base,
      title: 'ประชุมทีมขายประจำสัปดาห์',
      workspaceLabel: 'ทีมขายภาคเหนือ',
      audience: 'group',
    },
    fireAt: minutesBefore(meeting, 30),
    path: '/today',
  },
  {
    id: 'group-private',
    label: 'กลุ่ม — นัดส่วนตัวแบบไม่เปิดเผย',
    rule: { ruleKind: 'RELATIVE', offsetMinutes: 60, dayOffset: null, localTime: null },
    input: {
      ...base,
      policy: 'PRIVACY_SAFE',
      title: 'พบแพทย์ (ส่วนตัว)',
      workspaceLabel: 'ครอบครัว',
      audience: 'group',
    },
    fireAt: minutesBefore(meeting, 60),
    path: '/today',
  },
  {
    id: 'changed',
    label: 'นัดเปลี่ยนเวลา (มีในระบบ ไม่ส่งอัตโนมัติ)',
    rule: { ruleKind: 'RELATIVE', offsetMinutes: 60, dayOffset: null, localTime: null },
    input: { ...base, previous: { localDate: D, start: at(D, '09:00'), allDay: false } },
    fireAt: minutesBefore(meeting, 60),
  },
  {
    id: 'cancelled',
    label: 'ยกเลิกนัด (มีในระบบ ไม่ส่งอัตโนมัติ)',
    rule: { ruleKind: 'RELATIVE', offsetMinutes: 60, dayOffset: null, localTime: null },
    input: { ...base },
    fireAt: minutesBefore(meeting, 60),
  },
  {
    id: 'long-title',
    label: 'ชื่อยาวมาก ไทย/อังกฤษ/อีโมจิ + สถานที่ยาว',
    rule: { ruleKind: 'RELATIVE', offsetMinutes: 120, dayOffset: null, localTime: null },
    input: {
      ...base,
      title:
        'Quarterly Business Review กับพาร์ทเนอร์ญี่ปุ่น 🇯🇵 เตรียมสไลด์ งบประมาณ และสัญญาฉบับแก้ไขครั้งที่ 3 ให้ครบก่อนเข้าประชุม',
      location: 'อาคาร Emerald Tower ห้อง Grand Ballroom B ชั้น 32 ถนนสุขุมวิท',
      workspaceLabel: 'PDA BLISS Holding',
    },
    fireAt: minutesBefore(meeting, 120),
  },
  {
    id: 'all-day',
    label: 'นัดทั้งวัน — เช้าวันนัด',
    rule: { ruleKind: 'CALENDAR', offsetMinutes: null, dayOffset: 0, localTime: '07:00' },
    input: {
      ...base,
      title: 'งานสัมมนาประจำปี',
      allDay: true,
      start: at(D, '07:00'),
      location: null,
      dayOffset: 0,
    },
    fireAt: at(D, '07:00'),
  },
  {
    id: 'minimal',
    label: 'ข้อมูลน้อยที่สุด: ไม่มีสถานที่ ไม่มีกลุ่ม ไม่มีรูป',
    rule: { ruleKind: 'RELATIVE', offsetMinutes: 60, dayOffset: null, localTime: null },
    input: { ...base, title: 'โทรหาคุณแม่', location: null, assetBaseUrl: null },
    fireAt: minutesBefore(meeting, 60),
  },
  {
    id: 'private-safe',
    label: 'ปลายทางแบบไม่เปิดเผยรายละเอียด (PRIVACY_SAFE)',
    rule: { ruleKind: 'RELATIVE', offsetMinutes: 60, dayOffset: null, localTime: null },
    input: { ...base, policy: 'PRIVACY_SAFE', title: 'ตรวจสุขภาพประจำปี' },
    fireAt: minutesBefore(meeting, 60),
    path: '/today',
  },
];

function build(s: Scenario) {
  const forced = s.id === 'changed' ? 'changed' : s.id === 'cancelled' ? 'cancelled' : null;
  const template =
    forced ??
    selectReminderTemplate({
      kind: s.input.kind,
      category: s.input.policy === 'PRIVACY_SAFE' ? 'business' : s.input.category,
      ...s.rule,
      allDay: s.input.allDay,
      start: s.input.allDay ? null : s.input.start,
      fireAt: s.fireAt,
    });
  const detailUri = `${LIFF}${s.path ?? '/appointments/3f2c9a7e-1b4d-4c8e-9a51-6d0e2b7f8c11'}`;
  const message = buildSallyMessage({ ...s.input, template, now: s.fireAt, detailUri });
  const issues = validateSallyMessage(message);
  const bytes = new TextEncoder().encode(JSON.stringify(message)).length;
  return { template, detailUri, message, issues, bytes };
}

function premiumV1(s: Scenario, template: ReturnType<typeof build>['template']) {
  return buildPremiumV1SallyMessage({
    ...s.input,
    template,
    now: s.fireAt,
    detailUri: `${LIFF}${s.path ?? '/appointments/3f2c9a7e-1b4d-4c8e-9a51-6d0e2b7f8c11'}`,
  });
}

function legacy(s: Scenario) {
  // EP03 rule: every same-day calendar reminder was "morning"; ≤ 15 min relative was "urgent".
  const t =
    s.rule.ruleKind === 'CALENDAR'
      ? (s.rule.dayOffset ?? 0) <= -1
        ? 'previous-day'
        : 'morning'
      : (s.rule.offsetMinutes ?? 0) === 0
        ? 'at-time'
        : (s.rule.offsetMinutes ?? 0) <= 15
          ? 'urgent'
          : 'countdown';
  return buildLegacySallyMessage({
    ...s.input,
    template: s.input.kind === 'BILL' ? 'bill-due' : t,
    now: s.fireAt,
    detailUri: `${LIFF}/today`,
    // Production sent the EP03 design without images (no asset origin was configured).
    assetBaseUrl: null,
  });
}

export default function SallyGallery() {
  const q = new URLSearchParams(window.location.search);
  const dark = q.get('theme') === 'dark';
  const width = Number(q.get('w') ?? 300);
  const only = q.get('only');
  const compare = q.get('set') === 'compare';
  const premium = q.get('base') === 'premium';
  const ids =
    q.get('ids')?.split(',') ??
    (compare
      ? premium
        ? ['canary', 'previous-day', 'morning', 'urgent', 'bill', 'group']
        : ['canary', 'morning', 'approaching', 'bill']
      : null);
  const list = SCENARIOS.filter((s) => (!only || s.id === only) && (!ids || ids.includes(s.id)));
  const chat = dark ? '#121417' : '#8FA9C4';
  const ink = dark ? '#E8ECEA' : '#0B211C';
  return (
    <main
      data-marker="FLOW_SALLY_GALLERY_DEV_ONLY"
      style={{ background: chat, minHeight: '100vh', padding: 24, color: ink }}
    >
      <h1 style={{ margin: '0 0 4px', fontSize: 22 }}>
        Sally · LINE Flex{' '}
        {compare ? (premium ? 'premium v1 → refined' : 'before / after') : 'gallery'}
      </h1>
      <p style={{ margin: '0 0 20px', fontSize: 13, opacity: 0.85 }}>
        Simulated rendering of the exact payloads (synthetic data, nothing sent). LINE uses the
        device font, so wrapping can differ slightly. Chat background: {dark ? 'dark' : 'light'} ·
        bubble width {width}px.
      </p>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: compare
            ? `repeat(2, ${width + 24}px)`
            : `repeat(auto-fill, ${width + 24}px)`,
          gap: 24,
          alignItems: 'start',
        }}
      >
        {list.flatMap((s) => {
          const r = build(s);
          const card = (title: string, message: unknown, meta: string) => (
            <section key={`${s.id}-${title}`} data-id={s.id} style={{ width: width + 24 }}>
              <h2 style={{ fontSize: 13, margin: '0 0 6px', fontWeight: 700 }}>{title}</h2>
              <p style={{ fontSize: 11, margin: '0 0 8px', opacity: 0.8 }}>{meta}</p>
              <div style={{ width }}>
                <SallyFlexView message={message} />
              </div>
            </section>
          );
          const v1 = premium ? premiumV1(s, r.template) : null;
          return compare
            ? [
                v1
                  ? card(
                      `Premium v1 · ${s.label}`,
                      v1,
                      `candidate 4f21ae9 · ${new TextEncoder().encode(JSON.stringify(v1)).length} bytes`,
                    )
                  : card(
                      `ก่อน · ${s.label}`,
                      legacy(s),
                      'EP03 design as sent in production (no images)',
                    ),
                card(
                  `${premium ? 'Refined' : 'หลัง'} · ${s.label}`,
                  r.message,
                  `template ${r.template} · ${r.bytes} bytes`,
                ),
              ]
            : [
                card(
                  s.label,
                  r.message,
                  `template ${r.template} · ${r.bytes} bytes · ${
                    r.issues.length ? `INVALID: ${r.issues.join('; ')}` : 'valid'
                  } · ${r.detailUri.replace(LIFF, 'LIFF')}`,
                ),
              ];
        })}
      </div>
    </main>
  );
}
