/**
 * Renders a LINE Flex Message bubble (the exact JSON FLOW sends) as HTML for previews.
 * Supported nodes: box (vertical, horizontal, baseline), text (with spans), button, image, icon,
 * separator, filler — the subset validateSallyMessage allows — with the properties the Sally
 * templates use: linearGradient backgrounds, corner radius, borders, per-side padding, margin,
 * alignment, maxLines, image aspect ratio and block background styles. Buttons are inert.
 *
 * This is a SIMULATION. LINE draws Flex with the device font (not IBM Plex Sans Thai) and its
 * own metrics, so line breaks and spacing can differ slightly on a phone; layout, colours,
 * wording and images match. Images are shown from this app's own origin so a preview never calls
 * an external host.
 */
import { type CSSProperties, type ReactNode, useLayoutEffect, useRef } from 'react';

/** Simulates LINE adjustMode "shrink-to-fit": steps the font down until the line fits. */
function ShrinkText({ style, text }: { style: CSSProperties; text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const fit = () => {
      const el = ref.current;
      if (!el) return;
      let size = parseFloat(String(style.fontSize ?? '16'));
      el.style.fontSize = `${size}px`;
      while (el.scrollWidth > el.clientWidth && size > 9) {
        size -= 1;
        el.style.fontSize = `${size}px`;
      }
    };
    fit();
    // Web fonts can arrive after the first layout: fit again once they are ready.
    void document.fonts?.ready.then(fit);
  });
  return (
    <p
      ref={ref}
      className="sfx-text"
      style={{ ...style, whiteSpace: 'nowrap', overflow: 'hidden' }}
    >
      {text}
    </p>
  );
}

type Node = Record<string, unknown> & { type: string };

const SIZE: Record<string, string> = {
  xxs: '11px',
  xs: '13px',
  sm: '14px',
  md: '16px',
  lg: '19px',
  xl: '22px',
  xxl: '29px',
  '3xl': '35px',
};
const GAP: Record<string, string> = {
  none: '0',
  xs: '2px',
  sm: '4px',
  md: '8px',
  lg: '12px',
  xl: '16px',
};
const MARGIN: Record<string, string> = { ...GAP, xxl: '20px' };
/** LINE `margin`: space before the component along the parent's direction. */
function marginStyle(n: Node, parentLayout: string): CSSProperties {
  const m = typeof n.margin === 'string' ? MARGIN[n.margin] : undefined;
  if (!m) return {};
  return parentLayout === 'vertical' ? { marginTop: m } : { marginLeft: m };
}
const ICON: Record<string, string> = {
  xxs: '11px',
  xs: '13px',
  sm: '14px',
  md: '16px',
  lg: '19px',
};
const ALIGN: Record<string, string> = {
  'flex-start': 'flex-start',
  center: 'center',
  'flex-end': 'flex-end',
  'space-between': 'space-between',
};

function localImage(url: string): string {
  try {
    return new URL(url).pathname; // same-origin copy (public/line/…)
  } catch {
    return '';
  }
}
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
/** Style without undefined entries (React would otherwise reset those properties). */
const defined = (o: CSSProperties): CSSProperties =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as CSSProperties;

function flexStyle(n: Node, parentLayout: string): CSSProperties {
  const flex = typeof n.flex === 'number' ? n.flex : parentLayout !== 'vertical' ? 1 : undefined;
  return flex === undefined ? {} : { flex: flex === 0 ? '0 0 auto' : `${flex} 1 0` };
}

function render(n: Node, key: string, parentLayout: string): ReactNode {
  if (n.type === 'separator') return <hr key={key} className="sfx-sep" />;
  if (n.type === 'filler') return <span key={key} style={{ flex: 1 }} />;
  if (n.type === 'text') {
    const lines = typeof n.maxLines === 'number' && n.maxLines > 0 ? n.maxLines : undefined;
    const style: CSSProperties = {
      fontSize: SIZE[String(n.size ?? 'md')] ?? '16px',
      fontWeight: n.weight === 'bold' ? 700 : 400,
      color: str(n.color) ?? '#111',
      textAlign: (n.align as CSSProperties['textAlign']) ?? 'start',
      textDecoration: n.decoration === 'line-through' ? 'line-through' : undefined,
      whiteSpace: n.wrap === false ? 'nowrap' : undefined,
      alignSelf: n.gravity === 'center' ? 'center' : undefined,
      ...(lines
        ? {
            display: '-webkit-box',
            WebkitLineClamp: lines,
            WebkitBoxOrient: 'vertical',
            overflow: 'hidden',
          }
        : {}),
      ...flexStyle(n, parentLayout),
      ...marginStyle(n, parentLayout),
    };
    if (n.adjustMode === 'shrink-to-fit')
      return <ShrinkText key={key} style={defined(style)} text={String(n.text)} />;
    const spans = Array.isArray(n.contents) ? (n.contents as Node[]) : null;
    return (
      <p key={key} className="sfx-text" style={defined(style)}>
        {spans
          ? spans.map((sp, i) => (
              <span
                key={i}
                style={defined({
                  color: str(sp.color),
                  fontWeight: sp.weight === 'bold' ? 700 : undefined,
                  whiteSpace: 'pre-wrap',
                })}
              >
                {String(sp.text)}
              </span>
            ))
          : String(n.text)}
      </p>
    );
  }
  if (n.type === 'icon') {
    const src = localImage(String(n.url ?? ''));
    const s = ICON[String(n.size ?? 'md')] ?? '16px';
    return src ? (
      <img
        key={key}
        src={src}
        alt=""
        style={{ width: s, height: s, flex: '0 0 auto', alignSelf: 'center' }}
      />
    ) : null;
  }
  if (n.type === 'image') {
    const src = localImage(String(n.url ?? ''));
    return src ? (
      <img
        key={key}
        className="sfx-img"
        src={src}
        alt=""
        style={{
          width: n.size === 'full' ? '100%' : '36px',
          height: n.aspectRatio ? 'auto' : n.size === 'full' ? '100%' : '36px',
          aspectRatio: str(n.aspectRatio)?.replace(':', ' / '),
          objectFit: n.aspectMode === 'cover' ? 'cover' : 'contain',
          display: 'block',
          ...flexStyle(n, parentLayout),
        }}
      />
    ) : null;
  }
  if (n.type === 'button') {
    const a = (n.action ?? {}) as { label?: string; uri?: string };
    return (
      <span
        key={key}
        className={`sfx-btn sfx-btn--${String(n.style ?? 'primary')}`}
        style={{
          ...(n.style === 'primary' ? { background: str(n.color) ?? '#16836B' } : {}),
          ...(n.height === 'md' ? { minHeight: '48px' } : {}),
        }}
        title={a.uri}
        aria-disabled="true"
      >
        {a.label}
      </span>
    );
  }
  if (n.type === 'box') {
    const layout = String(n.layout ?? 'vertical');
    const g = n.background as
      { type?: string; angle?: string; startColor?: string; endColor?: string } | undefined;
    const style: CSSProperties = {
      display: 'flex',
      flexDirection: layout === 'vertical' ? 'column' : 'row',
      gap: GAP[String(n.spacing ?? 'none')] ?? '0',
      paddingTop: str(n.paddingTop) ?? str(n.paddingAll),
      paddingBottom: str(n.paddingBottom) ?? str(n.paddingAll),
      paddingLeft: str(n.paddingStart) ?? str(n.paddingAll),
      paddingRight: str(n.paddingEnd) ?? str(n.paddingAll),
      background:
        g?.type === 'linearGradient'
          ? `linear-gradient(${g.angle ?? '0deg'}, ${g.startColor}, ${g.endColor})`
          : str(n.backgroundColor),
      borderRadius: str(n.cornerRadius),
      border: str(n.borderWidth)
        ? `${str(n.borderWidth)} solid ${str(n.borderColor) ?? '#000'}`
        : undefined,
      overflow: str(n.cornerRadius) ? 'hidden' : undefined,
      width: str(n.width),
      height: str(n.height),
      justifyContent: ALIGN[String(n.justifyContent ?? '')],
      alignItems:
        ALIGN[String(n.alignItems ?? '')] ??
        (layout === 'baseline' ? 'baseline' : layout === 'horizontal' ? 'stretch' : undefined),
      ...flexStyle(n, parentLayout),
      ...marginStyle(n, parentLayout),
      minWidth: 0,
      boxSizing: 'border-box',
    };
    return (
      <div key={key} style={defined(style)}>
        {((n.contents as Node[]) ?? []).map((c, i) => render(c, `${key}.${i}`, layout))}
      </div>
    );
  }
  return null;
}

export function SallyFlexView({ message, label }: { message: unknown; label?: string }) {
  const m = message as {
    altText?: string;
    contents?: Record<string, Node> & { styles?: Record<string, { backgroundColor?: string }> };
  } | null;
  const c = m?.contents;
  if (!c) return null;
  const bg = (part: string) => c.styles?.[part]?.backgroundColor;
  return (
    <figure className="sfx" aria-label={label ?? 'ตัวอย่างข้อความ LINE'}>
      <div className="sfx-bubble">
        {c.header ? (
          <div style={{ background: bg('header') }}>{render(c.header, 'h', 'vertical')}</div>
        ) : null}
        {c.body ? (
          <div style={{ background: bg('body') }}>{render(c.body, 'b', 'vertical')}</div>
        ) : null}
        {c.footer ? (
          <div className="sfx-footer" style={{ background: bg('footer') }}>
            {render(c.footer, 'f', 'vertical')}
          </div>
        ) : null}
      </div>
      {m?.altText ? (
        <figcaption className="sfx-alt">
          <span className="f-label">ข้อความแจ้งเตือนบนหน้าจอล็อก (altText)</span> {m.altText}
        </figcaption>
      ) : null}
    </figure>
  );
}
