/**
 * 浏览器端 16kHz 单声道 16-bit PCM WAV 录音器（零外部编解码依赖）。
 * 实时回调归一化波形电平与录音时长；stop() 使用 OfflineAudioContext 高质量重采样至 16kHz。
 */

export interface VoiceRecordingResult {
  wavBase64: string;
  durationMs: number;
  peak: number;
  byteLength: number;
}

export interface VoiceCaptureSession {
  stop: () => Promise<VoiceRecordingResult>;
  cancel: () => void;
}

function encodeWav16kMono(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const numChannels = 1;
  const bytesPerSample = 2;
  const dataSize = samples.length * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
  view.setUint16(32, numChannels * bytesPerSample, true);
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }
  return buffer;
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function resampleTo16k(chunks: Float32Array[], sourceRate: number): Promise<Float32Array> {
  const totalLen = chunks.reduce((acc, c) => acc + c.length, 0);
  if (totalLen === 0) return new Float32Array(0);
  const merged = new Float32Array(totalLen);
  let pos = 0;
  for (const c of chunks) {
    merged.set(c, pos);
    pos += c.length;
  }
  const targetRate = 16000;
  if (sourceRate === targetRate) return merged;
  const targetLen = Math.max(1, Math.ceil((merged.length * targetRate) / sourceRate));
  try {
    const offline = new OfflineAudioContext(1, targetLen, targetRate);
    const audioBuf = offline.createBuffer(1, merged.length, sourceRate);
    audioBuf.copyToChannel(merged, 0);
    const src = offline.createBufferSource();
    src.buffer = audioBuf;
    src.connect(offline.destination);
    src.start(0);
    const rendered = await offline.startRendering();
    return rendered.getChannelData(0);
  } catch {
    // Fallback linear resampling
    const out = new Float32Array(targetLen);
    const ratio = (merged.length - 1) / Math.max(1, targetLen - 1);
    for (let i = 0; i < targetLen; i++) {
      const idx = i * ratio;
      const i0 = Math.floor(idx);
      const i1 = Math.min(merged.length - 1, i0 + 1);
      const frac = idx - i0;
      out[i] = merged[i0] * (1 - frac) + merged[i1] * frac;
    }
    return out;
  }
}

export async function startVoiceCapture(
  onLevel?: (levels: number[], elapsedMs: number) => void
): Promise<VoiceCaptureSession> {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error('当前环境不支持麦克风录音');
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true
    }
  });

  const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
  const ctx: AudioContext = new AudioCtx();
  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 64;
  analyser.smoothingTimeConstant = 0.72;

  const processor = ctx.createScriptProcessor(4096, 1, 1);
  const silentGain = ctx.createGain();
  silentGain.gain.value = 0;

  const chunks: Float32Array[] = [];
  let peak = 0;
  let closed = false;
  const startedAt = Date.now();
  let rafId = 0;
  const freqData = new Uint8Array(analyser.frequencyBinCount);

  processor.onaudioprocess = (ev) => {
    if (closed) return;
    const input = ev.inputBuffer.getChannelData(0);
    const copy = new Float32Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const v = input[i];
      copy[i] = v;
      const a = Math.abs(v);
      if (a > peak) peak = a;
    }
    chunks.push(copy);
  };

  source.connect(analyser);
  source.connect(processor);
  processor.connect(silentGain);
  silentGain.connect(ctx.destination);

  const tick = () => {
    if (closed) return;
    if (onLevel) {
      analyser.getByteFrequencyData(freqData);
      const bars: number[] = [];
      const barCount = 5;
      const step = Math.max(1, Math.floor(freqData.length / (barCount + 2)));
      for (let i = 0; i < barCount; i++) {
        const val = freqData[Math.min(freqData.length - 1, (i + 1) * step)] / 255;
        bars.push(Math.max(0.14, Math.min(1, val * 1.35)));
      }
      onLevel(bars, Date.now() - startedAt);
    }
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);

  const teardown = () => {
    if (closed) return;
    closed = true;
    if (rafId) cancelAnimationFrame(rafId);
    try { processor.disconnect(); } catch {}
    try { source.disconnect(); } catch {}
    try { analyser.disconnect(); } catch {}
    try { silentGain.disconnect(); } catch {}
    try { stream.getTracks().forEach((t) => t.stop()); } catch {}
    try { ctx.close(); } catch {}
  };

  return {
    cancel() {
      teardown();
    },
    async stop() {
      const durationMs = Date.now() - startedAt;
      const sampleRate = ctx.sampleRate || 48000;
      const snapshot = chunks.slice();
      teardown();
      const samples16k = await resampleTo16k(snapshot, sampleRate);
      const wavBuf = encodeWav16kMono(samples16k, 16000);
      return {
        wavBase64: arrayBufferToBase64(wavBuf),
        durationMs,
        peak,
        byteLength: wavBuf.byteLength
      };
    }
  };
}
