/**
 * EP03 owner notification control (/admin/notifications …). Everything here is real:
 *  - Pause / resume / emergency stop are persisted on the server, audited, require a recent
 *    LINE login and are enforced by the worker before every claim and right before each push.
 *  - Delivery history and the dry-run plan are redacted by the server (no titles, amounts or
 *    recipients for items the owner cannot already see; times rounded to the hour).
 *  - "LINE accepted" means the LINE platform accepted the request — not that it was read.
 */
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  buildSallyMessage,
  DELIVERY_REASON_LABEL_TH,
  DELIVERY_STATUS_LABEL_TH,
  DELIVERY_STATUS_GROUP_LABEL_TH,
  DELIVERY_STATUSES,
  type CohortDto,
  type DeliveryItemDto,
  type MonitorLevelDto,
  type DeliveryStatus,
  type NotificationOverviewDto,
  type SallyTemplateId,
  SALLY_TEMPLATE_IDS,
} from '@flow/shared';
import { Lock, RefreshCw, Siren } from '../../components/icons';
import { SallyFlexView } from '../../components/SallyFlexView';
import { Button, Notice } from '../../components/ui';
import { errorText, KIND_TEXT, useApp, useLoad } from '../core';
import { fireText, REMINDER_STATUS_TEXT } from '../extras';
import { Confirm, Field } from '../ui';
import { AdminPage, ErrorBox, useSensitive } from './AdminCenter';

export const reasonText = (r: string | null) =>
  r ? (DELIVERY_REASON_LABEL_TH[r as keyof typeof DELIVERY_REASON_LABEL_TH] ?? r) : '';

const ENGINE_TEXT = {
  running: 'worker ทำงานอยู่',
  stale: 'worker ไม่ส่งสัญญาณเกิน 90 วินาที',
  'not-running': 'worker ไม่ได้ทำงาน — ไม่มีการส่งแจ้งเตือน',
} as const;
const MODE_TEXT = {
  DISABLED: 'ปิดการส่ง (DISABLED) — ไม่ส่งออกเลย',
  DRY_RUN: 'ทดลองคำนวณ (DRY_RUN) — ไม่ส่งจริง',
  LIVE_TEST: 'ทดสอบส่งจริงแบบจำกัด (LIVE_TEST)',
  PRODUCTION: 'ใช้งานจริง (PRODUCTION) · รออนุมัติเปิดใช้งาน',
  unknown: 'ไม่ทราบ (ไม่มี worker ทำงาน)',
} as const;
const CONTROL_TEXT = {
  RUNNING: 'ส่งได้ตามปกติ',
  PAUSED: 'หยุดชั่วคราว',
  EMERGENCY_STOP: 'หยุดฉุกเฉิน',
} as const;
export const TEMPLATE_TEXT: Record<SallyTemplateId, string> = {
  'previous-day': 'แจ้งล่วงหน้า (วันก่อนนัด)',
  morning: 'เช้าวันนัด',
  countdown: 'นับถอยหลังก่อนนัด (เกิน 30 นาที)',
  approaching: 'ใกล้ถึงเวลานัด (ไม่เกิน 30 นาที)',
  'at-time': 'ถึงเวลานัด',
  urgent: 'ด่วน / ใกล้ถึงเวลามาก (ไม่เกิน 5 นาที)',
  'bill-due': 'ครบกำหนดชำระบิล',
  changed: 'นัดมีการเปลี่ยนแปลง (ไม่ส่งอัตโนมัติ)',
  cancelled: 'ยกเลิกนัด (ไม่ส่งอัตโนมัติ)',
};

type Action = 'pause' | 'resume' | 'emergency-stop';

function ControlPanel({ d, onChanged }: { d: NotificationOverviewDto; onChanged: () => void }) {
  const { api, toast } = useApp();
  const { run: sensitive, dialog } = useSensitive();
  const [open, setOpen] = useState<Action | null>(null);
  const [reason, setReason] = useState('');
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const state = d.control.state;
  const submit = async () => {
    if (!open) return;
    const normalized = normalizeControlReason(reason);
    if (normalized === null) {
      setError('กรุณาระบุเหตุผล 3–200 ตัวอักษร');
      return;
    }
    if (open === 'resume' && state === 'EMERGENCY_STOP' && !reviewed) {
      setError('กรุณายืนยันว่าตรวจสอบสาเหตุของการหยุดฉุกเฉินแล้ว');
      return;
    }
    const write = async () => {
      setBusy(true);
      setError(null);
      try {
        await api.notificationControl({
          action: open,
          reason: normalized,
          ...(open === 'resume' && state === 'EMERGENCY_STOP' ? { reviewed } : {}),
          expectedVersion: d.control.version,
        });
        toast(
          open === 'pause' ? 'หยุดการส่งชั่วคราวแล้ว' : open === 'resume' ? 'เริ่มส่งต่อแล้ว' : 'หยุดฉุกเฉินแล้ว',
        );
        setOpen(null);
        setReason('');
        setReviewed(false);
        onChanged();
      } finally {
        setBusy(false);
      }
    };
    try {
      await sensitive(async () => {
        try {
          await write();
        } catch (e) {
          setError(errorText(e));
          throw e;
        }
      });
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <section className="adm-card" aria-labelledby="ctl-title">
      <h2 className="adm-card__title" id="ctl-title">
        การควบคุมการส่ง
      </h2>
      <p className={`adm-ctl adm-ctl--${state.toLowerCase()}`} role="status">
        <span className="adm-ctl__state">{CONTROL_TEXT[state]}</span>
        {d.control.changedAt ? (
          <span className="f-hint">
            {' '}
            · เปลี่ยนเมื่อ {fireText(d.control.changedAt)}
            {d.control.changedBy ? ` โดย ${d.control.changedBy}` : ''}
            {d.control.reasonTh ? ` · เหตุผล: ${d.control.reasonTh}` : ''}
          </span>
        ) : null}
      </p>
      <div className="adm-ctl__actions">
        <Button disabled={state !== 'RUNNING'} onClick={() => setOpen('pause')}>
          หยุดชั่วคราว
        </Button>
        <Button variant="dark" disabled={state === 'RUNNING'} onClick={() => setOpen('resume')}>
          เริ่มส่งต่อ
        </Button>
        <Button
          variant="danger"
          icon={Siren}
          disabled={state === 'EMERGENCY_STOP'}
          onClick={() => setOpen('emergency-stop')}
        >
          หยุดฉุกเฉิน
        </Button>
      </div>
      <p className="adm-fine">
        บันทึกทันทีและ worker ตรวจก่อนรับงานทุกครั้ง และอีกครั้งก่อนส่งแต่ละข้อความ — ข้อความที่ส่งถึง LINE
        ไปแล้วเรียกคืนไม่ได้ · การเริ่มส่งต่อจะไม่ส่งย้อนหลัง: แจ้งเตือนที่เลยเวลาเกิน 10 นาทีถูกปิดเป็น “หมดเวลา” · มีผลกับ
        FLOW เท่านั้น
      </p>
      <Confirm
        open={open !== null}
        title={
          open === 'pause' ? 'หยุดการส่งชั่วคราว' : open === 'resume' ? 'เริ่มส่งแจ้งเตือนต่อ' : 'หยุดฉุกเฉิน'
        }
        danger={open === 'emergency-stop'}
        confirmLabel={open === 'emergency-stop' ? 'หยุดฉุกเฉินทันที' : 'ยืนยัน'}
        busy={busy}
        error={error}
        onClose={() => setOpen(null)}
        onConfirm={submit}
      >
        <Field label="เหตุผล (บันทึกในประวัติความปลอดภัย)" hint="กรอก 3–200 ตัวอักษร">
          <input
            className="f-input"
            maxLength={400}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            aria-required="true"
          />
        </Field>
        {open === 'resume' && state === 'EMERGENCY_STOP' ? (
          <label className="adm-check">
            <input
              type="checkbox"
              checked={reviewed}
              onChange={(e) => setReviewed(e.target.checked)}
            />{' '}
            ฉันตรวจสอบสาเหตุของการหยุดฉุกเฉินแล้ว และยืนยันให้เริ่มส่งใหม่
          </label>
        ) : null}
      </Confirm>
      {dialog}
    </section>
  );
}

const MONITOR_LEVEL_TEXT: Record<MonitorLevelDto, string> = {
  OK: 'ปกติ',
  INFO: 'ข้อมูล',
  WARNING: 'เตือน',
  CRITICAL: 'วิกฤต — หยุดส่งอัตโนมัติ',
  UNKNOWN: 'ไม่ทราบสถานะ',
};

/** EP05 (AUD-004): the scheduled FLOW monitor's latest checks and incidents (read-only). */
function MonitorPanel() {
  const { api } = useApp();
  const load = useLoad(() => api.monitorStatus(), 'adm-monitor');
  const m = load.data;
  const open = m?.incidents.filter((i) => i.status === 'OPEN') ?? [];
  return (
    <section className="adm-card" aria-labelledby="mon-title">
      <h2 className="adm-card__title" id="mon-title">
        การเฝ้าระวังระบบ (FLOW monitor)
      </h2>
      {!m ? (
        <p aria-busy={load.state === 'loading'}>
          {load.state === 'error' ? errorText(load.error) : 'กำลังโหลด…'}
        </p>
      ) : (
        <>
          <p role="status">
            <strong>{MONITOR_LEVEL_TEXT[m.level]}</strong>
            <span className="f-hint">
              {' '}
              · ตรวจล่าสุด {m.lastRunAt ? fireText(m.lastRunAt) : 'ยังไม่เคยตรวจ'}
            </span>
          </p>
          {m.stale ? (
            <Notice tone="caution">
              ตัวตรวจอัตโนมัติไม่ได้รายงานเกิน 20 นาที (หรือยังไม่ได้เปิดใช้) — สถานะด้านล่างอาจไม่เป็นปัจจุบัน
            </Notice>
          ) : null}
          {open.length ? (
            <ul className="adm-chips">
              {open.map((i) => (
                <li key={i.id} className="adm-chip">
                  <span>
                    {MONITOR_LEVEL_TEXT[i.level]} · {i.check}
                    {i.contained ? ' · หยุดฉุกเฉินแล้ว' : ''}
                  </span>
                  <span className="f-hint">{i.detail}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="f-hint">ไม่มีเหตุผิดปกติที่ยังเปิดอยู่</p>
          )}
          <details>
            <summary>ผลการตรวจทั้งหมด ({m.checks.length})</summary>
            <ul className="adm-fine">
              {m.checks.map((c) => (
                <li key={c.name}>
                  {MONITOR_LEVEL_TEXT[c.level]} · {c.name} — {c.detail}
                </li>
              ))}
            </ul>
          </details>
          <p className="adm-fine">
            เหตุวิกฤตจะหยุดการส่งฉุกเฉินให้อัตโนมัติ และจะไม่เริ่มส่งเองเมื่อหายแล้ว — ต้องตรวจสอบแล้วกด “เริ่มส่งต่อ”
            ด้านบน
          </p>
        </>
      )}
    </section>
  );
}

/** EP05 (AUD-003): owner-approved beta participants; nobody is added automatically. */
function BetaCohortPanel() {
  const { api, toast } = useApp();
  const { run: sensitive, dialog } = useSensitive();
  const load = useLoad(() => api.betaCohort(), 'adm-cohort');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState<CohortDto | null>(null);
  const c = shown ?? load.data;
  const change = async (action: 'add' | 'remove', userId: string) => {
    if (!c?.label) return;
    const label = c.label;
    setError(null);
    try {
      await sensitive(async () => {
        setBusy(userId);
        try {
          setShown(await api.changeBetaCohort({ action, label, userId }));
          toast(action === 'add' ? 'เพิ่มผู้ร่วมทดลองแล้ว' : 'นำออกจากผู้ร่วมทดลองแล้ว');
        } finally {
          setBusy(null);
        }
      });
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <section className="adm-card" aria-labelledby="cohort-title">
      <h2 className="adm-card__title" id="cohort-title">
        ผู้ร่วมทดลองที่รับแจ้งเตือนจริง (Internal beta)
      </h2>
      {!c ? (
        <p aria-busy={load.state === 'loading'}>
          {load.state === 'error' ? errorText(load.error) : 'กำลังโหลด…'}
        </p>
      ) : !c.label ? (
        <p className="f-hint">
          ยังไม่มีการอนุมัติส่งจริง (PRODUCTION) ทำงานอยู่ — เมื่อเริ่มแล้วจะเลือกผู้ร่วมทดลองได้ที่นี่
        </p>
      ) : (
        <>
          <p className="f-hint">
            การอนุมัติ <strong>{c.label}</strong> · {c.members.length}/{c.limit} คน ·
            ส่งเฉพาะแชตส่วนตัวของคนในรายชื่อนี้
          </p>
          {error ? <Notice tone="block">{error}</Notice> : null}
          <ul className="adm-chips">
            {c.members.map((m) => (
              <li key={m.userId} className="adm-chip">
                <span>
                  {m.displayName}
                  {m.privateChat ? '' : ' · ยังไม่มีแชตส่วนตัวกับ Sally'}
                </span>
                <Button busy={busy === m.userId} onClick={() => change('remove', m.userId)}>
                  นำออก
                </Button>
              </li>
            ))}
          </ul>
          {c.members.length < c.limit && c.candidates.length ? (
            <details>
              <summary>เพิ่มผู้ร่วมทดลอง (เลือกจากบัญชีที่อนุมัติแล้ว)</summary>
              <ul className="adm-chips">
                {c.candidates.map((u) => (
                  <li key={u.userId} className="adm-chip">
                    <span>
                      {u.displayName}
                      {u.privateChat ? '' : ' · ยังไม่มีแชตส่วนตัว'}
                    </span>
                    <Button busy={busy === u.userId} onClick={() => change('add', u.userId)}>
                      เพิ่ม
                    </Button>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          <p className="adm-fine">
            การอนุมัติเข้าใช้ FLOW ไม่ได้เพิ่มผู้ใช้เข้ารายชื่อนี้ · ไม่มีรายชื่อ = ไม่ส่ง ·
            ระบบตรวจรายชื่ออีกครั้งก่อนส่งทุกข้อความ · ทุกการเปลี่ยนแปลงถูกบันทึกในประวัติความปลอดภัย
          </p>
        </>
      )}
      {dialog}
    </section>
  );
}

export function NotificationsPage() {
  const { api } = useApp();
  const load = useLoad(() => api.notificationOverview(), 'adm-notif');
  const d = load.data;
  return (
    <AdminPage
      title="การแจ้งเตือน"
      intro="สถานะระบบส่ง คิวการส่ง และการควบคุมการส่งจริง — “LINE รับข้อความแล้ว” แปลว่า LINE รับคำขอส่ง ไม่ได้แปลว่าผู้รับอ่านแล้ว"
      actions={
        <Button icon={RefreshCw} onClick={load.reload} busy={load.state === 'loading' && !!d}>
          อ่านใหม่
        </Button>
      }
    >
      {load.state === 'error' && !d ? (
        <ErrorBox error={load.error} onRetry={load.reload} />
      ) : !d ? (
        <p aria-busy="true">กำลังโหลด…</p>
      ) : (
        <>
          <div className="adm-grid-4">
            <section className="adm-card adm-stat">
              <p className="adm-stat__label">Worker</p>
              <p className="adm-stat__value">{ENGINE_TEXT[d.engine]}</p>
              <p className="f-hint">
                {d.worker.lastBeatAt
                  ? `สัญญาณล่าสุด ${fireText(d.worker.lastBeatAt)}`
                  : 'ยังไม่เคยมีสัญญาณ'}
              </p>
            </section>
            <section className="adm-card adm-stat">
              <p className="adm-stat__label">โหมดการส่ง</p>
              <p className="adm-stat__value">{MODE_TEXT[d.outboundMode]}</p>
              {d.worker.liveTest ? (
                <p className="f-hint f-num">
                  เพดาน {d.worker.liveTest.used}/{d.worker.liveTest.cap} ข้อความ · ถึง{' '}
                  {d.worker.liveTest.until ? fireText(d.worker.liveTest.until) : '—'}
                </p>
              ) : null}
            </section>
            <section className="adm-card adm-stat">
              <p className="adm-stat__label">ถึงเวลาส่งแล้ว (รอในคิว)</p>
              <p className="adm-stat__value f-num">{d.dueNow}</p>
              <p className="f-hint">
                {d.oldestDueAgeSeconds !== null
                  ? `รอนานสุด ${Math.round(d.oldestDueAgeSeconds / 60)} นาที`
                  : 'ไม่มีงานค้าง'}
              </p>
            </section>
            <section className="adm-card adm-stat">
              <p className="adm-stat__label">เวลาแจ้งเตือนใน 7 วัน</p>
              <p className="adm-stat__value f-num">{d.next7Days}</p>
              <p className="f-hint">คำนวณจากนัดหมาย (ยังไม่ใช่งานส่ง)</p>
            </section>
          </div>
          <ControlPanel d={d} onChanged={load.reload} />
          <MonitorPanel />
          <BetaCohortPanel />
          <section className="adm-card">
            <h2 className="adm-card__title">คิวการส่ง (งานส่งต่อปลายทาง)</h2>
            <ul className="adm-chips">
              {DELIVERY_STATUSES.map((s) => (
                <li key={s}>
                  <Link className="adm-chip" to={`/admin/notifications/deliveries?status=${s}`}>
                    <span>{DELIVERY_STATUS_LABEL_TH[s]}</span>
                    <span className="f-num">{d.queue[s] ?? 0}</span>
                  </Link>
                </li>
              ))}
            </ul>
            <p className="adm-fine">
              นับเป็นงานส่ง 1 งานต่อ 1 เวลาแจ้งเตือนต่อ 1 ปลายทาง — ไม่ใช่จำนวนข้อความที่ LINE นับโควตา (กลุ่ม LINE
              นับตามจำนวนสมาชิก)
            </p>
            <div className="adm-links">
              <Link className="f-btn" to="/admin/notifications/deliveries">
                ประวัติการส่ง
              </Link>
              <Link className="f-btn" to="/admin/notifications/plan">
                ทดลองคำนวณ (dry run)
              </Link>
              <Link className="f-btn" to="/admin/notifications/templates">
                ตัวอย่างข้อความ Sally
              </Link>
            </div>
          </section>
          <section className="adm-card">
            <h2 className="adm-card__title">เวลาแจ้งเตือนที่คำนวณไว้ (ตั้งแต่ตอนนี้)</h2>
            <ul className="adm-chips">
              {(
                ['SCHEDULED', 'PAST', 'SUPPRESSED', 'DUPLICATE', 'DISABLED', 'CANCELLED'] as const
              ).map((s) => (
                <li key={s}>
                  <Link className="adm-chip" to={`/admin/activity?status=${s}`}>
                    <span>{REMINDER_STATUS_TEXT[s]}</span>
                    <span className="f-num">{d.calculated[s] ?? 0}</span>
                  </Link>
                </li>
              ))}
            </ul>
            {d.control.quarantineBefore ? (
              <p className="adm-fine">
                ข้อมูลทดสอบที่สร้างก่อน {fireText(d.control.quarantineBefore)} ถูกกักไว้และไม่ถูกส่ง
              </p>
            ) : null}
          </section>
        </>
      )}
    </AdminPage>
  );
}

function DeliveryRowView({ i }: { i: DeliveryItemDto }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <tr className={i.redacted ? 'adm-row--redacted' : undefined}>
        <td className="f-num">
          {fireText(i.fireAt)}
          {i.precision === 'hour' ? <span className="f-hint"> (รายชั่วโมง)</span> : null}
        </td>
        <td>
          {i.redacted ? (
            <span className="adm-redacted">
              <Lock aria-hidden /> จำกัดสิทธิ์
            </span>
          ) : (
            <>
              <span className="f-name">{i.title}</span>
              {i.itemKind === 'BILL' ? <span className="tag">บิล</span> : null}
            </>
          )}
          <span className="f-hint">
            {' '}
            · {i.workspace.name} ({KIND_TEXT[i.workspace.kind]})
          </span>
        </td>
        <td>
          {i.destinationKind === 'GROUP'
            ? `กลุ่ม LINE${i.destinationLabel ? ` · ${i.destinationLabel}` : ''}`
            : 'แชตส่วนตัว'}
        </td>
        <td>
          <span className={`tag adm-dst adm-dst--${i.status.toLowerCase()}`}>
            {DELIVERY_STATUS_LABEL_TH[i.status]}
          </span>
          {i.reason ? <span className="f-hint"> {reasonText(i.reason)}</span> : null}
        </td>
        <td className="f-num">{i.attempts}</td>
        <td>
          <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? 'ซ่อน' : 'รายละเอียด'}
          </Button>
        </td>
      </tr>
      {open ? (
        <tr className="adm-row--detail">
          <td colSpan={6}>
            <dl className="adm-dl">
              <dt>รูปแบบข้อความ</dt>
              <dd>{i.templateId ? TEMPLATE_TEXT[i.templateId] : '—'}</dd>
              <dt>โหมด</dt>
              <dd>{i.mode ?? '—'}</dd>
              <dt>ประมาณการข้อความที่นับโควตา</dt>
              <dd className="f-num">{i.estimatedCost ?? '—'}</dd>
              <dt>HTTP จาก LINE</dt>
              <dd className="f-num">{i.httpStatus ?? '—'}</dd>
              <dt>ลองส่งครั้งแรก</dt>
              <dd className="f-num">{i.firstAttemptAt ? fireText(i.firstAttemptAt) : '—'}</dd>
              <dt>LINE รับข้อความ</dt>
              <dd className="f-num">{i.acceptedAt ? fireText(i.acceptedAt) : '—'}</dd>
              <dt>ปิดงาน</dt>
              <dd className="f-num">{i.completedAt ? fireText(i.completedAt) : '—'}</dd>
              <dt>รหัสสาเหตุ</dt>
              <dd>{i.reason ?? '—'}</dd>
            </dl>
          </td>
        </tr>
      ) : null}
    </>
  );
}

function withParam(p: URLSearchParams, k: string, v: string) {
  const n = new URLSearchParams(p);
  if (v) n.set(k, v);
  else n.delete(k);
  if (k !== 'offset') n.delete('offset');
  return n;
}

export function DeliveriesPage() {
  const { api } = useApp();
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? '';
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const offset = Number(params.get('offset') ?? 0) || 0;
  const load = useLoad(
    () => api.deliveries({ status, from, to, offset }),
    `adm-deliveries|${status}|${from}|${to}|${offset}`,
  );
  const d = load.data;
  return (
    <AdminPage
      title="ประวัติการส่งแจ้งเตือน"
      intro="งานส่งของรายการที่คุณมีสิทธิ์ดู พร้อมสถานะ จำนวนครั้งที่ลอง และสาเหตุที่ไม่ได้ส่ง"
      actions={
        <Link className="f-btn" to="/admin/notifications">
          กลับไปหน้าการแจ้งเตือน
        </Link>
      }
    >
      <div className="adm-filters">
        <label className="adm-filter">
          <span className="f-label">สถานะ</span>
          <select
            className="f-select"
            value={status}
            onChange={(e) => setParams(withParam(params, 'status', e.target.value))}
          >
            <option value="">ทั้งหมด</option>
            {Object.entries(DELIVERY_STATUS_GROUP_LABEL_TH).map(([group, label]) => (
              <option key={group} value={group}>
                {label}
              </option>
            ))}
            {DELIVERY_STATUSES.map((s: DeliveryStatus) => (
              <option key={s} value={s}>
                {DELIVERY_STATUS_LABEL_TH[s]}
              </option>
            ))}
          </select>
        </label>
        <label className="adm-filter">
          <span className="f-label">ตั้งแต่</span>
          <input
            className="f-input"
            type="date"
            value={from}
            onChange={(e) => setParams(withParam(params, 'from', e.target.value))}
          />
        </label>
        <label className="adm-filter">
          <span className="f-label">ถึง</span>
          <input
            className="f-input"
            type="date"
            value={to}
            min={from || undefined}
            onChange={(e) => setParams(withParam(params, 'to', e.target.value))}
          />
        </label>
      </div>
      {load.state === 'error' && !d ? (
        <ErrorBox error={load.error} onRetry={load.reload} />
      ) : !d ? (
        <p aria-busy="true">กำลังโหลด…</p>
      ) : (
        <>
          <ul className="adm-chips" aria-label="สรุปตามสถานะ">
            {DELIVERY_STATUSES.filter((s) => d.totals[s]).map((s) => (
              <li key={s}>
                <button
                  type="button"
                  className="adm-chip"
                  aria-pressed={status === s}
                  onClick={() => setParams(withParam(params, 'status', status === s ? '' : s))}
                >
                  <span>{DELIVERY_STATUS_LABEL_TH[s]}</span>
                  <span className="f-num">{d.totals[s]}</span>
                </button>
              </li>
            ))}
          </ul>
          {d.items.length === 0 ? (
            <p className="adm-empty">ไม่มีงานส่งตามเงื่อนไข</p>
          ) : (
            <div className="adm-table-wrap">
              <table className="adm-table">
                <caption className="sr-only">ประวัติการส่ง</caption>
                <thead>
                  <tr>
                    <th scope="col">เวลาแจ้งเตือน</th>
                    <th scope="col">รายการ</th>
                    <th scope="col">ปลายทาง</th>
                    <th scope="col">สถานะ</th>
                    <th scope="col">ครั้งที่ลอง</th>
                    <th scope="col">
                      <span className="sr-only">รายละเอียด</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {d.items.map((i) => (
                    <DeliveryRowView key={i.id} i={i} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="adm-pager">
            <Button
              size="sm"
              disabled={offset === 0}
              onClick={() =>
                setParams(withParam(params, 'offset', String(Math.max(0, offset - 50))))
              }
            >
              ก่อนหน้า
            </Button>
            <Button
              size="sm"
              disabled={!d.hasMore}
              onClick={() => setParams(withParam(params, 'offset', String(offset + 50)))}
            >
              ถัดไป
            </Button>
          </div>
        </>
      )}
    </AdminPage>
  );
}

export function PlanPage() {
  const { api } = useApp();
  const [hours, setHours] = useState(24);
  const load = useLoad(() => api.notificationPlan(hours), `adm-plan|${hours}`);
  const d = load.data;
  return (
    <AdminPage
      title="ทดลองคำนวณการส่ง (dry run)"
      intro="ประเมินว่าแจ้งเตือนใดจะส่งได้ในช่วงเวลาข้างหน้าด้วยเงื่อนไขเดียวกับตอนส่งจริง — ไม่ส่งข้อความ ไม่จองโควตา และไม่เปลี่ยนข้อมูลใด ๆ"
      actions={
        <label className="adm-filter">
          <span className="f-label">ช่วงเวลา</span>
          <select
            className="f-select"
            value={hours}
            onChange={(e) => setHours(Number(e.target.value))}
          >
            {[6, 24, 48, 72].map((h) => (
              <option key={h} value={h}>
                {h} ชั่วโมงข้างหน้า
              </option>
            ))}
          </select>
        </label>
      }
    >
      {load.state === 'error' && !d ? (
        <ErrorBox error={load.error} onRetry={load.reload} />
      ) : !d ? (
        <p aria-busy="true">กำลังคำนวณ…</p>
      ) : (
        <>
          <div className="adm-grid-4">
            <section className="adm-card adm-stat">
              <p className="adm-stat__label">จะส่งได้</p>
              <p className="adm-stat__value f-num">{d.eligible}</p>
            </section>
            <section className="adm-card adm-stat">
              <p className="adm-stat__label">ข้อความที่นับโควตา (ประมาณ)</p>
              <p className="adm-stat__value f-num">{d.estimatedCost}</p>
              {d.unknownCost ? (
                <p className="f-hint">ไม่ทราบจำนวนสมาชิก {d.unknownCost} งาน</p>
              ) : null}
            </section>
            <section className="adm-card adm-stat">
              <p className="adm-stat__label">จะไม่ส่ง</p>
              <p className="adm-stat__value f-num">
                {Object.values(d.byReason).reduce((a, b) => a + b, 0)}
              </p>
              <p className="f-hint">
                {Object.entries(d.byReason)
                  .map(([r, n]) => `${reasonText(r)} ${n}`)
                  .join(' · ') || '—'}
              </p>
            </section>
          </div>
          <Notice tone="info">
            ผลนี้ไม่รวมโหมดการส่ง รายชื่อทดสอบ และโควตา ณ เวลาส่งจริง ซึ่ง worker ตรวจซ้ำทุกครั้งก่อนส่ง
          </Notice>
          {d.items.length ? (
            <div className="adm-table-wrap">
              <table className="adm-table">
                <caption className="sr-only">แผนการส่ง</caption>
                <thead>
                  <tr>
                    <th scope="col">เวลา</th>
                    <th scope="col">รายการ</th>
                    <th scope="col">ปลายทาง</th>
                    <th scope="col">รูปแบบ</th>
                    <th scope="col">ผล</th>
                  </tr>
                </thead>
                <tbody>
                  {d.items.map((i, n) => (
                    <tr
                      key={`${i.fireAt}-${n}`}
                      className={i.redacted ? 'adm-row--redacted' : undefined}
                    >
                      <td className="f-num">{fireText(i.fireAt)}</td>
                      <td>
                        {i.redacted ? (
                          <span className="adm-redacted">
                            <Lock aria-hidden /> จำกัดสิทธิ์
                          </span>
                        ) : (
                          i.title
                        )}
                      </td>
                      <td>{i.destinationKind === 'GROUP' ? 'กลุ่ม LINE' : 'แชตส่วนตัว'}</td>
                      <td>{i.eligible && i.templateId ? TEMPLATE_TEXT[i.templateId] : '—'}</td>
                      <td>{i.eligible ? 'ส่งได้' : `ไม่ส่ง · ${reasonText(i.reason)}`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="adm-empty">ไม่มีแจ้งเตือนในช่วงนี้</p>
          )}
        </>
      )}
    </AdminPage>
  );
}

/** Preview gallery: every Sally template with sample (synthetic) data, full and privacy-safe. */
export function TemplatesPage() {
  const [policy, setPolicy] = useState<'FULL' | 'PRIVACY_SAFE'>('FULL');
  const samples = useMemo(() => {
    const now = new Date();
    const start = new Date(now.getTime() + 60 * 60_000);
    const localDate = start.toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' });
    return (SALLY_TEMPLATE_IDS as readonly SallyTemplateId[]).map((t) => ({
      t,
      message: buildSallyMessage({
        template: t,
        policy,
        kind: t === 'bill-due' ? 'BILL' : 'EVENT',
        category: t === 'urgent' ? 'urgent' : 'business',
        title: t === 'bill-due' ? 'ค่าอินเทอร์เน็ต (ตัวอย่าง)' : 'ประชุมทีม (ตัวอย่าง)',
        allDay: t === 'bill-due',
        localDate,
        start:
          t === 'urgent'
            ? new Date(now.getTime() + 3 * 60_000)
            : t === 'approaching'
              ? new Date(now.getTime() + 10 * 60_000)
              : t === 'at-time'
                ? now
                : start,
        timeZone: 'Asia/Bangkok',
        location: t === 'bill-due' ? null : 'ห้องประชุม 2',
        workspaceLabel: 'บริษัทตัวอย่าง',
        amount: t === 'bill-due' ? '599.00' : null,
        dayOffset: t === 'previous-day' ? -1 : 0,
        now,
        detailUri: 'https://liff.line.me/2012804685-QPWPdFGL/today',
        assetBaseUrl: window.location.origin.startsWith('https')
          ? window.location.origin
          : 'https://flow.pdabliss.com',
        previous:
          t === 'changed'
            ? { localDate, start: new Date(start.getTime() - 3 * 3_600_000), allDay: false }
            : null,
      }),
    }));
  }, [policy]);
  return (
    <AdminPage
      title="ตัวอย่างข้อความ Sally"
      intro="ข้อความ LINE แต่ละรูปแบบที่ระบบส่งจริง สร้างจากโค้ดเดียวกับที่ worker ใช้ (ข้อมูลตัวอย่าง) — ไม่มีการใส่บันทึกย่อ (notes) ในข้อความ LINE เลย"
      actions={
        <label className="adm-filter">
          <span className="f-label">การแสดงรายละเอียด</span>
          <select
            className="f-select"
            value={policy}
            onChange={(e) => setPolicy(e.target.value as 'FULL' | 'PRIVACY_SAFE')}
          >
            <option value="FULL">แสดงรายละเอียด (แชตส่วนตัว)</option>
            <option value="PRIVACY_SAFE">ไม่แสดงรายละเอียด (กลุ่ม/ปลอดภัย)</option>
          </select>
        </label>
      }
    >
      <Notice tone="info">
        LINE แสดงผลด้วยฟอนต์ของอุปกรณ์ จึงอาจต่างจากตัวอย่างเล็กน้อย · ข้อความ “เปลี่ยนแปลง” และ “ยกเลิก”
        แสดงเป็นตัวอย่างและปิดการส่งอัตโนมัติสำหรับสองรูปแบบนี้
      </Notice>
      <ul className="sfx-gallery">
        {samples.map((s) => (
          <li key={s.t}>
            <h2 className="adm-card__title">{TEMPLATE_TEXT[s.t]}</h2>
            <SallyFlexView message={s.message} label={TEMPLATE_TEXT[s.t]} />
          </li>
        ))}
      </ul>
    </AdminPage>
  );
}
import { normalizeControlReason } from '@flow/shared';
