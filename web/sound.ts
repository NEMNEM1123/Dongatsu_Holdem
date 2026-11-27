/** 소리 설정과 재생. 브라우저는 사용자가 화면을 누른 뒤에만 소리를 허용한다. */
import { BAR_SECONDS, SONG_BARS, playSfx, scheduleBar, type SfxName } from "./audio/synth.ts";

export interface SoundSettings {
  bgm: boolean;
  sfx: boolean;
  /** 0~100 */
  bgmVolume: number;
  sfxVolume: number;
}

const KEY = "sound";
const DEFAULTS: SoundSettings = { bgm: true, sfx: true, bgmVolume: 40, sfxVolume: 70 };
const LOOKAHEAD_SECONDS = 0.6;
const SCHEDULER_MS = 150;

function load(): SoundSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<SoundSettings>;
    return { ...DEFAULTS, ...saved };
  } catch {
    return { ...DEFAULTS };
  }
}

const settings = load();
let ctx: AudioContext | null = null;
let sfxGain: GainNode;
let bgmGain: GainNode;
let timer = 0;
let nextBarAt = 0;
let bar = 0;

export const soundSettings = (): Readonly<SoundSettings> => settings;

/** 슬라이더가 귀에 고르게 느껴지도록 제곱 곡선 */
const level = (on: boolean, volume: number): number => (on ? (volume / 100) ** 2 : 0);

function applyVolumes(): void {
  if (!ctx) return;
  sfxGain.gain.setTargetAtTime(level(settings.sfx, settings.sfxVolume) * 1.2, ctx.currentTime, 0.03);
  bgmGain.gain.setTargetAtTime(level(settings.bgm, settings.bgmVolume) * 1.4, ctx.currentTime, 0.15);
}

function stopMusic(): void {
  clearInterval(timer);
  timer = 0;
}

function pumpMusic(): void {
  if (!ctx || ctx.state !== "running") return;
  // 잠시 멈췄다 돌아오면 밀린 마디를 몰아서 틀지 않는다
  if (nextBarAt < ctx.currentTime) nextBarAt = ctx.currentTime + 0.1;
  while (nextBarAt < ctx.currentTime + LOOKAHEAD_SECONDS) {
    scheduleBar(ctx, bgmGain, bar, nextBarAt);
    bar = (bar + 1) % SONG_BARS;
    nextBarAt += BAR_SECONDS;
  }
}

function syncMusic(): void {
  const wanted = !!ctx && settings.bgm && settings.bgmVolume > 0 && !document.hidden;
  if (wanted && !timer) {
    timer = window.setInterval(pumpMusic, SCHEDULER_MS);
    pumpMusic();
  } else if (!wanted) stopMusic();
}

export function updateSound(patch: Partial<SoundSettings>): void {
  Object.assign(settings, patch);
  localStorage.setItem(KEY, JSON.stringify(settings));
  applyVolumes();
  syncMusic();
}

export function play(name: SfxName, delaySeconds = 0): void {
  // 숨은 탭에서는 소리를 쌓아 두지 않는다
  if (!ctx || ctx.state !== "running" || !settings.sfx || document.hidden) return;
  playSfx(ctx, sfxGain, name, ctx.currentTime + 0.01 + delaySeconds);
}

function unlock(): void {
  if (!ctx) {
    if (typeof AudioContext === "undefined") return;
    ctx = new AudioContext();
    sfxGain = ctx.createGain();
    bgmGain = ctx.createGain();
    // 여러 소리가 겹쳐도 찢어지지 않게 한다
    const limiter = ctx.createDynamicsCompressor();
    sfxGain.connect(limiter);
    bgmGain.connect(limiter);
    limiter.connect(ctx.destination);
    sfxGain.gain.value = 0;
    bgmGain.gain.value = 0;
    applyVolumes();
    ctx.onstatechange = () => syncMusic();
  }
  if (ctx.state === "suspended" && !document.hidden) void ctx.resume().then(syncMusic);
  else syncMusic();
}

export function initSound(): void {
  for (const type of ["pointerdown", "keydown", "touchend"]) document.addEventListener(type, unlock, { capture: true, passive: true });
  document.addEventListener("visibilitychange", () => {
    if (!ctx) return;
    if (document.hidden) {
      stopMusic();
      void ctx.suspend();
    } else void ctx.resume().then(syncMusic);
  });
  document.addEventListener("click", (event) => {
    const button = (event.target as Element).closest("button");
    // 게임 행동 버튼은 서버가 확인한 행동 소리가 난다
    if (button && !button.disabled && !button.closest(".action-row, .emote-bar, .chat-form")) play("click");
  });
}
