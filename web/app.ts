/** 화면 전환과 화면들이 함께 쓰는 것 */
import { CLIENT_VERSION } from "../shared/rules.ts";
import { h } from "./dom.ts";

/** 화면을 그리고, 떠날 때 실행할 정리 함수를 돌려준다 */
export type View = (root: HTMLElement, param: string) => Promise<(() => void) | void> | (() => void) | void;

export function go(path: string): void {
  if (location.hash === `#${path}`) window.dispatchEvent(new HashChangeEvent("hashchange"));
  else location.hash = path;
}

export function showOverlay(title: string, text: string, button: string, onClick: () => void): HTMLElement {
  const overlay = h(
    "div",
    { class: "overlay", role: "dialog", "aria-modal": "true" },
    h("div", { class: "panel dialog" }, h("h2", { text: title }), h("p", { text }), h("button", { class: "primary", text: button, onclick: onClick })),
  );
  document.body.append(overlay);
  return overlay;
}

let versionWarned = false;

/** 서버가 요구하는 버전보다 낮으면 새로고침을 유도한다 */
export function checkVersion(minClientVersion: number): void {
  if (versionWarned || CLIENT_VERSION >= minClientVersion) return;
  versionWarned = true;
  showOverlay("새 버전이 나왔습니다", "계속하려면 새로고침해 주세요.", "새로고침", () => location.reload());
}
