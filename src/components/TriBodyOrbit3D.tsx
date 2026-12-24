import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Bot, PlanetPresetId } from '../types';
import { getPlanetMeta, PLANET_PRESETS } from '../utils/agentPresets';
import { TriBodyNodeData, TriBodySnapshot } from '../utils/tribodyProjector';

export type WorkbenchSkin = 'bento' | 'soot' | 'ivory' | 'ios' | 'obsidian' | 'cinema' | 'glass' | 'claude';

interface Props {
  snapshot: TriBodySnapshot;
  standalone?: boolean;
  skin?: WorkbenchSkin;
  onSelectBot?: (botId: string) => void;
  onUpdateBot?: (botId: string, patch: Partial<Bot>) => void;
}

interface ProjectedPoint {
  x: number;
  y: number;
  z: number;
  scale: number;
}

function hash3(x: number, y: number, z: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453123;
  return n - Math.floor(n);
}

function noise3(x: number, y: number, z: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const c000 = hash3(ix, iy, iz), c100 = hash3(ix + 1, iy, iz);
  const c010 = hash3(ix, iy + 1, iz), c110 = hash3(ix + 1, iy + 1, iz);
  const c001 = hash3(ix, iy, iz + 1), c101 = hash3(ix + 1, iy, iz + 1);
  const c011 = hash3(ix, iy + 1, iz + 1), c111 = hash3(ix + 1, iy + 1, iz + 1);
  return lerp(
    lerp(lerp(c000, c100, ux), lerp(c010, c110, ux), uy),
    lerp(lerp(c001, c101, ux), lerp(c011, c111, ux), uy),
    uz
  );
}

function fbm(x: number, y: number, z: number, oct = 4): number {
  let v = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < oct; i++) {
    v += amp * noise3(x * freq, y * freq, z * freq);
    freq *= 2.05;
    amp *= 0.5;
  }
  return v;
}

const bezier = (a: [number, number, number], c: [number, number, number], b: [number, number, number]) => (t: number): [number, number, number] => {
  const u = 1 - t;
  return [
    u * u * a[0] + 2 * u * t * c[0] + t * t * b[0],
    u * u * a[1] + 2 * u * t * c[1] + t * t * b[1],
    u * u * a[2] + 2 * u * t * c[2] + t * t * b[2]
  ];
};

const ringPath = (center: [number, number, number], r: number, tilt: number, turn = 0) => (t: number): [number, number, number] => {
  const a = t * Math.PI * 2;
  const x = Math.cos(a) * r;
  const z0 = Math.sin(a) * r;
  const y = z0 * Math.sin(tilt);
  const z = z0 * Math.cos(tilt);
  return [
    center[0] + x * Math.cos(turn) - z * Math.sin(turn),
    center[1] + y,
    center[2] + x * Math.sin(turn) + z * Math.cos(turn)
  ];
};

// 8 distinct procedural equirectangular 3D planet textures
function buildEquirectTexture(preset: PlanetPresetId): HTMLCanvasElement {
  const W = 512;
  const H = 256;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(W, H);

  for (let py = 0; py < H; py++) {
    const v = py / (H - 1);
    const phi = (v - 0.5) * Math.PI;
    const cosPhi = Math.cos(phi);
    const sinPhi = Math.sin(phi);
    for (let px = 0; px < W; px++) {
      const u = px / W;
      const theta = u * Math.PI * 2;
      const sx = cosPhi * Math.cos(theta) * 2.2;
      const sy = sinPhi * 2.2;
      const sz = cosPhi * Math.sin(theta) * 2.2;

      let R = 40, G = 110, B = 210, A = 128;
      if (preset === 'earth') {
        const elev = fbm(sx + 1.4, sy - 0.5, sz + 2.1, 5);
        const cloud = fbm(sx * 1.6 + 4.3, sy * 2.1, sz * 1.6 + 1.1, 3);
        const ice = Math.abs(sinPhi) + (elev - 0.5) * 0.25 > 0.86;
        if (ice) {
          R = 235; G = 244; B = 255; A = 160;
        } else if (elev > 0.52) {
          const land = (elev - 0.52) / 0.48;
          R = 36 + land * 148;
          G = 104 + land * 82;
          B = 56 + land * 54;
          const city = fbm(sx * 5.2, sy * 5.2, sz * 5.2, 2);
          A = city > 0.63 ? Math.min(255, 195 + Math.round((city - 0.63) * 220)) : 140;
        } else {
          const depth = elev / 0.52;
          R = 8 + depth * 22;
          G = 50 + depth * 85;
          B = 142 + depth * 95;
          A = 40;
        }
        if (cloud > 0.55) {
          const ca = Math.min(0.82, (cloud - 0.55) * 2.6);
          R = R * (1 - ca) + 245 * ca;
          G = G * (1 - ca) + 248 * ca;
          B = B * (1 - ca) + 255 * ca;
        }
      } else if (preset === 'saturn') {
        const turb = fbm(sx * 1.2, sy * 3.8, sz * 1.2, 4);
        const band = 0.5 + 0.5 * Math.sin(sinPhi * 12.0 + turb * 5.5);
        R = 165 + band * 82;
        G = 112 + band * 70;
        B = 60 + band * 45;
        A = Math.round(90 + band * 90);
      } else if (preset === 'mars') {
        const dust = fbm(sx * 2.1, sy * 2.1, sz * 2.1, 5);
        const crater = fbm(sx * 5.0, sy * 5.0, sz * 5.0, 2);
        R = 178 + dust * 60 - crater * 24;
        G = 68 + dust * 44 - crater * 14;
        B = 38 + dust * 26;
        A = 140;
      } else if (preset === 'emerald') {
        const turb = fbm(sx * 1.4, sy * 3.6, sz * 1.4, 4);
        const band = 0.5 + 0.5 * Math.sin(sinPhi * 10.0 + turb * 5.0);
        R = 16 + band * 44;
        G = 132 + band * 102;
        B = 104 + band * 78;
        A = 100;
      } else if (preset === 'amethyst') {
        const cry = fbm(sx * 1.8, sy * 2.4, sz * 1.8, 4);
        R = 118 + cry * 96;
        G = 52 + cry * 64;
        B = 182 + cry * 72;
        A = 120;
      } else if (preset === 'obsidian_lava') {
        const rock = fbm(sx * 2.4, sy * 2.4, sz * 2.4, 4);
        const crack = Math.abs(fbm(sx * 3.6 + 2.0, sy * 3.6, sz * 3.6, 3) - 0.5);
        if (crack < 0.045) {
          R = 255; G = 125; B = 28; A = 235;
        } else {
          R = 24 + rock * 32;
          G = 22 + rock * 26;
          B = 26 + rock * 28;
          A = 130;
        }
      } else if (preset === 'ice') {
        const ridge = fbm(sx * 2.6, sy * 2.6, sz * 2.6, 4);
        R = 155 + ridge * 92;
        G = 215 + ridge * 38;
        B = 238 + ridge * 17;
        A = 50; // glossy ice
      } else {
        // solar plasma
        const flare = fbm(sx * 3.0, sy * 3.0, sz * 3.0, 5);
        R = 225 + flare * 30;
        G = 110 + flare * 130;
        B = 18 + flare * 60;
        A = 230;
      }

      const idx = (py * W + px) * 4;
      img.data[idx] = Math.min(255, Math.max(0, R));
      img.data[idx + 1] = Math.min(255, Math.max(0, G));
      img.data[idx + 2] = Math.min(255, Math.max(0, B));
      img.data[idx + 3] = Math.min(255, Math.max(0, A));
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

interface GLPlanetRenderer {
  canvas: HTMLCanvasElement;
  render: (
    preset: PlanetPresetId,
    yaw: number,
    pitch: number,
    spin: number,
    atmoRgb: [number, number, number],
    sunWorld: [number, number, number],
    ambient: number
  ) => HTMLCanvasElement;
  dispose: () => void;
}

function createGLPlanetRenderer(): GLPlanetRenderer | null {
  const glCanvas = document.createElement('canvas');
  glCanvas.width = 256;
  glCanvas.height = 256;
  const gl = glCanvas.getContext('webgl', { alpha: true, premultipliedAlpha: false, antialias: true });
  if (!gl) return null;

  const vsSrc = `
    attribute vec2 a_pos;
    varying vec2 v_uv;
    void main() {
      v_uv = a_pos;
      gl_Position = vec4(a_pos, 0.0, 1.0);
    }
  `;
  const fsSrc = `
    precision highp float;
    varying vec2 v_uv;
    uniform sampler2D u_tex;
    uniform float u_yaw;
    uniform float u_pitch;
    uniform float u_spin;
    uniform vec3 u_sunWorld;
    uniform vec3 u_atmo;
    uniform float u_ambient;
    uniform float u_isEarth;
    uniform float u_isEmissive;

    vec3 rotY(vec3 p, float a) {
      float c = cos(a), s = sin(a);
      return vec3(p.x * c + p.z * s, p.y, -p.x * s + p.z * c);
    }
    vec3 rotX(vec3 p, float a) {
      float c = cos(a), s = sin(a);
      return vec3(p.x, p.y * c - p.z * s, p.y * s + p.z * c);
    }

    void main() {
      vec2 p = v_uv * 1.08;
      float r2 = dot(p, p);
      if (r2 > 1.0) discard;
      float nz = sqrt(1.0 - r2);
      vec3 nView = vec3(p.x, p.y, nz);
      vec3 nWorld = rotY(rotX(nView, -u_pitch), -u_yaw);
      vec3 nLocal = rotY(nWorld, -u_spin);

      float u = atan(nLocal.z, nLocal.x) / 6.2831853 + 0.5;
      float v = 0.5 - asin(clamp(nLocal.y, -1.0, 1.0)) / 3.14159265;

      vec4 texel = texture2D(u_tex, vec2(u, v));
      vec3 albedo = texel.rgb;
      float mask = texel.a;

      vec3 sun = normalize(u_sunWorld);
      float ndotl = dot(nWorld, sun);
      float diffuse = u_isEmissive > 0.5 ? 0.92 : (u_ambient + (1.0 - u_ambient) * pow(max(0.0, ndotl), 0.85));

      float terminator = exp(-pow(ndotl * 4.2, 2.0));
      vec3 termCol = vec3(0.95, 0.35, 0.08) * terminator * 0.24 * (1.0 - u_isEmissive);

      vec3 sunView = normalize(rotX(rotY(sun, u_yaw), u_pitch));
      vec3 halfVec = normalize(sunView + vec3(0.0, 0.0, 1.0));
      float specStrength = mask < 0.25 ? 0.72 : 0.10;
      float spec = pow(max(0.0, dot(nView, halfVec)), 36.0) * specStrength * step(0.0, ndotl) * (1.0 - u_isEmissive);

      vec3 cityLights = vec3(0.0);
      if (u_isEarth > 0.5 && mask > 0.74 && ndotl < -0.04) {
        float nightFade = clamp((-ndotl - 0.04) * 3.5, 0.0, 1.0);
        cityLights = vec3(1.0, 0.76, 0.34) * nightFade * ((mask - 0.74) * 3.8);
      } else if (u_isEmissive < 0.5 && mask > 0.88) {
        // Lava cracks glow even on night side
        cityLights = albedo * 0.95;
      }

      float fresnel = pow(1.0 - nz, 3.0) * (0.28 + 0.72 * clamp(ndotl + 0.35, 0.0, 1.0));
      vec3 color = albedo * diffuse + termCol + vec3(spec) + cityLights + u_atmo * fresnel * 0.95;
      float edgeAA = smoothstep(1.0, 0.975, sqrt(r2));
      gl_FragColor = vec4(clamp(color, 0.0, 1.0), edgeAA);
    }
  `;

  const compile = (type: number, src: string) => {
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    return sh;
  };
  const prog = gl.createProgram()!;
  gl.attachShader(prog, compile(gl.VERTEX_SHADER, vsSrc));
  gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fsSrc));
  gl.linkProgram(prog);
  gl.useProgram(prog);

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const aPos = gl.getAttribLocation(prog, 'a_pos');
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

  const texCache = new Map<PlanetPresetId, WebGLTexture>();
  const getTex = (preset: PlanetPresetId) => {
    let tex = texCache.get(preset);
    if (!tex) {
      const srcCanvas = buildEquirectTexture(preset);
      tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, srcCanvas);
      texCache.set(preset, tex);
    }
    return tex;
  };

  return {
    canvas: glCanvas,
    render(preset, yaw, pitch, spin, atmoRgb, sunWorld, ambient) {
      gl.viewport(0, 0, 256, 256);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, getTex(preset));
      gl.uniform1i(gl.getUniformLocation(prog, 'u_tex'), 0);
      gl.uniform1f(gl.getUniformLocation(prog, 'u_yaw'), yaw);
      gl.uniform1f(gl.getUniformLocation(prog, 'u_pitch'), pitch);
      gl.uniform1f(gl.getUniformLocation(prog, 'u_spin'), spin);
      gl.uniform3fv(gl.getUniformLocation(prog, 'u_sunWorld'), sunWorld);
      gl.uniform3fv(gl.getUniformLocation(prog, 'u_atmo'), atmoRgb);
      gl.uniform1f(gl.getUniformLocation(prog, 'u_ambient'), ambient);
      gl.uniform1f(gl.getUniformLocation(prog, 'u_isEarth'), preset === 'earth' ? 1.0 : 0.0);
      gl.uniform1f(gl.getUniformLocation(prog, 'u_isEmissive'), preset === 'solar' ? 1.0 : 0.0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      return glCanvas;
    },
    dispose() {
      texCache.forEach((t) => gl.deleteTexture(t));
      texCache.clear();
      gl.deleteProgram(prog);
      gl.deleteBuffer(buf);
    }
  };
}

export function TriBodyOrbit3D({ snapshot, standalone = false, skin = 'obsidian', onSelectBot, onUpdateBot }: Props) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [nodeCoords, setNodeCoords] = useState<Record<string, { x: number; y: number }>>({});

  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const selectedRef = useRef(selectedId);
  selectedRef.current = selectedId;
  const skinRef = useRef(skin);
  skinRef.current = skin;

  const cameraRef = useRef({
    yaw: -0.68,
    pitch: 0.22,
    zoom: 1.0,
    panX: 0,
    panY: 0,
    velocity: 0,
    tiltVelocity: 0,
    clock: 0,
    suppressClick: false
  });

  const glowRef = useRef<Map<string, HTMLCanvasElement>>(new Map());

  const selectedNode: TriBodyNodeData | null = useMemo(
    () => (selectedId ? snapshot.nodes.find((n) => n.id === selectedId) || null : null),
    [selectedId, snapshot.nodes]
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (!canvas || !stage) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const glRenderer = createGLPlanetRenderer();
    let rafId = 0;
    let lastTs = performance.now();
    let drag: { x: number; y: number; mode: 'rotate' | 'pan' } | null = null;
    let lastHitPoints: Array<{ id: string; x: number; y: number; r: number }> = [];

    const getGlowSprite = (color: string) => {
      let s = glowRef.current.get(color);
      if (!s) {
        s = document.createElement('canvas');
        s.width = 32;
        s.height = 32;
        const gctx = s.getContext('2d')!;
        const grad = gctx.createRadialGradient(16, 16, 0, 16, 16, 16);
        grad.addColorStop(0, '#ffffff');
        grad.addColorStop(0.28, color);
        grad.addColorStop(1, 'transparent');
        gctx.fillStyle = grad;
        gctx.fillRect(0, 0, 32, 32);
        glowRef.current.set(color, s);
      }
      return s;
    };

    const project = (pt: [number, number, number], w: number, h: number): ProjectedPoint => {
      const cam = cameraRef.current;
      const cosY = Math.cos(cam.yaw);
      const sinY = Math.sin(cam.yaw);
      const cosP = Math.cos(cam.pitch);
      const sinP = Math.sin(cam.pitch);
      const baseScale = Math.min(w, h) * (standalone ? 0.22 : 0.198) * cam.zoom;
      const x1 = pt[0] * cosY + pt[2] * sinY;
      const z1 = -pt[0] * sinY + pt[2] * cosY;
      const y2 = pt[1] * cosP - z1 * sinP;
      const z2 = pt[1] * sinP + z1 * cosP;
      const depth = 9 - z2;
      const scale = (9 / Math.max(1.2, depth)) * baseScale;
      return {
        x: w / 2 + cam.panX + x1 * scale,
        y: h / 2 + cam.panY - y2 * scale,
        z: z2,
        scale
      };
    };

    const glowDot = (p: ProjectedPoint, r: number, color: string, alpha = 1) => {
      const sprite = getGlowSprite(color);
      const sz = r * 4.2;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.drawImage(sprite, p.x - sz / 2, p.y - sz / 2, sz, sz);
      ctx.restore();
    };

    const drawCurve = (
      fn: (t: number) => [number, number, number],
      w: number,
      h: number,
      color: string,
      opts: { alpha?: number; width?: number; dashed?: boolean; samples?: number } = {}
    ) => {
      const samples = opts.samples ?? 44;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.globalAlpha = opts.alpha ?? 0.5;
      ctx.lineWidth = opts.width ?? 1.2;
      if (opts.dashed) ctx.setLineDash([4, 5]);
      ctx.beginPath();
      for (let i = 0; i <= samples; i++) {
        const pt = project(fn(i / samples), w, h);
        if (i === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }
      ctx.stroke();
      ctx.restore();
    };

    const drawFrame = (now: number) => {
      const dt = Math.min(48, now - lastTs);
      lastTs = now;
      const cam = cameraRef.current;
      if (!pausedRef.current) {
        cam.clock += dt;
        if (!drag) {
          cam.yaw += dt * 0.00018 + cam.velocity;
          cam.pitch = Math.max(-1.05, Math.min(1.05, cam.pitch + cam.tiltVelocity));
          const damp = Math.pow(0.92, dt / 16.667);
          cam.velocity *= damp;
          cam.tiltVelocity *= damp;
        }
      }

      const rect = stage.getBoundingClientRect();
      const w = Math.max(320, rect.width);
      const h = Math.max(260, rect.height);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const curSkin = skinRef.current;
      const isLightSkin = curSkin === 'bento' || curSkin === 'ivory' || curSkin === 'ios' || curSkin === 'claude';
      const snap = snapshotRef.current;
      const sunWorld: [number, number, number] = curSkin === 'cinema' ? [-0.72, 0.36, 0.59] : [-0.60, 0.42, 0.68];

      if (!isLightSkin) {
        const sunG = ctx.createRadialGradient(w * 0.08, h * 0.1, 2, w * 0.08, h * 0.1, Math.max(w, h) * 0.42);
        sunG.addColorStop(0, 'rgba(255, 248, 220, 0.34)');
        sunG.addColorStop(0.2, curSkin === 'cinema' ? 'rgba(245, 158, 11, 0.12)' : 'rgba(56, 189, 248, 0.08)');
        sunG.addColorStop(1, 'transparent');
        ctx.fillStyle = sunG;
        ctx.fillRect(0, 0, w, h);

        for (let i = 0; i < 85; i++) {
          const sx = hash3(i, 1, 2) * w;
          const sy = hash3(3, i, 4) * h;
          const sr = hash3(i, 5, 6) * 1.3 + 0.25;
          ctx.fillStyle = `rgba(255,255,255,${(0.14 + hash3(i, 7, 8) * 0.55).toFixed(2)})`;
          ctx.beginPath();
          ctx.arc(sx, sy, sr, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Compute dynamic 3D orbital positions for ANY number of Agents (1 Hub + N-1 satellites)
      const hubCenter: [number, number, number] = [0, -0.30, 0];
      const nodes = snap.nodes;
      const satCount = Math.max(1, nodes.length - 1);
      const posMap = new Map<string, [number, number, number]>();

      nodes.forEach((n, idx) => {
        if (idx === 0) {
          posMap.set(n.id, hubCenter);
          return;
        }
        const k = idx - 1;
        const orbitR = 1.24 + Math.floor(k / 2) * 0.26;
        const tilt = k === 0 ? 0.06 : k === 1 ? 1.12 : (k % 2 === 0 ? -0.62 : 0.72);
        const turn = k * 0.85;
        const trackFn = ringPath(hubCenter, orbitR, tilt, turn);
        const pMeta = getPlanetMeta(n.planetPreset);
        drawCurve(trackFn, w, h, pMeta.atmoColor, {
          alpha: isLightSkin ? 0.28 : 0.22,
          width: 0.95,
          dashed: true,
          samples: 64
        });
        const speed = 22000 + k * 4500;
        const phase = (k / satCount + (k === 1 ? 0.22 : 0) + cam.clock / speed) % 1;
        posMap.set(n.id, trackFn(phase));
      });

      // Draw volumetric Bezier dispatch/receipt/consult beams between Hub and any satellite Agent
      const hubId = nodes[0]?.id;
      for (let idx = 1; idx < nodes.length; idx++) {
        const tgt = nodes[idx];
        const a = posMap.get(hubId)!;
        const b = posMap.get(tgt.id)!;
        const ctrl: [number, number, number] = [
          (a[0] + b[0]) / 2,
          (a[1] + b[1]) / 2 + 0.35,
          (a[2] + b[2]) / 2 - 0.25
        ];
        const curveFn = bezier(a, ctrl, b);
        const link = snap.links.find(
          (l) => (l.source === hubId && l.target === tgt.id) || (l.source === tgt.id && l.target === hubId)
        );
        const active = Boolean(link?.active);
        const pMeta = getPlanetMeta(tgt.planetPreset);
        if (active) {
          drawCurve(curveFn, w, h, pMeta.atmoColor, { alpha: 0.16, width: 11, samples: 40 });
          drawCurve(curveFn, w, h, pMeta.atmoColor, { alpha: 0.65, width: 3.4, samples: 40 });
          drawCurve(curveFn, w, h, '#ffffff', { alpha: 0.9, width: 1.1, samples: 40 });
          const head = (cam.clock / 3200 + idx * 0.27) % 1;
          for (let j = 10; j >= 0; j--) {
            const u = head - j * 0.015;
            if (u < 0) continue;
            glowDot(project(curveFn(u), w, h), j === 0 ? 3.5 : 1.8, pMeta.atmoColor, (1 - j / 11) * 0.95);
          }
        } else {
          drawCurve(curveFn, w, h, isLightSkin ? 'rgba(31,30,28,0.12)' : 'rgba(148,180,196,0.16)', {
            alpha: 0.5,
            width: 0.85,
            samples: 26
          });
        }
      }

      const projected = nodes.map((node, idx) => {
        const at = posMap.get(node.id) || hubCenter;
        const p = project(at, w, h);
        return { node, idx, at, p };
      });
      projected.sort((a, b) => a.p.z - b.p.z);

      const newCoords: Record<string, { x: number; y: number }> = {};
      const hitList: Array<{ id: string; x: number; y: number; r: number }> = [];

      for (const item of projected) {
        const { node, idx, at, p } = item;
        const r = Math.max(16, node.radius * p.scale);
        newCoords[node.id] = { x: p.x, y: p.y + r + 14 };
        hitList.push({ id: node.id, x: p.x, y: p.y, r: r + 8 });

        const pMeta = getPlanetMeta(node.planetPreset);
        const atmoColor = pMeta.atmoColor;

        if (node.planetRing) {
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(-0.28 * Math.cos(cam.yaw * 0.5));
          ctx.strokeStyle = `${atmoColor}66`;
          ctx.lineWidth = Math.max(2.6, r * 0.22);
          ctx.beginPath();
          ctx.ellipse(0, 0, r * 1.78, r * (0.28 + 0.18 * Math.abs(Math.sin(cam.pitch))), 0, Math.PI, Math.PI * 2);
          ctx.stroke();
          ctx.strokeStyle = 'rgba(0,0,0,0.55)';
          ctx.lineWidth = Math.max(1.0, r * 0.06);
          ctx.beginPath();
          ctx.ellipse(0, 0, r * 1.62, r * (0.25 + 0.16 * Math.abs(Math.sin(cam.pitch))), 0, Math.PI, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }

        if (node.active || selectedRef.current === node.id) {
          for (let i = 0; i < 2; i++) {
            const phase = (cam.clock / 2200 + i * 0.5) % 1;
            drawCurve(ringPath(at, node.radius + 0.08 + phase * 0.22, 0.42), w, h, atmoColor, {
              alpha: (1 - phase) * (selectedRef.current === node.id ? 0.65 : 0.42),
              width: 1.4,
              samples: 36
            });
          }
        }

        const glow = ctx.createRadialGradient(p.x - r * 0.15, p.y - r * 0.15, r * 0.65, p.x, p.y, r * 1.85);
        glow.addColorStop(0, `${atmoColor}66`);
        glow.addColorStop(0.5, `${atmoColor}18`);
        glow.addColorStop(1, 'transparent');
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r * 1.85, 0, Math.PI * 2);
        ctx.fill();

        if (glRenderer) {
          const spinSpeed = 0.00024 + (idx % 4) * 0.00007;
          const glImg = glRenderer.render(
            node.planetPreset,
            cam.yaw,
            cam.pitch,
            cam.clock * spinSpeed,
            pMeta.atmoRgb,
            sunWorld,
            isLightSkin ? 0.20 : 0.04
          );
          const drawR = r * 1.08;
          ctx.drawImage(glImg, p.x - drawR, p.y - drawR, drawR * 2, drawR * 2);
        }

        if (node.planetRing) {
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(-0.28 * Math.cos(cam.yaw * 0.5));
          ctx.strokeStyle = `${atmoColor}bb`;
          ctx.lineWidth = Math.max(2.6, r * 0.22);
          ctx.beginPath();
          ctx.ellipse(0, 0, r * 1.78, r * (0.28 + 0.18 * Math.abs(Math.sin(cam.pitch))), 0, 0, Math.PI);
          ctx.stroke();
          ctx.strokeStyle = 'rgba(255,255,255,0.45)';
          ctx.lineWidth = Math.max(1.0, r * 0.06);
          ctx.beginPath();
          ctx.ellipse(0, 0, r * 1.46, r * (0.23 + 0.14 * Math.abs(Math.sin(cam.pitch))), 0, 0, Math.PI);
          ctx.stroke();
          ctx.restore();
        }

        if (selectedRef.current === node.id) {
          ctx.save();
          ctx.strokeStyle = isLightSkin ? '#1f1e1c' : '#ffffff';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(p.x, p.y, r + 6, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }

        const sats = node.satellites || [];
        if (sats.length > 0) {
          const satFn = ringPath(at, node.radius + 0.24, 0.45, idx * 0.4);
          drawCurve(satFn, w, h, atmoColor, { alpha: 0.36, width: 0.9, dashed: true, samples: 36 });
          const count = Math.min(sats.length, 6);
          for (let i = 0; i < count; i++) {
            const ph = (cam.clock / (7500 + i * 900) + i / count) % 1;
            glowDot(project(satFn(ph), w, h), 3.0, atmoColor, 0.95);
          }
        }
      }

      lastHitPoints = hitList;
      setNodeCoords(newCoords);
      rafId = requestAnimationFrame(drawFrame);
    };

    const onDown = (e: PointerEvent) => {
      canvas.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, y: e.clientY, mode: e.button === 2 || e.shiftKey ? 'pan' : 'rotate' };
      cameraRef.current.suppressClick = false;
    };
    const onMove = (e: PointerEvent) => {
      if (!drag) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (Math.hypot(dx, dy) > 3) cameraRef.current.suppressClick = true;
      drag.x = e.clientX;
      drag.y = e.clientY;
      if (drag.mode === 'pan') {
        cameraRef.current.panX += dx;
        cameraRef.current.panY += dy;
      } else {
        cameraRef.current.yaw += dx * 0.008;
        cameraRef.current.pitch = Math.max(-1.05, Math.min(1.05, cameraRef.current.pitch + dy * 0.008));
        cameraRef.current.velocity = dx * 0.0025;
        cameraRef.current.tiltVelocity = dy * 0.0025;
      }
    };
    const onUp = (e: PointerEvent) => {
      if (!drag) return;
      drag = null;
      if (!cameraRef.current.suppressClick) {
        const rect = canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        const hit = lastHitPoints.find((pt) => Math.hypot(x - pt.x, y - pt.y) <= pt.r);
        if (hit) setSelectedId((prev) => (prev === hit.id ? null : hit.id));
      }
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY > 0 ? 0.92 : 1.08;
      cameraRef.current.zoom = Math.max(0.55, Math.min(2.1, cameraRef.current.zoom * factor));
    };

    canvas.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    rafId = requestAnimationFrame(drawFrame);

    return () => {
      cancelAnimationFrame(rafId);
      canvas.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('wheel', onWheel);
      glRenderer?.dispose();
    };
  }, [standalone]);

  const resetView = () => {
    cameraRef.current.yaw = -0.68;
    cameraRef.current.pitch = 0.22;
    cameraRef.current.zoom = 1.0;
    cameraRef.current.panX = 0;
    cameraRef.current.panY = 0;
  };

  return (
    <div className={`tb-orbit-view ${standalone ? 'tb-orbit-standalone' : ''}`}>
      <div className="tb-orbit-head">
        <span className="tb-orbit-wordmark">3D 动态星盘（当前 {snapshot.nodes.length} 颗星球）</span>
        <span className="tb-orbit-sync">
          {snapshot.isDemo ? '演示态 · 4 星体模拟' : snapshot.agyStatus.ok ? '实盘 · Antigravity 已同步' : '实盘 · 本机引擎直连'}
        </span>
      </div>

      <div className="tb-orbit-stage" ref={stageRef}>
        {snapshot.isDemo && <span className="tb-demo-badge">DEMO</span>}
        <canvas ref={canvasRef} className="tb-orbit-canvas" />

        <div className="tb-orbit-nodes">
          {snapshot.nodes.map((n) => {
            const pos = nodeCoords[n.id] || { x: 0, y: 0 };
            const pctText = n.remainingPct !== null ? `${Math.round(n.remainingPct)}%` : '在线';
            return (
              <button
                key={n.id}
                type="button"
                className={`tb-node-pill ${selectedId === n.id ? 'is-selected' : ''} ${n.active ? 'is-active' : ''}`}
                style={{
                  transform: `translate(${Math.round(pos.x)}px, ${Math.round(pos.y)}px) translate(-50%, 0)`,
                  ['--node-accent' as any]: n.color
                }}
                onClick={() => setSelectedId((prev) => (prev === n.id ? null : n.id))}
              >
                <span className="tb-node-dot" style={{ background: n.color }} />
                <strong>{n.name}</strong>
                <small>
                  {n.provider} · {pctText}
                  {n.satellites.length > 0 ? ` · ${n.satellites.length}卫星` : ''}
                </small>
              </button>
            );
          })}
        </div>

        <div className="tb-orbit-route-labels" aria-hidden="true">
          <span className="tb-route-chip" data-kind="dispatch">● 派单</span>
          <span className="tb-route-chip" data-kind="receipt">● 回执</span>
          <span className="tb-route-chip" data-kind="consult">● 请示</span>
        </div>

        <div className="tb-orbit-toolbar">
          <span className="tb-orbit-hint">拖拽3D环绕 · 滚轮缩放 · 点击星球换材质/进对话</span>
          <div className="tb-orbit-tools">
            <button type="button" onClick={resetView}>重置</button>
            <button type="button" onClick={() => (cameraRef.current.zoom = Math.min(2.1, cameraRef.current.zoom * 1.15))}>+</button>
            <button type="button" onClick={() => (cameraRef.current.zoom = Math.max(0.55, cameraRef.current.zoom * 0.85))}>−</button>
            <button type="button" onClick={() => setPaused((p) => !p)}>{paused ? '继续' : '暂停'}</button>
          </div>
        </div>

        {selectedNode && (
          <aside className="tb-orbit-card">
            <button type="button" className="tb-orbit-close" onClick={() => setSelectedId(null)}>×</button>
            <div className="tb-card-head">
              <span className="tb-node-dot" style={{ background: selectedNode.color }} />
              <div>
                <strong>{selectedNode.name}</strong>
                <small>{selectedNode.provider} · {selectedNode.roleZh}</small>
              </div>
            </div>
            <div className="tb-card-kpis">
              <div><span>余量</span><b>{selectedNode.remainingPct !== null ? `${selectedNode.remainingPct}%` : '未知'}</b></div>
              <div><span>回复</span><b>{selectedNode.msgCount}</b></div>
              <div><span>Token</span><b>{selectedNode.totalTokens}</b></div>
            </div>
            {selectedNode.botId && onUpdateBot && (
              <div className="tb-planet-custom">
                <div className="tb-card-label">星球外观预设（随时切换）</div>
                <div className="tb-planet-row">
                  <select
                    value={selectedNode.planetPreset}
                    onChange={(e) => {
                      const next = e.target.value as PlanetPresetId;
                      onUpdateBot(selectedNode.botId!, { planetPreset: next });
                    }}
                  >
                    {PLANET_PRESETS.map((p) => (
                      <option key={p.id} value={p.id}>{p.label}</option>
                    ))}
                  </select>
                  <label className="tb-ring-toggle">
                    <input
                      type="checkbox"
                      checked={selectedNode.planetRing}
                      onChange={(e) => onUpdateBot(selectedNode.botId!, { planetRing: e.target.checked })}
                    />
                    <span>光环</span>
                  </label>
                </div>
              </div>
            )}
            {selectedNode.satellites.length > 0 && (
              <div className="tb-card-sats">
                <div className="tb-card-label">活跃卫星 ({selectedNode.satellites.length})</div>
                {selectedNode.satellites.map((s) => (
                  <div key={s.id} className="tb-sat-row">🛰 {s.label}</div>
                ))}
              </div>
            )}
            {selectedNode.lastReply && (
              <div className="tb-card-reply">
                <div className="tb-card-label">最近输出</div>
                <p>{selectedNode.lastReply}</p>
              </div>
            )}
            {selectedNode.botId && onSelectBot && (
              <button type="button" className="tb-primary-btn tb-card-enter" onClick={() => onSelectBot(selectedNode.botId!)}>
                进入 {selectedNode.name} 对话 →
              </button>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
