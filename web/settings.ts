/** 어느 화면에서나 여는 설정창. 설정은 이 브라우저에만 저장된다. */
import { go } from "./app.ts";
import { deckToggle } from "./cards.ts";
import { h } from "./dom.ts";
import { play, soundSettings, updateSound } from "./sound.ts";

let close: (() => void) | null = null;

function soundRow(label: string, onKey: "bgm" | "sfx", volumeKey: "bgmVolume" | "sfxVolume"): HTMLElement {
  const current = soundSettings();
  const toggle = h("button", { type: "button", class: "switch", "aria-label": `${label} 켜기` });
  const volume = h("input", {
    type: "range",
    min: "0",
    max: "100",
    step: "5",
    value: String(current[volumeKey]),
    "aria-label": `${label} 음량`,
  });
  const output = h("output", { class: "num" });
  const paint = () => {
    const s = soundSettings();
    toggle.textContent = s[onKey] ? "ON" : "OFF";
    toggle.setAttribute("aria-pressed", String(s[onKey]));
    volume.disabled = !s[onKey];
    output.textContent = String(s[volumeKey]);
  };
  toggle.addEventListener("click", () => {
    updateSound({ [onKey]: !soundSettings()[onKey] });
    paint();
  });
  volume.addEventListener("input", () => {
    updateSound({ [volumeKey]: Number(volume.value) });
    paint();
  });
  // 손을 뗐을 때 지금 크기를 들려준다
  if (onKey === "sfx") volume.addEventListener("change", () => play("chip"));
  paint();
  return h(
    "div",
    { class: "setting" },
    h("div", { class: "setting-head" }, h("span", { text: label }), toggle),
    h("div", { class: "setting-volume" }, volume, output),
  );
}

/** onLogout이 있으면(로비 첫 화면) 건의 사항과 로그아웃도 보여준다 */
export function openSettings(options: { isAdmin?: boolean; onLogout?: () => void } = {}): void {
  close?.();
  const dismiss = () => close?.();
  const closeButton = h("button", { type: "button", class: "primary", text: "닫기", onclick: dismiss });
  const overlay = h(
    "div",
    { class: "overlay", role: "dialog", "aria-modal": "true", "aria-label": "설정" },
    h(
      "div",
      { class: "panel dialog settings" },
      h("h2", { text: "설정" }),
      h("h3", { text: "소리" }),
      soundRow("배경음악", "bgm", "bgmVolume"),
      soundRow("효과음", "sfx", "sfxVolume"),
      h("h3", { text: "화면" }),
      h("div", { class: "setting setting-head" }, h("span", { text: "카드 무늬 색" }), deckToggle()),
      h("p", { class: "muted small", text: "설정은 이 브라우저에만 저장됩니다." }),
      options.onLogout ? h("button", { type: "button", text: "💬 건의 사항 보내기", onclick: () => go("/feedback") }) : null,
      options.isAdmin ? h("button", { type: "button", text: "개발자 메뉴", onclick: () => go("/admin") }) : null,
      options.onLogout ? h("button", { type: "button", text: "로그아웃", onclick: () => (dismiss(), options.onLogout!()) }) : null,
      closeButton,
    ),
  );
  const onKey = (e: KeyboardEvent) => e.key === "Escape" && dismiss();
  overlay.addEventListener("click", (e) => e.target === overlay && dismiss());
  document.addEventListener("keydown", onKey);
  window.addEventListener("hashchange", dismiss);
  const opener = document.activeElement as HTMLElement | null;
  close = () => {
    close = null;
    overlay.remove();
    document.removeEventListener("keydown", onKey);
    window.removeEventListener("hashchange", dismiss);
    opener?.focus?.();
  };
  document.body.append(overlay);
  closeButton.focus({ preventScroll: true });
}

export const settingsButton = (className: string, options: () => { isAdmin?: boolean } = () => ({})): HTMLButtonElement =>
  h("button", { type: "button", class: `${className} settings-button`, text: "⚙", "aria-label": "설정", onclick: () => openSettings(options()) });
