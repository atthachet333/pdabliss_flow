/**
 * EP04 browser QA (local only, synthetic data, guarded TEST MariaDB, fake LINE — nothing is sent).
 * Engines: Chromium (system Chrome) and WebKit (Playwright build). Widths 320–1440.
 * Run: node_modules/.bin/tsx.cmd scripts/ep04-browser.ts   (FLOW_QA_ENGINES=chromium,webkit)
 * Desktop/mobile WebKit here is NOT real iPhone LINE acceptance.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { pathToFileURL } from 'node:url';
import { buildApp } from '../apps/api/dist/app.js';
import { createGateway } from '../apps/api/dist/gateway.js';
import {
  DEFAULT_ENGINE_CONFIG,
  NotificationEngine,
} from '../apps/api/dist/notifications/engine.js';
import { openTestStore } from '../apps/api/tests-db/support/db.js';
import {
  fakeVerifier,
  seedUser,
  seedWorkspace,
  seedGroup,
} from '../apps/api/tests/support/harness.js';
import { integration, testEnv } from '../apps/api/tests/helpers.js';

const playwrightPath = process.env.FLOW_QA_PLAYWRIGHT;
if (!playwrightPath)
  throw new Error('Set FLOW_QA_PLAYWRIGHT to the isolated Playwright index.mjs file.');
const { chromium, webkit } = await import(pathToFileURL(resolve(playwrightPath)).href);

const widths = [320, 375, 390, 430, 768, 1024, 1440];
const engines = (process.env.FLOW_QA_ENGINES ?? 'chromium,webkit').split(',');
const now = Date.parse('2026-12-02T03:00:00Z'); // Wed 2 Dec 2026 10:00 Bangkok
const batch = Date.now() % 1_000_000_000;
const dir = (process.env.FLOW_QA_EVIDENCE_DIR ?? '.qa/ep04') + '/visual';
const findings: string[] = [];
const requests: string[] = [];
const results: object[] = [];
const coverage: Record<string, number> = {};

async function main() {
  await mkdir(dir, { recursive: true });
  const store = await openTestStore();
  let apiPort = 0;
  const gateway = createGateway({
    webDist: resolve('apps/web/dist'),
    apiHost: '127.0.0.1',
    get apiPort() {
      return apiPort;
    },
  });
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  const origin = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
  let apiNow = now;
  const app = buildApp({
    env: {
      ...testEnv(
        integration({ publicBaseUrl: origin, sessionSecret: randomBytes(32).toString('hex') }),
      ),
      corsOrigins: [origin],
    },
    store,
    deps: {
      verifier: {
        async verify(token: string) {
          const result = await fakeVerifier.verify(token);
          if (result.ok) {
            result.identity.iat = Math.floor(apiNow / 1000);
            result.identity.exp = result.identity.iat + 3600;
          }
          return result;
        },
      },
      messaging: null,
      now: () => apiNow,
    },
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  apiPort = (app.server.address() as AddressInfo).port;
  // Start from a running, unquarantined control row (earlier test runs may have changed it).
  const ctl = await store.getControl();
  if (ctl)
    await store.updateControl(ctl.version, {
      state: 'RUNNING',
      quarantineBefore: null,
      reason: null,
      updatedAt: new Date(now),
    });
  const owner = await seedUser(store, batch, {
    name: 'เจ้าของระบบ QA',
    globalRole: 'OWNER',
    now: new Date(now - 86_400_000),
  });
  const member = await seedUser(store, batch + 1, {
    name: 'สมาชิก QA',
    now: new Date(now - 86_400_000),
  });
  const company = await seedWorkspace(store, `บริษัท QA ${batch % 1000}`, 'COMPANY', [
    { userId: owner.id, role: 'ADMIN' },
    { userId: member.id, role: 'MEMBER' },
  ]);
  await seedGroup(store, batch, null, 'PENDING', null);
  const group = await seedGroup(store, batch + 1, company.id, 'ACTIVE', 4);

  // Synthetic appointments through the real API, then real engine ticks with a fake LINE.
  const api = async (
    method: string,
    path: string,
    body?: unknown,
    cookie?: string,
    csrf?: string,
  ) =>
    app.inject({
      method: method as 'GET',
      url: path,
      headers: {
        origin,
        ...(cookie ? { cookie } : {}),
        ...(csrf ? { 'x-flow-csrf': csrf } : {}),
        ...(body ? { 'content-type': 'application/json', 'idempotency-key': randomUUID() } : {}),
      },
      ...(body ? { payload: JSON.stringify(body) } : {}),
    });
  const login = await api('POST', '/api/auth/line', { idToken: owner.token });
  const cookie = String(login.headers['set-cookie']).split(';')[0];
  const csrf = login.json().csrfToken as string;
  const me = (await api('GET', '/api/v1/me', undefined, cookie)).json();
  const personal = me.workspaces.find((w: { kind: string }) => w.kind === 'PERSONAL').id as string;
  const mine = (await api('GET', `/api/v1/workspaces/${personal}/destinations`, undefined, cookie))
    .json()
    .items.find((d: { mine: boolean }) => d.mine).id as string;
  const mk = async (ws: string, title: string, extra: Record<string, unknown>) => {
    const r = await api(
      'POST',
      '/api/v1/appointments',
      {
        workspaceId: ws,
        title,
        category: 'business',
        allDay: false,
        date: '2026-12-02',
        startTime: '11:30',
        endTime: '12:00',
        timeZone: 'Asia/Bangkok',
        visibility: 'PRIVATE',
        sharedWithUserIds: [],
        reminders: [
          { kind: 'RELATIVE', offsetMinutes: 60, enabled: true },
          { kind: 'RELATIVE', offsetMinutes: 15, enabled: true },
        ],
        ...extra,
      },
      cookie,
      csrf,
    );
    if (r.statusCode !== 201) throw new Error(`seed ${r.statusCode} ${r.body}`);
    return r.json().appointment.id as string;
  };
  const apptId = await mk(personal, 'ประชุมลูกค้า QA', {
    destinations: [{ destinationId: mine, contentPolicy: 'FULL' }],
  });
  await mk(company.id, 'ประชุมทีม QA', {
    visibility: 'WORKSPACE',
    destinations: [{ destinationId: group.id, contentPolicy: 'FULL' }],
  });
  const billId = await mk(personal, 'ค่าอินเทอร์เน็ต QA', {
    kind: 'BILL',
    bill: { amount: '599' },
    allDay: true,
    startTime: null,
    endTime: null,
    date: '2026-12-03',
    reminders: [{ kind: 'CALENDAR', dayOffset: -1, localTime: '18:00', enabled: true }],
    destinations: [{ destinationId: mine, contentPolicy: 'FULL' }],
  });
  let clock = now;
  let pushes = 0;
  const pusher = {
    push: async (r: { to: string }) => (
      ++pushes,
      r.to.startsWith('U')
        ? { kind: 'accepted', requestId: 'qa', duplicate: false }
        : { kind: 'rejected', status: 400, reason: 'provider-rejected' }
    ),
  };
  const reader = {
    getBotInfo: async () => ({}),
    getQuota: async () => ({ type: 'limited', value: 300 }),
    getConsumption: async () => ({ totalUsage: 12 }),
    getGroupMemberCount: async () => 4,
  };
  const engine = new NotificationEngine(
    {
      store,
      clock: () => new Date(clock),
      pusher,
      reader,
      allowGroupPush: true,
      random: () => 0.5,
    } as never,
    {
      ...DEFAULT_ENGINE_CONFIG,
      workerId: 'qa-worker',
      mode: 'LIVE_TEST',
      liffId: '1000000001-AbCdEfGh',
      liveTest: {
        session: `qa-${batch}`,
        cap: 10,
        until: new Date(now + 86_400_000),
        allowList: new Set([mine, group.id]),
      },
    },
  );
  await engine.tick();
  clock = Date.parse('2026-12-02T03:30:00Z'); // 10:30 → the one-hour reminders are due
  await engine.refreshQuota();
  await engine.tick();
  if (pushes !== 2) throw new Error('Unexpected simulated provider call count.');
  await store.upsertHeartbeat({
    workerId: 'qa-worker',
    startedAt: new Date(now),
    lastBeatAt: new Date(now),
    stoppedAt: null,
    mode: 'LIVE_TEST',
    version: 'qa',
    ticks: 2,
    lastTickAt: new Date(now),
    lastTickMs: 40,
    lastReconcileAt: new Date(now),
    lastProviderSuccessAt: new Date(now),
    lastErrorClass: null,
    liveTestCap: 10,
    liveTestUntil: new Date(now + 86_400_000),
    liveSession: `qa-${batch}`,
    allowListSize: 2,
  });

  let browser;
  try {
    for (const engineName of engines) {
      const engineB = engineName === 'webkit' ? webkit : chromium;
      browser = await engineB.launch(
        engineName === 'chromium' ? { channel: 'chrome', headless: true } : { headless: true },
      );
      console.log(`${engineName} ${browser.version()}`);
      const make = async (token: string, width: number) => {
        const mobile = width <= 430;
        const c = await browser.newContext({
          viewport: { width, height: 844 },
          locale: 'th-TH',
          timezoneId: 'Asia/Bangkok',
          reducedMotion: 'reduce',
          hasTouch: mobile,
          ...(engineName === 'webkit' && mobile ? { isMobile: true, deviceScaleFactor: 3 } : {}),
        });
        await c.addInitScript('globalThis.__name = (value) => value;');
        await c.route('**/*', async (route) => {
          const url = new URL(route.request().url());
          if (url.origin !== origin) {
            findings.push(`External request blocked: ${url.hostname}`);
            return route.abort();
          }
          if (/^\/assets\/liff-.+\.js$/.test(url.pathname))
            return route.fulfill({
              contentType: 'application/javascript',
              body: `export default {init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,login:()=>{},logout:()=>{},getIDToken:()=>${JSON.stringify(token)},getDecodedIDToken:()=>null};`,
            });
          return route.continue();
        });
        const p = await c.newPage();
        p.setDefaultTimeout(8000);
        await p.clock.setFixedTime(new Date(apiNow));
        p.on('pageerror', (err) =>
          findings.push(`${engineName} page error ${new URL(p.url()).pathname}: ${err.message}`),
        );
        p.on('console', (m) => {
          if (m.type() === 'error' && !m.text().startsWith('Failed to load resource'))
            findings.push(
              `${engineName} console ${new URL(p.url()).pathname}: ${m.text().slice(0, 200)}`,
            );
        });
        p.on('response', (res) => {
          if (res.status() < 400) return;
          const path = new URL(res.url()).pathname;
          if (res.status() === 401 && path === '/api/auth/session') return;
          requests.push(`${engineName} ${res.status()} ${res.request().method()} ${path}`);
        });
        return { c, p };
      };
      const snap = async (p, w: number, key: string) => {
        await p.evaluate(() => document.fonts.ready.then(() => undefined));
        const m = await p.evaluate(() => {
          const root = document.documentElement;
          const visible = (el: Element) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
          };
          const small = [
            ...document.querySelectorAll('button, a[href], input:not([type="hidden"]), select'),
          ]
            .filter(
              (el) =>
                visible(el) &&
                !(el.matches('input[type="checkbox"],input[type="radio"]') && el.closest('label')),
            )
            .filter((el) => !el.closest('p, li > span, td, dd, .notice, .f-notice, .adm-fine'))
            .filter((el) => {
              const r = el.getBoundingClientRect();
              return r.width < 24 || r.height < 24;
            })
            .map((el) =>
              (el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 50),
            );
          const clipped = [
            ...document.querySelectorAll('select,button,h1,.adm-kpi,.sfx-bubble,.adm-card'),
          ]
            .filter(
              (el) =>
                visible(el) &&
                el.getBoundingClientRect().right > root.clientWidth + 1 &&
                !el.closest('.adm-table-wrap,.adm-side'),
            )
            .map((el) =>
              (el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 50),
            );
          return { screen: root.clientWidth, bodyWidth: root.scrollWidth, small, clipped };
        });
        results.push({ engine: engineName, w, key, ...m });
        coverage[engineName] = (coverage[engineName] ?? 0) + 1;
        if (m.bodyWidth > w + 1 || m.clipped.length)
          findings.push(
            `${engineName} ${w} ${key}: overflow ${m.bodyWidth} clipped ${JSON.stringify(m.clipped)}`,
          );
        if (m.small.length && w < 769)
          findings.push(`${engineName} ${w} ${key}: small controls ${JSON.stringify(m.small)}`);
        await p.screenshot({
          path: `${dir}/${engineName}-${w}-${key}.png`,
          fullPage: true,
          animations: 'disabled',
        });
      };
      for (const w of widths) {
        apiNow += 60_000;
        const { c, p } = await make(owner.token, w);
        await p.goto(`${origin}/today`);
        await p.locator('.hero').waitFor();
        await snap(p, w, 'today');
        await p.goto(`${origin}/calendar`);
        const initialDay = p.locator('[role="gridcell"][tabindex="0"]');
        await initialDay.waitFor();
        if ((await initialDay.count()) !== 1)
          findings.push(`${engineName} ${w}: calendar must have one tab stop`);
        await initialDay.focus();
        await p.keyboard.press('ArrowRight');
        const selected = await p
          .locator('[role="gridcell"][aria-selected="true"]')
          .getAttribute('aria-label');
        const focused = await p.locator('[role="gridcell"]:focus').getAttribute('aria-label');
        if (!selected || selected !== focused)
          findings.push(`${engineName} ${w}: calendar selection lost keyboard focus`);
        await snap(p, w, 'calendar');
        // User-facing delivery status on the appointment detail.
        await p.goto(`${origin}/appointments/${apptId}`);
        await p.locator('.detail__title').waitFor();
        const rem = await p.locator('.rem__list').innerText();
        if (!rem.includes('LINE รับข้อความแล้ว'))
          findings.push(`${engineName} ${w} detail: accepted delivery status missing`);
        if (/อ่านแล้ว/.test(rem.replace('ไม่ได้แปลว่าผู้รับอ่านแล้ว', '')))
          findings.push(`${engineName} ${w} detail: claims read`);
        await snap(p, w, 'detail-delivery');
        // Admin pages.
        for (const [path, ready, key] of [
          ['/admin', '.adm-kpi', 'admin-dashboard'],
          ['/admin/notifications', '.adm-ctl', 'admin-notifications'],
          [
            '/admin/notifications/deliveries',
            '.adm-table, .adm-empty, .adm-error',
            'admin-deliveries',
          ],
          ['/admin/notifications/plan', '#adm-title', 'admin-plan'],
          ['/admin/notifications/templates', '.sfx-bubble', 'admin-templates'],
          ['/admin/quota', '#adm-title', 'admin-quota'],
          ['/admin/friends', '.adm-table', 'admin-friends'],
          ['/admin/groups', '.adm-embed', 'admin-groups'],
          ['/admin/activity', '.adm-chips', 'admin-activity'],
          ['/admin/health', '.adm-table--kv', 'admin-health'],
          ['/admin/settings', '.adm-table--kv', 'admin-settings'],
          ['/owner', 'main', 'owner-console'],
        ] as const) {
          await p.goto(origin + path);
          await p
            .locator(ready)
            .first()
            .waitFor()
            .catch(async (e) => {
              await p.screenshot({ path: dir + '/debug-' + key + '.png', fullPage: true });
              console.log('DEBUG', key, (await p.locator('main').innerText()).slice(0, 600));
              throw e;
            });
          await p.waitForFunction(() => !document.querySelector('[aria-busy="true"]'));
          await snap(p, w, key);
        }
        if (w === 1440 || w === 320) {
          for (const [path, selector] of [
            ['/groups', '.page__title'],
            ['/history', '.page__title'],
            ['/settings', '.page__title'],
          ]) {
            await p.goto(origin + path);
            await p.locator(selector).first().waitFor();
            if (new URL(p.url()).pathname !== path)
              findings.push(`${engineName} ${w}: deep link ${path} changed destination`);
            await snap(p, w, `link-${path.slice(1)}`);
          }
          // Every dashboard card is a keyboard-reachable link to an authorized detail page.
          await p.goto(`${origin}/admin`);
          await p.locator('.adm-kpi').first().waitFor();
          const n = await p.locator('.adm-kpi').count();
          for (let i = 0; i < n; i++) {
            const card = p.locator('.adm-kpi').nth(i);
            const href = (await card.getAttribute('href'))!;
            await card.focus();
            await p.keyboard.press('Enter');
            await p.waitForURL((u) => u.pathname + u.search === href);
            await p.locator('#adm-title').waitFor();
            await p.goBack();
            await p.locator('.adm-kpi').first().waitFor();
          }
          // Failure details expand.
          await p.goto(`${origin}/admin/notifications/deliveries?status=FAILED`);
          await p.getByRole('button', { name: 'รายละเอียด' }).first().click();
          await p.locator('.adm-row--detail').waitFor();
          await snap(p, w, 'admin-delivery-detail');
          // Pause → resume, emergency stop → reviewed resume (real persisted controls).
          await p.goto(`${origin}/admin/notifications`);
          await p.getByRole('button', { name: 'หยุดชั่วคราว', exact: true }).click();
          const reasonDialog = p.getByRole('dialog');
          await reasonDialog.getByLabel('เหตุผล (บันทึกในประวัติความปลอดภัย)').fill('ก');
          await reasonDialog.getByRole('button', { name: 'ยืนยัน', exact: true }).click();
          await reasonDialog.getByText('กรุณาระบุเหตุผล 3–200 ตัวอักษร').waitFor();
          await p.keyboard.press('Escape');
          await reasonDialog.waitFor({ state: 'hidden' });
          const act = async (button: string, reason: string, reviewed = false) => {
            await p.getByRole('button', { name: button, exact: true }).click();
            const d = p.getByRole('dialog');
            await d.getByLabel('เหตุผล (บันทึกในประวัติความปลอดภัย)').fill(reason);
            if (reviewed) await d.getByRole('checkbox').check();
            await d
              .getByRole('button')
              .filter({ hasText: /ยืนยัน|หยุดฉุกเฉินทันที/ })
              .click();
            await p.locator('.toast').first().waitFor();
          };
          await act('หยุดชั่วคราว', `QA หยุด ${engineName} ${w}`);
          if (!(await p.getByText('หยุดชั่วคราว', { exact: true }).count()))
            findings.push(`${engineName} ${w} pause state not shown`);
          await act('เริ่มส่งต่อ', 'QA เริ่มต่อ');
          await act('หยุดฉุกเฉิน', 'QA ทดสอบหยุดฉุกเฉิน');
          await snap(p, w, 'admin-emergency-stop');
          await act('เริ่มส่งต่อ', 'QA ตรวจแล้ว', true);
          await p
            .locator('.adm-ctl__state', { hasText: 'ส่งได้ตามปกติ' })
            .waitFor({ timeout: 5000 })
            .catch(() => undefined);
          const server = await p.evaluate(
            async () => (await (await fetch('/api/v1/admin/notifications')).json()).control.state,
          );
          if (server !== 'RUNNING')
            findings.push(
              engineName + ' ' + w + ' server control after reviewed resume: ' + server,
            );
          const state = await p.locator('.adm-ctl__state').innerText();
          if (state !== 'ส่งได้ตามปกติ')
            findings.push(`${engineName} ${w} resume after review failed: ${state}`);
        }
        // Appointment form: Sally preview renders the real message.
        await p.goto(`${origin}/appointments/new`);
        const titleField = p.getByPlaceholder('เช่น ไปหาหมอฟัน, ประชุมทีม');
        await titleField.fill('ทดสอบตัวอย่าง Sally');
        if (engineName === 'webkit' && (w === 320 || w === 390)) {
          await p.setViewportSize({ width: w, height: 460 });
          await titleField.focus();
          await p.waitForFunction(() => {
            const active = document.activeElement;
            const actions = document.querySelector('.form__actions');
            return (
              active?.matches('.f-input--title') &&
              actions &&
              active.getBoundingClientRect().bottom <= actions.getBoundingClientRect().top
            );
          });
          const save = p.locator('.form__actions button[type="submit"]');
          const box = await save.boundingBox();
          if (!box || box.y < 0 || box.y + box.height > 460)
            findings.push(`${engineName} ${w}: Save was clipped in the shortened viewport`);
          await snap(p, w, 'form-short-viewport');
          await p.setViewportSize({ width: w, height: 844 });
        }
        const prev = p.getByRole('button', { name: /ตัวอย่าง/ }).first();
        if (await prev.count()) {
          await prev.click();
          await p
            .locator('.sfx-bubble, .flex-bubble')
            .first()
            .waitFor()
            .catch(() => findings.push(`${engineName} ${w} form preview missing`));
          await snap(p, w, 'form-preview');
        }
        if (w === 390) {
          await p.goto(origin + '/appointments/new?kind=bill');
          await p.getByRole('heading', { name: 'สร้างบิล', exact: true }).waitFor();
          await p.getByText('วันครบกำหนด', { exact: true }).first().waitFor();
          await p.getByRole('button', { name: 'บันทึกบิล', exact: true }).waitFor();
          await snap(p, w, 'bill-create');
          await p.goto(origin + '/appointments/' + billId + '/edit');
          await p.getByRole('heading', { name: 'แก้ไขบิล', exact: true }).waitFor();
          await p.getByRole('button', { name: 'บันทึกการแก้ไขบิล', exact: true }).waitFor();
          await p.getByText('วันก่อนครบกำหนด 18:00 น.', { exact: true }).waitFor();
          await snap(p, w, 'bill-edit');
          await p.goto(origin + '/appointments/' + billId);
          await p.getByRole('heading', { name: 'รายละเอียดบิล', exact: true }).waitFor();
          await p.getByText('วันก่อนครบกำหนด 18:00 น.', { exact: true }).waitFor();
          await p.getByText('สร้างบิล', { exact: true }).last().waitFor();
          await p.getByRole('button', { name: 'ยกเลิกบิล', exact: true }).click();
          await p.getByRole('dialog').getByText('ยกเลิกบิลนี้?', { exact: true }).waitFor();
          await snap(p, w, 'bill-cancel-review');
        }
        await c.close();
        console.log(`${engineName} ${w}px complete`);
      }
      // A plain member cannot reach notification controls (server 404, UI redirect).
      const m = await make(member.token, 390);
      await m.p.goto(`${origin}/admin/notifications`);
      await m.p.locator('.hero').waitFor();
      if (new URL(m.p.url()).pathname !== '/today')
        findings.push(`${engineName} member reached /admin/notifications`);
      const code = await m.p.evaluate(
        async () => (await fetch('/api/v1/admin/notifications/deliveries')).status,
      );
      if (code !== 404) findings.push(`${engineName} member API deliveries status ${code}`);
      requests.splice(
        0,
        requests.length,
        ...requests.filter((r) => !r.includes('/api/v1/admin/notifications/deliveries')),
      );
      await m.c.close();
      await browser.close();
      browser = undefined;
    }
  } finally {
    await browser?.close().catch(() => undefined);
    await app.close();
    gateway.close();
    await store.close();
    await writeFile(
      `${dir}/results.json`,
      JSON.stringify({ coverage, results, findings, requests, pushes }, null, 2),
    );
    for (const f of new Set(findings)) console.log(f);
    for (const r of new Set(requests)) console.log(`Unexpected HTTP: ${r}`);
    console.log(
      `States=${results.length} ${JSON.stringify(coverage)} findings=${findings.length} unexpectedHttp=${requests.length} fakePushes=${pushes}`,
    );
    if (findings.length || requests.length) process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error(String(e?.stack ?? e));
  process.exitCode = 1;
});
