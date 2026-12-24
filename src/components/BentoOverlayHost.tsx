import React, { useEffect, useRef, useState } from 'react';
import { SuccessCheck } from './NotionMotion';

export type ToastTone = 'ok' | 'info' | 'error';

interface ToastItem {
  id: number;
  text: string;
  tone: ToastTone;
  leaving?: boolean;
}

const TOAST_EVENT = 'grokbot:toast';

export function emitToast(text: string, tone: ToastTone = 'ok'): void {
  if (!text || typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(TOAST_EVENT, { detail: { text, tone } }));
  } catch {}
}

export function BentoToastHost() {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextIdRef = useRef(1);

  useEffect(() => {
    const timers: number[] = [];
    const onToast = (e: Event) => {
      const detail = (e as CustomEvent<{ text: string; tone?: ToastTone }>).detail;
      if (!detail?.text) return;
      const id = nextIdRef.current++;
      const tone = detail.tone || 'ok';
      setItems((prev) => [...prev.slice(-2), { id, text: detail.text, tone }]);

      const tLeave = window.setTimeout(() => {
        setItems((prev) => prev.map((it) => (it.id === id ? { ...it, leaving: true } : it)));
      }, 2100);
      const tRemove = window.setTimeout(() => {
        setItems((prev) => prev.filter((it) => it.id !== id));
      }, 2380);
      timers.push(tLeave, tRemove);
    };

    window.addEventListener(TOAST_EVENT, onToast);
    return () => {
      window.removeEventListener(TOAST_EVENT, onToast);
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, []);

  if (items.length === 0) return null;

  return (
    <div className="nm-toast-stack" role="status" aria-live="polite">
      {items.map((item) => (
        <div key={item.id} className={`nm-toast-pill tone-${item.tone} ${item.leaving ? 'is-leaving' : ''}`}>
          {item.tone === 'ok' ? (
            <SuccessCheck size={14} className="nm-toast-icon" />
          ) : (
            <span className="nm-toast-dot" />
          )}
          <span>{item.text}</span>
        </div>
      ))}
    </div>
  );
}

interface TipState {
  text: string;
  x: number;
  y: number;
  placement: 'top' | 'bottom';
}

export function BentoTooltipHost() {
  const [tip, setTip] = useState<TipState | null>(null);
  const timerRef = useRef<number>(0);
  const targetRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const restoreTitle = () => {
      const el = targetRef.current;
      if (!el) return;
      const cached = el.getAttribute('data-nm-saved-title');
      if (cached !== null) {
        el.setAttribute('title', cached);
        el.removeAttribute('data-nm-saved-title');
      }
      targetRef.current = null;
    };

    const hideAll = () => {
      window.clearTimeout(timerRef.current);
      restoreTitle();
      setTip(null);
    };

    const showFor = (el: HTMLElement, rawText: string) => {
      const clean = rawText.trim();
      if (!clean) return;
      window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        if (!document.body.contains(el)) return;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) return;
        const placement: 'top' | 'bottom' = rect.top > 56 ? 'top' : 'bottom';
        const cx = Math.max(88, Math.min(window.innerWidth - 88, rect.left + rect.width / 2));
        const y = placement === 'top' ? rect.top - 8 : rect.bottom + 8;
        setTip({ text: clean, x: cx, y, placement });
      }, 150);
    };

    const onMouseOver = (e: MouseEvent) => {
      const rawTarget = e.target as HTMLElement | null;
      if (!rawTarget || typeof rawTarget.closest !== 'function') return;
      const host = rawTarget.closest('[data-tip], [title]') as HTMLElement | null;
      if (!host || host.closest('[data-no-tip]') || host.tagName === 'OPTION' || host.namespaceURI === 'http://www.w3.org/2000/svg') {
        hideAll();
        return;
      }
      if (host === targetRef.current) return;

      hideAll();
      const dataTip = host.getAttribute('data-tip');
      const nativeTitle = host.getAttribute('title');
      const text = dataTip || nativeTitle || '';
      if (!text) return;

      if (nativeTitle) {
        host.setAttribute('data-nm-saved-title', nativeTitle);
        host.removeAttribute('title');
      }
      targetRef.current = host;
      showFor(host, text);
    };

    const onMouseOut = (e: MouseEvent) => {
      const cur = targetRef.current;
      if (!cur) return;
      const rel = e.relatedTarget as Node | null;
      if (rel && cur.contains(rel)) return;
      hideAll();
    };

    document.addEventListener('mouseover', onMouseOver, true);
    document.addEventListener('mouseout', onMouseOut, true);
    window.addEventListener('mousedown', hideAll, true);
    window.addEventListener('wheel', hideAll, true);
    window.addEventListener('keydown', hideAll, true);
    window.addEventListener('blur', hideAll);
    return () => {
      hideAll();
      document.removeEventListener('mouseover', onMouseOver, true);
      document.removeEventListener('mouseout', onMouseOut, true);
      window.removeEventListener('mousedown', hideAll, true);
      window.removeEventListener('wheel', hideAll, true);
      window.removeEventListener('keydown', hideAll, true);
      window.removeEventListener('blur', hideAll);
    };
  }, []);

  if (!tip) return null;

  return (
    <div
      className={`nm-floating-tip is-${tip.placement}`}
      style={{ left: `${tip.x}px`, top: `${tip.y}px` }}
      role="tooltip"
    >
      {tip.text}
    </div>
  );
}
