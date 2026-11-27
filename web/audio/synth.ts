/**
 * 효과음과 배경음악을 코드로 합성한다. 음원 파일이 없어 저작권과 용량 걱정이 없다.
 * DOM에 의존하지 않아 OfflineAudioContext로도 확인할 수 있다.
 */
export const SFX_NAMES = ["click", "deal", "chip", "raise", "allin", "check", "fold", "turn", "tick", "collect", "win", "emote"] as const;
export type SfxName = (typeof SFX_NAMES)[number];

interface ToneOptions {
  type?: OscillatorType;
  /** 끝날 때의 주파수. 없으면 일정 */
  to?: number;
  attack?: number;
}

function tone(ctx: BaseAudioContext, out: AudioNode, at: number, freq: number, length: number, peak: number, options: ToneOptions = {}): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = options.type ?? "sine";
  osc.frequency.setValueAtTime(freq, at);
  if (options.to) osc.frequency.exponentialRampToValueAtTime(options.to, at + length);
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(peak, at + (options.attack ?? 0.005));
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
  osc.connect(gain).connect(out);
  osc.start(at);
  osc.stop(at + length + 0.02);
}

const noiseCache = new WeakMap<BaseAudioContext, AudioBuffer>();

function noiseBuffer(ctx: BaseAudioContext): AudioBuffer {
  let buffer = noiseCache.get(ctx);
  if (!buffer) {
    buffer = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    // 소리용 잡음이라 Math.random으로 충분하다 (카드 섞기와는 무관)
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    noiseCache.set(ctx, buffer);
  }
  return buffer;
}

/** 카드가 스치는 소리처럼 특정 대역만 남긴 잡음 */
function noise(ctx: BaseAudioContext, out: AudioNode, at: number, length: number, peak: number, freq: number, to = freq, q = 1): void {
  const source = ctx.createBufferSource();
  const filter = ctx.createBiquadFilter();
  const gain = ctx.createGain();
  source.buffer = noiseBuffer(ctx);
  filter.type = "bandpass";
  filter.Q.value = q;
  filter.frequency.setValueAtTime(freq, at);
  filter.frequency.exponentialRampToValueAtTime(to, at + length);
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(peak, at + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
  source.connect(filter).connect(gain).connect(out);
  source.start(at);
  source.stop(at + length + 0.02);
}

/** 칩이 부딪히는 짧은 '짤깍' */
function chipHit(ctx: BaseAudioContext, out: AudioNode, at: number, pitch = 1): void {
  tone(ctx, out, at, 2900 * pitch, 0.05, 0.22, { type: "triangle", attack: 0.001 });
  tone(ctx, out, at, 4300 * pitch, 0.035, 0.12, { attack: 0.001 });
  noise(ctx, out, at, 0.025, 0.2, 5200, 4200, 2);
}

export function playSfx(ctx: BaseAudioContext, out: AudioNode, name: SfxName, at: number): void {
  switch (name) {
    case "click":
      tone(ctx, out, at, 720, 0.045, 0.14, { type: "triangle", to: 520 });
      break;
    case "deal":
      noise(ctx, out, at, 0.11, 0.5, 3600, 1500, 0.9);
      break;
    case "chip":
      chipHit(ctx, out, at);
      chipHit(ctx, out, at + 0.055, 1.12);
      break;
    case "raise":
      [0, 0.05, 0.1, 0.16].forEach((d, i) => chipHit(ctx, out, at + d, 1 + i * 0.07));
      break;
    case "allin":
      for (let i = 0; i < 9; i++) chipHit(ctx, out, at + i * 0.04, 0.9 + (i % 4) * 0.09);
      tone(ctx, out, at, 150, 0.5, 0.3, { type: "sawtooth", to: 420, attack: 0.08 });
      break;
    case "check":
      for (const d of [0, 0.11]) {
        tone(ctx, out, at + d, 190, 0.07, 0.5, { to: 90, attack: 0.001 });
        noise(ctx, out, at + d, 0.03, 0.18, 900, 700, 1.5);
      }
      break;
    case "fold":
      noise(ctx, out, at, 0.2, 0.28, 1800, 500, 0.7);
      break;
    case "turn":
      tone(ctx, out, at, 784, 0.28, 0.28, { type: "triangle" });
      tone(ctx, out, at + 0.13, 1175, 0.42, 0.28, { type: "triangle" });
      break;
    case "tick":
      tone(ctx, out, at, 1320, 0.07, 0.2, { type: "square", attack: 0.001 });
      break;
    case "collect":
      [0, 0.06, 0.13].forEach((d, i) => chipHit(ctx, out, at + d, 0.82 + i * 0.05));
      break;
    case "win":
      [523, 659, 784, 1047].forEach((f, i) => tone(ctx, out, at + i * 0.09, f, 0.55, 0.22, { type: "triangle" }));
      [0.38, 0.45, 0.53, 0.62].forEach((d, i) => chipHit(ctx, out, at + d, 1 + i * 0.06));
      break;
    case "emote":
      tone(ctx, out, at, 440, 0.12, 0.25, { to: 880 });
      break;
  }
}

// ───────── 배경음악 ─────────

/** MIDI 음 번호를 주파수로 */
const hz = (note: number): number => 440 * 2 ** ((note - 69) / 12);

export const BEAT_SECONDS = 60 / 74;
export const BAR_SECONDS = BEAT_SECONDS * 4;

/** 8마디 반복. [베이스, 화음, 멜로디(박자 위치, 음, 길이 박)] */
const SONG: { bass: number; chord: number[]; melody: [number, number, number][] }[] = [
  { bass: 38, chord: [53, 57, 60, 64], melody: [[0.5, 72, 1], [2, 69, 1.5]] },
  { bass: 43, chord: [53, 59, 62, 64], melody: [[1, 71, 1], [2.5, 74, 1]] },
  { bass: 36, chord: [52, 55, 59, 62], melody: [[0, 76, 2.5]] },
  { bass: 33, chord: [52, 55, 57, 60], melody: [[1.5, 72, 0.5], [2, 69, 1.5]] },
  { bass: 41, chord: [52, 57, 60, 64], melody: [[0.5, 69, 1], [2, 72, 0.5], [2.5, 76, 1]] },
  { bass: 40, chord: [50, 56, 59, 62], melody: [[1, 74, 2]] },
  { bass: 33, chord: [52, 55, 60, 64], melody: [[0, 72, 1.5], [2.5, 67, 1]] },
  { bass: 33, chord: [49, 55, 57, 61], melody: [[2, 73, 1.5]] },
];

export const SONG_BARS = SONG.length;

/** 한 마디를 at 시각부터 예약한다 */
export function scheduleBar(ctx: BaseAudioContext, out: AudioNode, index: number, at: number): void {
  const bar = SONG[index % SONG_BARS]!;
  const beat = (n: number) => at + n * BEAT_SECONDS;

  // 화음: 천천히 차오르는 부드러운 패드
  const soft = ctx.createBiquadFilter();
  soft.type = "lowpass";
  soft.frequency.value = 1100;
  soft.connect(out);
  for (const note of bar.chord) tone(ctx, soft, at, hz(note), BAR_SECONDS * 1.05, 0.055, { type: "triangle", attack: 0.45 });

  tone(ctx, out, beat(0), hz(bar.bass), BEAT_SECONDS * 1.8, 0.2, { attack: 0.02 });
  tone(ctx, out, beat(2), hz(bar.bass + 7), BEAT_SECONDS * 1.4, 0.13, { attack: 0.02 });

  for (const [start, note, length] of bar.melody) {
    tone(ctx, out, beat(start), hz(note), BEAT_SECONDS * length * 1.2, 0.07, { attack: 0.02 });
    tone(ctx, out, beat(start), hz(note + 12), BEAT_SECONDS * length * 0.6, 0.012, { attack: 0.02 });
  }

  // 약한 브러시 리듬 (뒷박)
  for (let i = 0; i < 4; i++) noise(ctx, out, beat(i + 0.62), 0.09, i % 2 ? 0.045 : 0.025, 6500, 5000, 0.8);
}
