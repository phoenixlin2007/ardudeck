/**
 * Push-to-talk (PTT) microphone recorder and cross-platform TTS speech helper
 * for the ArduDeck AI Flight Assistant (Plan A: Hybrid Cloud PTT).
 *
 * Design notes:
 * - Avoids Chromium's `SpeechRecognition` API (which fails in Electron due to
 *   missing Google speech keys) and captures microphone audio directly via
 *   `getUserMedia` + `MediaRecorder` for transcription through the main-process
 *   `aiTranscribeAudio` IPC proxy.
 * - Uses `speechSynthesis` for zero-footprint local readback on macOS/Windows/Linux
 *   with graceful degradation when a platform has no installed TTS voices.
 */

export const MIN_RECORDING_MS = 300;
export const MAX_RECORDING_MS = 30_000;

const PREFERRED_AUDIO_MIME_TYPES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/mp4',
] as const;

export function pickAudioMimeType(
  isSupported?: (mime: string) => boolean,
): string {
  const check =
    isSupported ??
    ((mime: string) =>
      typeof MediaRecorder !== 'undefined' &&
      typeof MediaRecorder.isTypeSupported === 'function' &&
      MediaRecorder.isTypeSupported(mime));
  for (const mime of PREFERRED_AUDIO_MIME_TYPES) {
    if (check(mime)) return mime;
  }
  return 'audio/webm';
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/**
 * Downsample mono Float32 samples to 16 kHz and pack into a standard 16-bit PCM
 * WAV buffer (`audio/wav`) for maximum compatibility with Gemini audio input.
 */
export function encodeMonoPcmWav(
  samples: Float32Array,
  inputSampleRate: number,
  targetSampleRate = 16_000,
): { wavBuffer: ArrayBuffer; peak: number } {
  const ratio = inputSampleRate > targetSampleRate ? inputSampleRate / targetSampleRate : 1;
  const outRate = ratio > 1 ? targetSampleRate : Math.round(inputSampleRate);
  const outLen = Math.max(1, Math.floor(samples.length / ratio));
  const dataBytes = outLen * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, outRate, true);
  view.setUint32(28, outRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);

  let peak = 0;
  let offset = 44;
  for (let i = 0; i < outLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(samples.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
    let acc = 0;
    for (let j = start; j < end; j++) acc += samples[j]!;
    const v = acc / (end - start);
    const abs = Math.abs(v);
    if (abs > peak) peak = abs;
    const clamped = Math.max(-1, Math.min(1, v));
    view.setInt16(offset, clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff), true);
    offset += 2;
  }

  return { wavBuffer: buf, peak };
}

async function transcodeBlobToWav16k(
  blob: Blob,
): Promise<{ buffer: ArrayBuffer; mimeType: string; peak: number | null }> {
  const raw = await blob.arrayBuffer();
  const Ctx =
    typeof window !== 'undefined'
      ? window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      : undefined;
  if (!Ctx) {
    return { buffer: raw, mimeType: blob.type.split(';')[0] || 'audio/webm', peak: null };
  }
  let ctx: AudioContext | null = null;
  try {
    ctx = new Ctx();
    const decoded = await ctx.decodeAudioData(raw.slice(0));
    const len = decoded.length;
    const chCount = Math.max(1, decoded.numberOfChannels);
    const mono = new Float32Array(len);
    for (let c = 0; c < chCount; c++) {
      const data = decoded.getChannelData(c);
      for (let i = 0; i < len; i++) mono[i]! += data[i]! / chCount;
    }
    const { wavBuffer, peak } = encodeMonoPcmWav(mono, decoded.sampleRate, 16_000);
    return { buffer: wavBuffer, mimeType: 'audio/wav', peak };
  } catch {
    return { buffer: raw, mimeType: blob.type.split(';')[0] || 'audio/webm', peak: null };
  } finally {
    if (ctx) void ctx.close().catch(() => {});
  }
}

/**
 * Clean Markdown, code blocks, URLs, and verbose punctuation so TTS readback
 * sounds concise and natural for a pilot wearing AR glasses or flying hands-on.
 */
export function stripTextForSpeech(raw: string, maxChars = 320): string {
  let s = raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[#*_~>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length > maxChars) {
    s = `${s.slice(0, maxChars).trimEnd()}…`;
  }
  return s;
}

export function isTtsSupported(): boolean {
  return typeof window !== 'undefined' && typeof window.speechSynthesis !== 'undefined';
}

export function stopSpeaking(): void {
  if (!isTtsSupported()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // Ignore platform speech-dispatcher hiccups
  }
}

export function speakText(raw: string, onEnd?: () => void): boolean {
  if (!isTtsSupported()) return false;
  const cleaned = stripTextForSpeech(raw);
  if (!cleaned) return false;
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(cleaned);
    const hasCjk = /[\u4e00-\u9fff]/.test(cleaned);
    utter.lang = hasCjk ? 'zh-TW' : 'en-US';
    utter.rate = 1.08;
    const voices = window.speechSynthesis.getVoices?.() ?? [];
    if (voices.length > 0) {
      const preferred = hasCjk
        ? voices.find((v) => /^zh[-_]tw/i.test(v.lang)) ??
          voices.find((v) => /^zh/i.test(v.lang))
        : voices.find((v) => /^en[-_]us/i.test(v.lang)) ??
          voices.find((v) => /^en/i.test(v.lang));
      if (preferred) utter.voice = preferred;
    }
    if (onEnd) {
      utter.onend = onEnd;
      utter.onerror = onEnd;
    }
    window.speechSynthesis.speak(utter);
    return true;
  } catch {
    return false;
  }
}

export interface RecordedAudioClip {
  audioBase64: string;
  mimeType: string;
  durationMs: number;
  /** Peak linear sample amplitude (0..1) when decoded to PCM; null if raw passthrough. */
  peak: number | null;
  /** Human-readable audio input device label used for this recording. */
  deviceLabel?: string;
}

export interface VoiceRecorderCallbacks {
  deviceId?: string | null;
  onLevel?: (level01: number) => void;
  onElapsedMs?: (ms: number) => void;
  onAutoStop?: (clip: RecordedAudioClip | null, error?: string) => void;
}

/**
 * Self-contained microphone capture with live RMS volume meter and automatic
 * max-duration guard so an unattended PTT press never records indefinitely.
 */
export class VoiceRecorder {
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private startedAt = 0;
  private mimeType = 'audio/webm';
  private deviceLabel = '';
  private audioCtx: AudioContext | null = null;
  private meterTimer: ReturnType<typeof setInterval> | null = null;
  private maxTimer: ReturnType<typeof setTimeout> | null = null;
  private callbacks: VoiceRecorderCallbacks = {};
  private stopPromise: Promise<RecordedAudioClip | null> | null = null;

  get active(): boolean {
    return this.recorder !== null && this.recorder.state === 'recording';
  }

  async start(callbacks: VoiceRecorderCallbacks = {}): Promise<void> {
    if (this.active) return;
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('此環境不支援麥克風錄音（找不到 mediaDevices.getUserMedia）。'); // i18n-exempt
    }
    if (typeof MediaRecorder === 'undefined') {
      throw new Error('此環境不支援 MediaRecorder 音訊錄製。'); // i18n-exempt
    }

    this.callbacks = callbacks;
    this.chunks = [];
    this.stopPromise = null;

    // Trigger native OS microphone permission dialog (macOS TCC) before opening
    // getUserMedia so unsigned/dev builds never silently capture zeros.
    const permFn = typeof window !== 'undefined' ? window.electronAPI?.ensureMicrophonePermission : undefined;
    if (permFn) {
      try {
        const perm = await permFn();
        if (!perm.granted) {
          throw new Error(
            `尚未取得系統麥克風權限（狀態：${perm.status}），請前往「系統設定 → 隱私權與安全性 → 麥克風」開啟授權後重啟。`, // i18n-exempt
          );
        }
      } catch (err) {
        if (err instanceof Error && err.message.includes('麥克風權限')) throw err;
      }
    }

    let stream: MediaStream;
    try {
      const audioConstraints: MediaTrackConstraints = {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        ...(callbacks.deviceId ? { deviceId: { exact: callbacks.deviceId } } : {}),
      };
      stream = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints,
        video: false,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`無法開啟麥克風（請確認系統已授予 ArduDeck 麥克風權限）：${msg}`); // i18n-exempt
    }

    this.stream = stream;
    this.deviceLabel = stream.getAudioTracks()[0]?.label ?? '';
    console.log(`[AI Voice] Recording started on device="${this.deviceLabel || 'default'}"`);
    this.mimeType = pickAudioMimeType();
    const rec = new MediaRecorder(stream, {
      mimeType: this.mimeType,
      audioBitsPerSecond: 32_000,
    });
    this.recorder = rec;
    this.startedAt = Date.now();

    rec.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) this.chunks.push(ev.data);
    };

    this.startMeter(stream);
    rec.start(200);

    this.maxTimer = setTimeout(() => {
      void this.stop()
        .then((clip) => this.callbacks.onAutoStop?.(clip))
        .catch((err) =>
          this.callbacks.onAutoStop?.(null, err instanceof Error ? err.message : String(err)),
        );
    }, MAX_RECORDING_MS);
  }

  private startMeter(stream: MediaStream): void {
    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      this.audioCtx = ctx;
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      const buf = new Uint8Array(analyser.frequencyBinCount);
      this.meterTimer = setInterval(() => {
        analyser.getByteTimeDomainData(buf);
        let sumSq = 0;
        for (let i = 0; i < buf.length; i++) {
          const norm = (buf[i]! - 128) / 128;
          sumSq += norm * norm;
        }
        const rms = Math.sqrt(sumSq / buf.length);
        const level = Math.min(1, rms * 3.2);
        this.callbacks.onLevel?.(level);
        this.callbacks.onElapsedMs?.(Date.now() - this.startedAt);
      }, 60);
    } catch {
      // Volume meter is cosmetic; keep recording even if AudioContext fails.
      this.meterTimer = setInterval(() => {
        this.callbacks.onElapsedMs?.(Date.now() - this.startedAt);
      }, 100);
    }
  }

  private cleanup(): void {
    if (this.meterTimer) {
      clearInterval(this.meterTimer);
      this.meterTimer = null;
    }
    if (this.maxTimer) {
      clearTimeout(this.maxTimer);
      this.maxTimer = null;
    }
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    this.recorder = null;
    this.callbacks.onLevel?.(0);
  }

  cancel(): void {
    const rec = this.recorder;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.ondataavailable = null;
        rec.onstop = null;
        rec.stop();
      } catch {
        // ignore
      }
    }
    this.chunks = [];
    this.cleanup();
  }

  async stop(): Promise<RecordedAudioClip | null> {
    if (this.stopPromise) return this.stopPromise;
    const rec = this.recorder;
    if (!rec || rec.state === 'inactive') {
      this.cleanup();
      return null;
    }

    const durationMs = Date.now() - this.startedAt;
    const mimeType = this.mimeType;
    const deviceLabel = this.deviceLabel;

    this.stopPromise = new Promise<RecordedAudioClip | null>((resolve, reject) => {
      rec.onstop = async () => {
        const chunks = this.chunks;
        this.chunks = [];
        this.cleanup();

        if (durationMs < MIN_RECORDING_MS || chunks.length === 0) {
          resolve(null);
          return;
        }
        try {
          const blob = new Blob(chunks, { type: mimeType });
          const { buffer, mimeType: outMime, peak } = await transcodeBlobToWav16k(blob);
          console.log(
            `[AI Voice] Recorded ${durationMs}ms from "${deviceLabel || 'default'}" mime=${outMime} bytes=${buffer.byteLength} peak=${peak === null ? 'n/a' : peak.toFixed(4)}`,
          );
          resolve({
            audioBase64: arrayBufferToBase64(buffer),
            mimeType: outMime,
            durationMs,
            peak,
            ...(deviceLabel ? { deviceLabel } : {}),
          });
        } catch (err) {
          reject(err);
        }
      };
      rec.onerror = () => {
        this.chunks = [];
        this.cleanup();
        reject(new Error('錄音過程發生錯誤。')); // i18n-exempt
      };
      try {
        rec.stop();
      } catch (err) {
        this.chunks = [];
        this.cleanup();
        reject(err);
      }
    });

    return this.stopPromise;
  }
}
