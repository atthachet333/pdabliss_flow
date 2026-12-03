/**
 * EP05: Administration Center navigation from Settings and the Owner Console. The links are a
 * convenience only — every admin request is authorized by the server (permission-matrix tests).
 * This guards that the links point at served routes and stay behind the same role checks as the
 * pages they open (/admin: ownerConsole permission; /admin/notifications: OWNER only).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { isAppRoute } from '../src/routes.js';

const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');

/** The JSX between a condition and the next `) : null}` must contain the link. */
function guarded(code: string, condition: string, link: string): boolean {
  let i = code.indexOf(condition);
  while (i >= 0) {
    const end = code.indexOf(') : null}', i);
    if (end > i && code.slice(i, end).includes(link)) return true;
    i = code.indexOf(condition, i + 1);
  }
  return false;
}

describe('EP05 Administration Center navigation', () => {
  it('targets are real application routes (deep links and reloads work)', () => {
    assert.ok(isAppRoute('/admin'));
    assert.ok(isAppRoute('/admin/notifications'));
  });

  for (const file of ['app/pages/Settings.tsx', 'app/pages/owner/OwnerConsole.tsx']) {
    it(`${file}: admin links appear only for authorized roles`, () => {
      const code = src(file);
      assert.ok(code.includes('to="/admin"'), 'has an Administration Center link');
      assert.ok(code.includes('to="/admin/notifications"'), 'has a Notifications link');
      assert.ok(
        guarded(code, "me.user.globalRole === 'OWNER' ? (", 'to="/admin/notifications"'),
        'Notifications link is OWNER-only',
      );
      if (file.endsWith('Settings.tsx'))
        assert.ok(
          guarded(code, 'me.permissions.ownerConsole ? (', 'to="/admin"'),
          'Administration Center link requires the owner-console permission',
        );
    });
  }
});
