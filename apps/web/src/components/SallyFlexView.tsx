/**
 * Renders a LINE Flex Message bubble (the exact JSON FLOW sends) as HTML for previews.
 * Supported nodes: box, text, button, image, separator, filler — the same subset that
 * validateSallyMessage allows. Buttons are inert. LINE's own renderer differs slightly in
 * font metrics (LINE uses the device font, not IBM Plex Sans Thai); layout and wording match.
 * Images are shown from this app's own origin so a preview never calls an external host.
 */
import type { CSSProperties, ReactNode } from 'react';

type Node = Record<string, unknown> & { type: string };

const SIZE: Record<string, string> = {
  xxs: '11px',
  xs: '12px',
  sm: '13px',
  md: '15px',
  lg: '17px',
  xl: '19px',
  xxl: '23px',
  '3xl': '28px',
};
const GAP: Record<string, string> = {
  none: '0',
  xs: '2px',
  sm: '4px',
  md: '8px',
  lg: '12px',
  xl: '16px',
};

function localImage(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname; // same-origin copy (public/line/…)
  } catch {
    return '';
  }
}

function render(n: Node, key: string, parentLayout: string): ReactNode {
  const flex = typeof n.flex === 'number' ? n.flex : parentLayout === 'horizontal' ? 1 : undefined;
  if (n.type === 'separator') return <hr key={key} className="sfx-sep" />;
  if (n.type === 'filler') return <span key={key} style={{ flex: 1 }} />;
  if (n.type === 'text') {
    const style: CSSProperties = {
      fontSize: SIZE[String(n.size ?? 'md')] ?? '15px',
      fontWeight: n.weight === 'bold' ? 700 : 400,
      color: typeof n.color === 'string' ? n.color : '#111',
      textAlign: (n.align as CSSProperties['textAlign']) ?? 'start',
      textDecoration: n.decoration === 'line-through' ? 'line-through' : undefined,
      ...(flex !== undefined ? { flex: flex === 0 ? '0 0 auto' : flex } : {}),
      alignSelf: n.gravity === 'center' ? 'center' : undefined,
    };
    return (
      <p key={key} className="sfx-text" style={style}>
        {String(n.text)}
      </p>
    );
  }
  if (n.type === 'image') {
    const src = localImage(String(n.url ?? ''));
    return src ? (
      <img
        key={key}
        className="sfx-img"
        src={src}
        alt=""
        width={36}
        height={36}
        style={{ flex: '0 0 auto' }}
      />
    ) : null;
  }
  if (n.type === 'button') {
    const a = (n.action ?? {}) as { label?: string; uri?: string };
    return (
      <span
        key={key}
        className={`sfx-btn sfx-btn--${String(n.style ?? 'primary')}`}
        style={n.style === 'primary' ? { background: String(n.color ?? '#16836B') } : undefined}
        title={a.uri}
        aria-disabled="true"
      >
        {a.label}
      </span>
    );
  }
  if (n.type === 'box') {
    const layout = String(n.layout ?? 'vertical');
    const style: CSSProperties = {
      display: 'flex',
      flexDirection: layout === 'vertical' ? 'column' : 'row',
      gap: GAP[String(n.spacing ?? 'none')] ?? '0',
      padding: typeof n.paddingAll === 'string' ? n.paddingAll : undefined,
      background: typeof n.backgroundColor === 'string' ? n.backgroundColor : undefined,
      borderRadius: typeof n.cornerRadius === 'string' ? n.cornerRadius : undefined,
      width: typeof n.width === 'string' ? n.width : undefined,
      alignItems: layout === 'horizontal' ? 'stretch' : undefined,
      ...(flex !== undefined ? { flex: flex === 0 ? '0 0 auto' : flex } : {}),
      minWidth: 0,
    };
    return (
      <div key={key} style={style}>
        {((n.contents as Node[]) ?? []).map((c, i) => render(c, `${key}.${i}`, layout))}
      </div>
    );
  }
  return null;
}

export function SallyFlexView({ message, label }: { message: unknown; label?: string }) {
  const m = message as { altText?: string; contents?: Record<string, Node> } | null;
  const c = m?.contents;
  if (!c) return null;
  return (
    <figure className="sfx" aria-label={label ?? 'ตัวอย่างข้อความ LINE'}>
      <div className="sfx-bubble">
        {c.header ? render(c.header, 'h', 'vertical') : null}
        {c.body ? render(c.body, 'b', 'vertical') : null}
        {c.footer ? <div className="sfx-footer">{render(c.footer, 'f', 'vertical')}</div> : null}
      </div>
      {m?.altText ? (
        <figcaption className="sfx-alt">
          <span className="f-label">ข้อความแจ้งเตือนบนหน้าจอล็อก (altText)</span> {m.altText}
        </figcaption>
      ) : null}
    </figure>
  );
}
