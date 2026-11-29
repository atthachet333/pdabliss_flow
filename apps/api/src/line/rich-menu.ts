/**
 * Sally rich menu (EP03) — pure validation of the six-action spec and its artwork against the
 * official LINE limits (developers.line.biz, verified 2026-11-29):
 *   size.width 800–2500, size.height ≥ 250, width/height ≥ 1.45; ≤ 20 areas; name ≤ 300;
 *   chatBarText ≤ 14; uri action label ≤ 20; image JPEG/PNG ≤ 1 MB with exactly `size`.
 * FLOW rules on top: exactly six areas, inside the image, non-overlapping, covering it, every
 * action an https LIFF deep link to the approved LIFF id and a known app route (never a
 * temporary tunnel host).
 */
import { createHash } from 'node:crypto';

export const APPROVED_ROUTES = [
  '/today',
  '/appointments/new',
  '/calendar',
  '/groups',
  '/history',
  '/settings',
] as const;

export interface RichMenuArea {
  bounds: { x: number; y: number; width: number; height: number };
  action: { type: string; label?: string; uri?: string };
}
export interface RichMenuSpec {
  size: { width: number; height: number };
  selected: boolean;
  name: string;
  chatBarText: string;
  areas: (RichMenuArea & { key?: string; label?: string })[];
}

/** The request body LINE accepts (FLOW-only fields such as key/label/image removed). */
export function toCreateBody(spec: RichMenuSpec) {
  return {
    size: spec.size,
    selected: spec.selected,
    name: spec.name,
    chatBarText: spec.chatBarText,
    areas: spec.areas.map((a) => ({ bounds: a.bounds, action: a.action })),
  };
}

export function specHash(spec: RichMenuSpec): string {
  return createHash('sha256')
    .update(JSON.stringify(toCreateBody(spec)))
    .digest('hex')
    .slice(0, 12);
}

export function validateRichMenuSpec(spec: RichMenuSpec, liffId: string): string[] {
  const issues: string[] = [];
  const { width, height } = spec.size ?? { width: 0, height: 0 };
  if (!(width >= 800 && width <= 2500)) issues.push('size.width must be 800–2500');
  if (!(height >= 250)) issues.push('size.height must be ≥ 250');
  if (height > 0 && width / height < 1.45)
    issues.push('aspect ratio (width / height) must be ≥ 1.45');
  if (!spec.name || [...spec.name].length > 300) issues.push('name required (≤ 300)');
  if (!spec.chatBarText || [...spec.chatBarText].length > 14)
    issues.push('chatBarText required (≤ 14)');
  if (!Array.isArray(spec.areas) || spec.areas.length !== 6)
    issues.push('exactly six areas are required');
  const routes = new Set<string>();
  let area = 0;
  const areas = spec.areas ?? [];
  areas.forEach((a, i) => {
    const b = a.bounds;
    if (
      !b ||
      b.x < 0 ||
      b.y < 0 ||
      b.width <= 0 ||
      b.height <= 0 ||
      b.x + b.width > width ||
      b.y + b.height > height
    )
      issues.push(`area ${i}: bounds outside the image`);
    else area += b.width * b.height;
    if (a.action?.type !== 'uri') issues.push(`area ${i}: action must be uri`);
    if (!a.action?.label || [...a.action.label].length > 20)
      issues.push(`area ${i}: label required (≤ 20)`);
    let u: URL | null = null;
    try {
      u = new URL(a.action?.uri ?? '');
    } catch {
      issues.push(`area ${i}: invalid uri`);
    }
    if (u) {
      if (u.protocol !== 'https:' || u.host !== 'liff.line.me')
        issues.push(`area ${i}: must be an https://liff.line.me deep link (no temporary hosts)`);
      const [, id, ...rest] = u.pathname.split('/');
      if (id !== liffId) issues.push(`area ${i}: LIFF id is not the approved app`);
      const route = `/${rest.join('/')}`;
      if (!(APPROVED_ROUTES as readonly string[]).includes(route))
        issues.push(`area ${i}: unknown route ${route}`);
      if (routes.has(route)) issues.push(`area ${i}: duplicate route ${route}`);
      routes.add(route);
    }
  });
  for (let i = 0; i < areas.length; i++)
    for (let j = i + 1; j < areas.length; j++) {
      const p = areas[i]?.bounds;
      const q = areas[j]?.bounds;
      if (
        p &&
        q &&
        p.x < q.x + q.width &&
        q.x < p.x + p.width &&
        p.y < q.y + q.height &&
        q.y < p.y + p.height
      )
        issues.push(`areas ${i} and ${j} overlap`);
    }
  if (!issues.length && area !== width * height) issues.push('areas must cover the whole image');
  if (!issues.length && routes.size !== APPROVED_ROUTES.length)
    issues.push('every approved route needs one area');
  return issues;
}

/** Reads PNG / JPEG dimensions from the file header (no image library). */
export function imageInfo(
  buf: Uint8Array,
): { type: 'png' | 'jpeg'; width: number; height: number } | null {
  const b = Buffer.from(buf);
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47 && b.toString('ascii', 12, 16) === 'IHDR')
    return { type: 'png', width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let o = 2;
    while (o + 9 < b.length) {
      if (b[o] !== 0xff) return null;
      const marker = b[o + 1] as number;
      const len = b.readUInt16BE(o + 2);
      if (marker >= 0xc0 && marker <= 0xc3)
        return { type: 'jpeg', height: b.readUInt16BE(o + 5), width: b.readUInt16BE(o + 7) };
      o += 2 + len;
    }
  }
  return null;
}

export const RICH_MENU_IMAGE_MAX_BYTES = 1024 * 1024;

export function validateRichMenuImage(buf: Uint8Array, spec: RichMenuSpec): string[] {
  const issues: string[] = [];
  const info = imageInfo(buf);
  if (!info) return ['image must be PNG or JPEG'];
  if (buf.length > RICH_MENU_IMAGE_MAX_BYTES)
    issues.push(`image is ${buf.length} bytes (max 1 MB)`);
  if (info.width !== spec.size.width || info.height !== spec.size.height)
    issues.push(
      `image is ${info.width}×${info.height}, spec needs ${spec.size.width}×${spec.size.height}`,
    );
  return issues;
}
