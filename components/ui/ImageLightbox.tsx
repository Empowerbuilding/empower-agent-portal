'use client';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react';

interface Props {
  src: string;
  alt?: string;
  onClose: () => void;
}

// Zoom is measured against the fitted picture: 1 shows the whole picture.
const MIN_SCALE = 1;
const MAX_SCALE = 8;
// One click or tap on the picture zooms to this.
const TAP_SCALE = 2.5;
// The zoom buttons move between these.
const STEPS = [1, 1.5, 2, 3, 4, 6, 8];
// A press that moves further than this is a drag, not a tap.
const TAP_SLOP_PX = 6;
// A second tap this soon after the first belongs to a double-click or double-tap (Windows allows 500 ms for one).
const DOUBLE_TAP_MS = 500;
const HINT_MS = 5000;
// Phones and tablets get the hint for fingers instead of the one for the mouse and the trackpad.
const COARSE_POINTER = '(pointer: coarse)';

function subscribeCoarsePointer(onChange: () => void) {
  const query = window.matchMedia(COARSE_POINTER);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}
function readCoarsePointer() {
  return window.matchMedia(COARSE_POINTER).matches;
}
function noCoarsePointer() {
  return false;
}

interface Point { x: number; y: number }
interface View { scale: number; x: number; y: number }
interface Geometry { W: number; H: number; w: number; h: number; left: number; top: number }
interface Pinch { dist: number; scale: number; fx: number; fy: number }
interface Gesture {
  // Where the drag began, and the offset of the picture at that moment.
  start: Point;
  x: number;
  y: number;
  // The pointers moved, or a second one joined: the release is not a tap.
  moved: boolean;
  // The first pointer went down on the picture (and not on the dark area around it).
  onImage: boolean;
  pinch: Pinch | null;
}

/** The viewport, and the picture as it is laid out at scale 1, in viewport pixels. */
function measure(viewport: HTMLElement, img: HTMLImageElement, scale: number): Geometry {
  // The bounding box is exact where offsetWidth is rounded to whole pixels; zoomed, it is the fitted size times the zoom.
  const r = img.getBoundingClientRect();
  const W = viewport.clientWidth;
  const H = viewport.clientHeight;
  // A picture that did not load has no size to zoom.
  const loaded = img.naturalWidth > 0;
  const w = loaded ? r.width / scale : 0;
  const h = loaded ? r.height / scale : 0;
  return { W, H, w, h, left: (W - w) / 2, top: (H - h) / 2 };
}

/**
 * Keep a zoomed picture over the viewport: no side of it moves inside the viewport,
 * and a side that is shorter than the viewport stays centred.
 */
function keepInView(view: View, g: Geometry) {
  const sw = g.w * view.scale;
  const sh = g.h * view.scale;
  const left = g.left + view.x;
  const top = g.top + view.y;
  const wantLeft = sw <= g.W ? (g.W - sw) / 2 : Math.min(0, Math.max(g.W - sw, left));
  const wantTop = sh <= g.H ? (g.H - sh) / 2 : Math.min(0, Math.max(g.H - sh, top));
  view.x += wantLeft - left;
  view.y += wantTop - top;
}

/** Zoom to `scale`; the point of the picture under (x, y) of the viewport stays there. */
function zoomTo(view: View, g: Geometry, x: number, y: number, scale: number) {
  const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
  if (next === view.scale) return false;
  const fx = (x - g.left - view.x) / (g.w * view.scale);
  const fy = (y - g.top - view.y) / (g.h * view.scale);
  view.x = x - g.left - fx * g.w * next;
  view.y = y - g.top - fy * g.h * next;
  view.scale = next;
  keepInView(view, g);
  return true;
}

function draw(view: View, img: HTMLImageElement) {
  img.style.transform = view.scale === MIN_SCALE
    ? 'none'
    : `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
}

const roundButton: CSSProperties = {
  background: 'rgba(255,255,255,0.1)', border: 'none', color: '#fff',
  width: 36, height: 36, borderRadius: '50%', flex: 'none',
  display: 'flex', alignItems: 'center', justifyContent: 'center',
  lineHeight: 1, fontFamily: 'inherit',
};

/** Opens fitted to the screen. A new picture starts over: call sites may keep the lightbox open and change `src`. */
export default function ImageLightbox(props: Props) {
  return <ZoomableImage key={props.src} {...props} />;
}

function ZoomableImage({ src, alt, onClose }: Props) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  // The zoom lives in a ref: wheel and drag redraw the picture without a React render per event.
  const view = useRef<View>({ scale: MIN_SCALE, x: 0, y: 0 });
  const pointers = useRef(new Map<number, Point>());
  const gesture = useRef<Gesture | null>(null);
  // The time of the last tap, or null before the first one; and whether that tap was on the picture.
  const lastTapAt = useRef<number | null>(null);
  const lastTapOnImage = useRef(false);
  const [percent, setPercent] = useState(100);
  const [hint, setHint] = useState(true);
  const touch = useSyncExternalStore(subscribeCoarsePointer, readCoarsePointer, noCoarsePointer);

  const paint = useCallback(() => {
    const img = imgRef.current;
    if (!img) return;
    draw(view.current, img);
    setPercent(Math.round(view.current.scale * 100));
    if (view.current.scale > MIN_SCALE) setHint(false);
  }, []);

  const zoomByStep = useCallback((direction: 1 | -1) => {
    const viewport = viewportRef.current;
    const img = imgRef.current;
    if (!viewport || !img) return;
    const g = measure(viewport, img, view.current.scale);
    if (!g.w || !g.h) return;
    const now = view.current.scale;
    const next = direction > 0
      ? STEPS.find(s => s > now + 1e-6) ?? MAX_SCALE
      : [...STEPS].reverse().find(s => s < now - 1e-6) ?? MIN_SCALE;
    if (zoomTo(view.current, g, g.W / 2, g.H / 2, next)) paint();
  }, [paint]);

  const resetZoom = useCallback(() => {
    const viewport = viewportRef.current;
    const img = imgRef.current;
    if (!viewport || !img) return;
    const g = measure(viewport, img, view.current.scale);
    if (zoomTo(view.current, g, g.W / 2, g.H / 2, MIN_SCALE)) paint();
  }, [paint]);

  // One tap on the picture: zoom in where the pointer is, or back to the whole picture when zoomed.
  const tapPicture = useCallback((x: number, y: number) => {
    const viewport = viewportRef.current;
    const img = imgRef.current;
    if (!viewport || !img) return;
    const g = measure(viewport, img, view.current.scale);
    if (!g.w || !g.h) return;
    const next = view.current.scale > MIN_SCALE ? MIN_SCALE : TAP_SCALE;
    if (zoomTo(view.current, g, x, y, next)) paint();
  }, [paint]);

  useEffect(() => {
    // Escape leaves the zoom first and closes the lightbox when nothing is zoomed.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (view.current.scale > MIN_SCALE) resetZoom();
      else onClose();
    };
    const onResize = () => {
      const viewport = viewportRef.current;
      const img = imgRef.current;
      if (!viewport || !img) return;
      keepInView(view.current, measure(viewport, img, view.current.scale));
      paint();
    };
    const viewport = viewportRef.current;
    if (!viewport) return;
    // A wheel listener that React owns cannot call preventDefault (React adds it as passive),
    // and the browser would scroll the page behind the lightbox or zoom the page on a trackpad pinch.
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const img = imgRef.current;
      if (!img) return;
      const g = measure(viewport, img, view.current.scale);
      if (!g.w || !g.h) return;
      const r = viewport.getBoundingClientRect();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      const factor = Math.exp(-(e.deltaY * unit) * 0.0018);
      if (zoomTo(view.current, g, e.clientX - r.left, e.clientY - r.top, view.current.scale * factor)) paint();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    viewport.addEventListener('wheel', onWheel, { passive: false });
    const timer = setTimeout(() => setHint(false), HINT_MS);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
      viewport.removeEventListener('wheel', onWheel);
      clearTimeout(timer);
    };
  }, [onClose, paint, resetZoom]);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const viewport = viewportRef.current;
    if (!viewport) return;
    try {
      viewport.setPointerCapture(e.pointerId);
    } catch {
      // Capture is refused when the pointer is already gone; the gesture is still tracked.
    }
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const count = pointers.current.size;
    if (count === 1) {
      gesture.current = {
        start: { x: e.clientX, y: e.clientY },
        x: view.current.x,
        y: view.current.y,
        moved: false,
        onImage: e.target === imgRef.current,
        pinch: null,
      };
    } else if (gesture.current) {
      const g = gesture.current;
      g.moved = true;
      g.pinch = null;
      if (count === 2) {
        // A second pointer starts a pinch.
        const [a, b] = [...pointers.current.values()];
        const geo = measure(viewport, imgRef.current!, view.current.scale);
        const cx = (a.x + b.x) / 2;
        const cy = (a.y + b.y) / 2;
        g.pinch = {
          dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
          scale: view.current.scale,
          fx: geo.w ? (cx - geo.left - view.current.x) / (geo.w * view.current.scale) : 0.5,
          fy: geo.h ? (cy - geo.top - view.current.y) / (geo.h * view.current.scale) : 0.5,
        };
      }
    }
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const p = pointers.current.get(e.pointerId);
    const g = gesture.current;
    const viewport = viewportRef.current;
    const img = imgRef.current;
    if (!p || !g || !viewport || !img) return;
    p.x = e.clientX;
    p.y = e.clientY;
    if (g.pinch && pointers.current.size >= 2) {
      // The part of the picture that was between the two pointers stays between them.
      const [a, b] = [...pointers.current.values()];
      const geo = measure(viewport, img, view.current.scale);
      if (!geo.w || !geo.h) return;
      const cx = (a.x + b.x) / 2;
      const cy = (a.y + b.y) / 2;
      const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, g.pinch.scale * Math.hypot(a.x - b.x, a.y - b.y) / g.pinch.dist));
      view.current.scale = scale;
      view.current.x = cx - geo.left - g.pinch.fx * geo.w * scale;
      view.current.y = cy - geo.top - g.pinch.fy * geo.h * scale;
      keepInView(view.current, geo);
      paint();
    } else if (pointers.current.size === 1) {
      const dx = e.clientX - g.start.x;
      const dy = e.clientY - g.start.y;
      if (!g.moved && Math.hypot(dx, dy) > TAP_SLOP_PX) {
        g.moved = true;
        if (view.current.scale > MIN_SCALE) img.style.cursor = 'grabbing';
      }
      if (g.moved && view.current.scale > MIN_SCALE) {
        view.current.x = g.x + dx;
        view.current.y = g.y + dy;
        keepInView(view.current, measure(viewport, img, view.current.scale));
        paint();
      }
    }
  };

  const endPointer = (e: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const g = gesture.current;
    const img = imgRef.current;
    pointers.current.delete(e.pointerId);
    if (pointers.current.size === 0) {
      gesture.current = null;
      if (img) img.style.cursor = view.current.scale > MIN_SCALE ? 'zoom-out' : 'zoom-in';
      if (g && !cancelled && !g.moved) {
        // A tap. The second tap of a double-click is left out, so a double-click ends zoomed in.
        const now = performance.now();
        const isSecondTap = lastTapAt.current !== null
          && now - lastTapAt.current <= DOUBLE_TAP_MS
          && lastTapOnImage.current === g.onImage;
        if (!isSecondTap) {
          lastTapAt.current = now;
          lastTapOnImage.current = g.onImage;
          if (g.onImage) tapPicture(e.clientX, e.clientY);
          else onClose();
        }
      }
    } else if (g && pointers.current.size === 1) {
      // One pointer is left after a pinch: it goes on as a drag from where it is.
      const [p] = [...pointers.current.values()];
      g.start = { x: p.x, y: p.y };
      g.x = view.current.x;
      g.y = view.current.y;
      g.pinch = null;
      g.moved = true;
    }
  };

  const zoomed = percent > 100;
  const button = (disabled: boolean): CSSProperties => ({
    ...roundButton,
    opacity: disabled ? 0.45 : 1,
    cursor: disabled ? 'default' : 'pointer',
  });

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed', inset: 0, zIndex: 9999,
        background: 'rgba(0,0,0,0.88)',
        cursor: 'zoom-out',
      }}
    >
      <div
        ref={viewportRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={e => endPointer(e, false)}
        onPointerCancel={e => endPointer(e, true)}
        // Taps are read from the pointer events. A click that still arrives here must not
        // reach the backdrop, which closes the lightbox.
        onClick={e => e.stopPropagation()}
        style={{
          position: 'absolute', inset: 0, overflow: 'hidden',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          touchAction: 'none',
        }}
      >
        <img
          ref={imgRef}
          src={src}
          alt={alt ?? 'image'}
          draggable={false}
          style={{
            maxWidth: '92vw', maxHeight: '92vh',
            borderRadius: '8px', objectFit: 'contain',
            boxShadow: '0 8px 40px rgba(0,0,0,0.6)',
            cursor: zoomed ? 'zoom-out' : 'zoom-in',
            userSelect: 'none',
            transformOrigin: '0 0',
          }}
        />
      </div>

      <div style={{ position: 'fixed', top: 16, right: 20, display: 'flex', alignItems: 'center', gap: 8 }}>
        <button
          type="button" className="circle-btn" title="Zoom out" aria-label="Zoom out"
          disabled={!zoomed} style={{ ...button(!zoomed), fontSize: 26 }}
          onClick={e => { e.stopPropagation(); zoomByStep(-1); }}
        >−</button>
        <span style={{
          ...roundButton, width: 'auto', minWidth: 56, padding: '0 10px', borderRadius: 18,
          fontSize: 13, fontVariantNumeric: 'tabular-nums', color: 'rgba(255,255,255,0.9)',
        }}>{percent}%</span>
        <button
          type="button" className="circle-btn" title="Zoom in" aria-label="Zoom in"
          style={{ ...button(false), fontSize: 22 }}
          onClick={e => { e.stopPropagation(); zoomByStep(1); }}
        >+</button>
        <button
          type="button" className="circle-btn" title="Close" aria-label="Close"
          onClick={e => { e.stopPropagation(); onClose(); }}
          style={{ ...roundButton, cursor: 'pointer', fontSize: 22, marginLeft: 8 }}
        >×</button>
      </div>

      {hint && (
        <div style={{
          position: 'fixed', bottom: 20, left: '50%', transform: 'translateX(-50%)',
          maxWidth: '92vw', textAlign: 'center',
          background: 'rgba(0,0,0,0.65)', color: 'rgba(255,255,255,0.88)',
          fontSize: 13, padding: '6px 14px', borderRadius: 18,
          pointerEvents: 'none',
        }}>
          {touch ? 'Pinch or tap the picture to zoom · Drag to move' : 'Scroll to zoom · Click the picture to zoom in · Drag to move'}
        </div>
      )}
    </div>
  );
}
