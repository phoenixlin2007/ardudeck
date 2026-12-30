import { describe, expect, it } from 'vitest';
import {
  arrayBufferToBase64,
  encodeMonoPcmWav,
  pickAudioMimeType,
  stripTextForSpeech,
  VoiceRecorder,
} from './voice-controller';

describe('voice-controller', () => {
  it('picks the first supported audio mime type and falls back to audio/webm', () => {
    expect(pickAudioMimeType((m) => m === 'audio/ogg;codecs=opus')).toBe('audio/ogg;codecs=opus');
    expect(pickAudioMimeType(() => false)).toBe('audio/webm');
  });

  it('encodes binary audio buffers cleanly to base64', () => {
    const bytes = new Uint8Array([72, 101, 108, 108, 111]);
    expect(arrayBufferToBase64(bytes.buffer)).toBe('SGVsbG8=');
  });

  it('strips markdown, code blocks, and URLs for concise TTS speech', () => {
    const input = [
      '### 狀態摘要',
      '- 模式：`GUIDED`，高度 **100 米**',
      '```json',
      '{"lat": 25.033964}',
      '```',
      '參考 [台北 101](https://example.com/101) https://ardupilot.org',
    ].join('\n');
    const cleaned = stripTextForSpeech(input);
    expect(cleaned).toContain('狀態摘要');
    expect(cleaned).toContain('GUIDED');
    expect(cleaned).toContain('100 米');
    expect(cleaned).toContain('台北 101');
    expect(cleaned).not.toContain('```');
    expect(cleaned).not.toContain('https://');
    expect(cleaned).not.toContain('25.033964');
  });

  it('truncates overly long replies with an ellipsis for TTS', () => {
    const longText = '測試'.repeat(250);
    const cleaned = stripTextForSpeech(longText, 100);
    expect(cleaned.length).toBe(101);
    expect(cleaned.endsWith('…')).toBe(true);
  });

  it('reports a clear error when microphone APIs are unavailable', async () => {
    const rec = new VoiceRecorder();
    await expect(rec.start()).rejects.toThrow(/麥克風/);
    expect(rec.active).toBe(false);
  });

  it('encodes 48 kHz mono Float32 samples into a valid 16 kHz PCM WAV buffer', () => {
    const samples = new Float32Array(4800); // 100 ms at 48 kHz
    for (let i = 0; i < samples.length; i++) {
      samples[i] = Math.sin((2 * Math.PI * 440 * i) / 48000) * 0.5;
    }
    const { wavBuffer, peak } = encodeMonoPcmWav(samples, 48_000, 16_000);
    const view = new DataView(wavBuffer);
    // "RIFF" header + 16 kHz mono 16-bit PCM
    expect(String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3))).toBe('RIFF');
    expect(String.fromCharCode(view.getUint8(8), view.getUint8(9), view.getUint8(10), view.getUint8(11))).toBe('WAVE');
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint16(34, true)).toBe(16);
    expect(wavBuffer.byteLength).toBe(44 + 1600 * 2);
    expect(peak).toBeGreaterThan(0.4);
  });
});
