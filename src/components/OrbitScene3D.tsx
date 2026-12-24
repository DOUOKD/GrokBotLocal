import React, { useEffect, useRef, useState } from 'react';

export interface OrbitNode {
  id: string;
  name: string;
  engine: string;
  color: string;
  isHost: boolean;
  busy: boolean;
}

interface Props {
  nodes: OrbitNode[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

type RGB = [number, number, number];

function hexToRgb(hex: string): RGB {
  let h = String(hex || '').replace('#', '').trim();
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return [198, 97, 63];
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function shade(rgb: RGB, amt: number): RGB {
  const t = amt >= 0 ? 255 : 0;
  const k = Math.abs(amt);
  return [
    Math.round(rgb[0] + (t - rgb[0]) * k),
    Math.round(rgb[1] + (t - rgb[1]) * k),
    Math.round(rgb[2] + (t - rgb[2]) * k)
  ];
}

const rgbStr = (c: RGB, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

const PALETTE = {
  light: {
    ink: '#1f1e1d',
    muted: '#6b675c',
    line: '60,56,48',
    accent: '#c6613f',
    accentRgb: [198, 97, 63] as RGB,
    busy: '#2f7d4f',
    busyRgb: [47, 125, 79] as RGB,
    labelBg: 'rgba(255,253,248,0.96)',
    labelBorder: '#b9b3a0',
    glow: 'rgba(198,97,63,0.16)',
    shadow: 'rgba(60,40,20,0.20)'
  },
  dark: {
    ink: '#faf9f5',
    muted: '#c5c1b2',
    line: '250,249,245',
    accent: '#e58a66',
    accentRgb: [229, 138, 102] as RGB,
    busy: '#5cc489',
    busyRgb: [92, 196, 137] as RGB,
    labelBg: 'rgba(48,48,46,0.96)',
    labelBorder: '#6a675f',
    glow: 'rgba(229,138,102,0.22)',
    shadow: 'rgba(0,0,0,0.45)'
  }
};

const DEFAULT_VIEW = { yaw: 0.55, pitch: 0.42, zoom: 1 };

export function OrbitScene3D({ nodes, selectedId, onSelect }: Props) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const propsRef = useRef({ nodes, selectedId });
  propsRef.current = { nodes, selectedId };
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const view = useRef({
    yaw: DEFAULT_VIEW.yaw,
    pitch: DEFAULT_VIEW.pitch,
    zoom: DEFAULT_VIEW.zoom,
    auto: true,
    dragging: false,
    moved: 0,
    lastX: 0,
    lastY: 0,
    hoverId: null as string | null
  });
  const hits = useRef<{ id: string; x: number; y: number; r: number }[]>([]);
  const [auto, setAuto] = useState(true);

  useEffect(() => {
    view.current.auto = auto;
  }, [auto]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let raf = 0;
    let w = 300;
    let h = 300;
    let dpr = window.devicePixelRatio || 1;

    const resize = () => {
      const r = wrap.getBoundingClientRect();
      w = Math.max(240, r.width);
      h = Math.max(240, r.height);
      dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(wrap);

    const F = 5;
    const project = (x: number, y: number, z: number, unit: number) => {
      const v = view.current;
      const cy = Math.cos(v.yaw);
      const sy = Math.sin(v.yaw);
      const x1 = x * cy + z * sy;
      const z1 = -x * sy + z * cy;
      const cp = Math.cos(v.pitch);
      const sp = Math.sin(v.pitch);
      const y1 = y * cp + z1 * sp;
      const z2 = -y * sp + z1 * cp;
      const s = F / (F + z2);
      return { x: w / 2 + x1 * unit * s, y: h / 2 - y1 * unit * s - h * 0.015, z: z2, s };
    };

    const drawPoly = (pts: { x: number; y: number }[], close = true) => {
      ctx.beginPath();
      pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      if (close) ctx.closePath();
      ctx.stroke();
    };

    const draw = (t: number) => {
      const dark = document.documentElement.dataset.theme === 'dark';
      const P = dark ? PALETTE.dark : PALETTE.light;
      const v = view.current;
      const { nodes: ns, selectedId: sel } = propsRef.current;
      const unit = Math.min(w, h) * 0.335 * v.zoom;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const glow = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, unit * 2.1);
      glow.addColorStop(0, P.glow);
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, w, h);

      // ground grid
      const gy = -0.62;
      ctx.lineWidth = 1;
      for (const rad of [0.55, 1.05, 1.45]) {
        const pts: { x: number; y: number }[] = [];
        for (let i = 0; i < 72; i += 1) {
          const a = (i / 72) * Math.PI * 2;
          const p = project(Math.cos(a) * rad, gy, Math.sin(a) * rad, unit);
          pts.push({ x: p.x, y: p.y });
        }
        ctx.strokeStyle = `rgba(${P.line},${rad === 1.05 ? 0.3 : 0.17})`;
        drawPoly(pts);
      }
      for (let i = 0; i < 12; i += 1) {
        const a = (i / 12) * Math.PI * 2;
        const p0 = project(0, gy, 0, unit);
        const p1 = project(Math.cos(a) * 1.45, gy, Math.sin(a) * 1.45, unit);
        ctx.strokeStyle = `rgba(${P.line},0.1)`;
        drawPoly([p0, p1], false);
      }

      // orbit ring (dashed, accent)
      ctx.save();
      ctx.setLineDash([7, 6]);
      ctx.lineDashOffset = -t * 14;
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = rgbStr(P.accentRgb, 0.55);
      const ring: { x: number; y: number }[] = [];
      for (let i = 0; i < 96; i += 1) {
        const a = (i / 96) * Math.PI * 2;
        const p = project(Math.cos(a) * 1.05, 0, Math.sin(a) * 1.05, unit);
        ring.push({ x: p.x, y: p.y });
      }
      drawPoly(ring);
      ctx.restore();

      // layout
      const host = ns.find((n) => n.isHost) || null;
      const sats = ns.filter((n) => !host || n.id !== host.id);
      type Placed = { n: OrbitNode; x: number; y: number; z: number };
      const placed: Placed[] = [];
      if (host) placed.push({ n: host, x: 0, y: 0.04 * Math.sin(t * 1.1), z: 0 });
      sats.forEach((n, i) => {
        const a = sats.length === 1 ? 0.6 : (i / sats.length) * Math.PI * 2;
        const yBase = ((i % 3) - 1) * 0.22;
        placed.push({
          n,
          x: Math.cos(a) * 1.05,
          y: yBase + 0.045 * Math.sin(t * 1.2 + i * 1.7),
          z: Math.sin(a) * 1.05
        });
      });
      const proj = placed.map((p) => ({ ...p, pr: project(p.x, p.y, p.z, unit) }));
      const hostP = proj.find((p) => host && p.n.id === host.id) || null;

      // edges
      if (hostP) {
        for (const p of proj) {
          if (p === hostP) continue;
          const busy = p.n.busy;
          ctx.lineWidth = busy ? 2.6 : 1.4;
          ctx.strokeStyle = busy ? rgbStr(P.busyRgb, 0.9) : `rgba(${P.line},0.34)`;
          ctx.beginPath();
          ctx.moveTo(hostP.pr.x, hostP.pr.y);
          ctx.lineTo(p.pr.x, p.pr.y);
          ctx.stroke();
          if (busy) {
            for (let k = 0; k < 3; k += 1) {
              const u = (t * 0.6 + k / 3) % 1;
              const q = project(
                hostP.x + (p.x - hostP.x) * u,
                hostP.y + (p.y - hostP.y) * u,
                hostP.z + (p.z - hostP.z) * u,
                unit
              );
              ctx.save();
              ctx.shadowColor = P.busy;
              ctx.shadowBlur = 10;
              ctx.fillStyle = P.busy;
              ctx.beginPath();
              ctx.arc(q.x, q.y, 3.6 * q.s, 0, Math.PI * 2);
              ctx.fill();
              ctx.restore();
            }
          }
        }
      }

      // nodes (far -> near)
      const order = [...proj].sort((a, b) => b.pr.z - a.pr.z);
      hits.current = [];
      for (const p of order) {
        const n = p.n;
        const rr = (n.isHost ? 0.27 : 0.19) * unit * p.pr.s * (v.hoverId === n.id ? 1.08 : 1);
        const alpha = clamp(0.5 + 0.25 * p.pr.s, 0.62, 1);

        // ground shadow
        const sh = project(p.x, gy, p.z, unit);
        ctx.fillStyle = P.shadow;
        ctx.beginPath();
        ctx.ellipse(sh.x, sh.y, rr * 0.9, rr * 0.28, 0, 0, Math.PI * 2);
        ctx.fill();

        ctx.save();
        ctx.globalAlpha = alpha;
        const base = hexToRgb(n.color);
        const g = ctx.createRadialGradient(p.pr.x - rr * 0.36, p.pr.y - rr * 0.42, rr * 0.08, p.pr.x, p.pr.y, rr);
        g.addColorStop(0, rgbStr(shade(base, 0.62)));
        g.addColorStop(0.5, rgbStr(base));
        g.addColorStop(1, rgbStr(shade(base, -0.5)));

        if (n.busy) {
          const pulse = 1.28 + 0.12 * Math.sin(t * 4.2);
          ctx.strokeStyle = rgbStr(P.busyRgb, 0.55);
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.arc(p.pr.x, p.pr.y, rr * pulse, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(p.pr.x, p.pr.y, rr, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.38)';
        ctx.lineWidth = 1.2;
        ctx.stroke();

        // specular
        ctx.fillStyle = 'rgba(255,255,255,0.5)';
        ctx.beginPath();
        ctx.ellipse(p.pr.x - rr * 0.34, p.pr.y - rr * 0.42, rr * 0.22, rr * 0.13, -0.7, 0, Math.PI * 2);
        ctx.fill();

        // initial
        ctx.fillStyle = '#ffffff';
        ctx.font = `700 ${Math.round(rr * 0.78)}px Georgia, "Microsoft YaHei UI", serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText((n.name || '?').slice(0, 1).toUpperCase(), p.pr.x, p.pr.y + rr * 0.04);
        ctx.restore();

        if (sel === n.id) {
          ctx.strokeStyle = P.accent;
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.arc(p.pr.x, p.pr.y, rr + 7, 0, Math.PI * 2);
          ctx.stroke();
        }
        hits.current.push({ id: n.id, x: p.pr.x, y: p.pr.y, r: rr * 1.15 });
      }

      // labels (always on top, readable)
      for (const p of order) {
        const n = p.n;
        const rr = (n.isHost ? 0.27 : 0.19) * unit * p.pr.s;
        const title = n.name;
        const sub = `${n.engine} · ${n.busy ? '执行中' : '空闲'}`;
        ctx.font = '700 13px "Segoe UI", "Microsoft YaHei UI", sans-serif';
        const tw = ctx.measureText(title).width;
        ctx.font = '600 11px "Segoe UI", "Microsoft YaHei UI", sans-serif';
        const sw = ctx.measureText(sub).width;
        const bw = Math.max(tw, sw) + 18;
        const bh = 38;
        const bx = p.pr.x - bw / 2;
        const by = p.pr.y + rr + 10;
        ctx.fillStyle = P.labelBg;
        ctx.strokeStyle = n.busy ? P.busy : P.labelBorder;
        ctx.lineWidth = n.busy ? 1.8 : 1.2;
        ctx.beginPath();
        const rad = 9;
        ctx.moveTo(bx + rad, by);
        ctx.arcTo(bx + bw, by, bx + bw, by + bh, rad);
        ctx.arcTo(bx + bw, by + bh, bx, by + bh, rad);
        ctx.arcTo(bx, by + bh, bx, by, rad);
        ctx.arcTo(bx, by, bx + bw, by, rad);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = P.ink;
        ctx.font = '700 13px "Segoe UI", "Microsoft YaHei UI", sans-serif';
        ctx.fillText(title, p.pr.x, by + 16);
        ctx.fillStyle = n.busy ? P.busy : P.muted;
        ctx.font = '600 11px "Segoe UI", "Microsoft YaHei UI", sans-serif';
        ctx.fillText(sub, p.pr.x, by + 31);
      }
    };

    let lastNow = performance.now();
    const t0 = lastNow;
    const frame = (now: number) => {
      const dt = Math.min(48, Math.max(0, now - lastNow));
      lastNow = now;
      const v = view.current;
      if (v.auto && !v.dragging) v.yaw += dt * 0.00021;
      draw((now - t0) / 1000);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);

    const pointerPos = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const hitAt = (x: number, y: number) => {
      let best: { id: string; d: number } | null = null;
      for (const hh of hits.current) {
        const d = Math.hypot(hh.x - x, hh.y - y);
        if (d <= hh.r && (!best || d < best.d)) best = { id: hh.id, d };
      }
      return best ? best.id : null;
    };

    const onDown = (e: PointerEvent) => {
      const v = view.current;
      v.dragging = true;
      v.moved = 0;
      v.lastX = e.clientX;
      v.lastY = e.clientY;
      try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
      canvas.style.cursor = 'grabbing';
    };
    const onMove = (e: PointerEvent) => {
      const v = view.current;
      if (v.dragging) {
        const dx = e.clientX - v.lastX;
        const dy = e.clientY - v.lastY;
        v.lastX = e.clientX;
        v.lastY = e.clientY;
        v.moved += Math.abs(dx) + Math.abs(dy);
        v.yaw += dx * 0.008;
        v.pitch = clamp(v.pitch + dy * 0.006, -0.15, 1.2);
      } else {
        const pos = pointerPos(e);
        const id = hitAt(pos.x, pos.y);
        v.hoverId = id;
        canvas.style.cursor = id ? 'pointer' : 'grab';
      }
    };
    const onUp = (e: PointerEvent) => {
      const v = view.current;
      const wasClick = v.dragging && v.moved < 5;
      v.dragging = false;
      try { canvas.releasePointerCapture(e.pointerId); } catch (err) {}
      canvas.style.cursor = v.hoverId ? 'pointer' : 'grab';
      if (wasClick) {
        const pos = pointerPos(e);
        const id = hitAt(pos.x, pos.y);
        if (id) onSelectRef.current(id);
      }
    };
    const onLeave = () => {
      view.current.hoverId = null;
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const v = view.current;
      v.zoom = clamp(v.zoom * (e.deltaY < 0 ? 1.08 : 0.926), 0.6, 1.8);
    };

    canvas.style.cursor = 'grab';
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointerleave', onLeave);
    canvas.addEventListener('wheel', onWheel, { passive: false });

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('wheel', onWheel);
    };
  }, []);

  return (
    <div ref={wrapRef} className="wb-3d-wrap">
      <canvas ref={canvasRef} className="wb-3d-canvas" />
      <div className="wb-3d-controls">
        <button type="button" onClick={() => setAuto((a) => !a)}>
          {auto ? '⏸ 暂停旋转' : '▶ 自动旋转'}
        </button>
        <button
          type="button"
          onClick={() => {
            const v = view.current;
            v.yaw = DEFAULT_VIEW.yaw;
            v.pitch = DEFAULT_VIEW.pitch;
            v.zoom = DEFAULT_VIEW.zoom;
          }}
        >
          ⟲ 重置视角
        </button>
      </div>
      <div className="wb-3d-hint">拖拽旋转 · 滚轮缩放 · 点击球体查看详情</div>
      <div className="wb-3d-legend">
        <span><i className="lg-busy" /> 执行中（光点沿连线流动）</span>
        <span><i className="lg-idle" /> 空闲</span>
      </div>
    </div>
  );
}
