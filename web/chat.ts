/** 테이블 채팅 패널 */
import type { ChatLine } from "../shared/protocol.ts";
import { CHAT } from "../shared/rules.ts";
import { h } from "./dom.ts";

export function createChatPanel(options: { watching: boolean; send: (text: string) => void }) {
  const list = h("ul", { class: "chat-lines", "aria-live": "polite" });
  const empty = h("p", { class: "muted small", text: "아직 대화가 없습니다." });
  const badge = h("span", { class: "chat-badge num", hidden: true });
  const input = h("input", {
    maxLength: CHAT.maxLength,
    placeholder: options.watching ? "관전자끼리 대화" : "메시지 입력",
    autocomplete: "off",
    enterKeyHint: "send",
    "aria-label": "채팅 입력",
  });
  // 한글을 조합하는 중의 Enter는 글자 확정이므로 보내지 않는다
  input.addEventListener("keydown", (e) => e.key === "Enter" && e.isComposing && e.preventDefault());
  /** 거부되면 되돌려 놓을 마지막으로 보낸 말 */
  let pending = "";
  let unread = 0;

  const element = h(
    "aside",
    { class: "hand-log chat-panel", hidden: true, "aria-label": "채팅" },
    h("h2", { text: "채팅" }),
    options.watching
      ? h("p", { class: "muted small", text: "관전자의 말은 플레이어에게 보이지 않습니다." })
      : null,
    empty,
    list,
    h(
      "form",
      {
        class: "chat-form",
        onsubmit: (e: Event) => {
          e.preventDefault();
          const text = input.value.trim();
          if (!text) return;
          pending = text;
          input.value = "";
          options.send(text);
        },
      },
      input,
      h("button", { type: "submit", class: "primary", text: "보내기" }),
    ),
  );

  const paintBadge = () => {
    badge.hidden = unread === 0;
    badge.textContent = unread > 9 ? "9+" : String(unread);
  };
  const toBottom = () => (list.scrollTop = list.scrollHeight);

  const append = (line: ChatLine, mine: boolean) => {
    list.append(
      h(
        "li",
        { class: [line.spectator ? "spectator" : "", mine ? "me" : ""].join(" ").trim() },
        h("b", { text: `${line.spectator ? "👁 " : ""}${line.name}` }),
        line.text,
      ),
    );
    while (list.childElementCount > CHAT.historySize * 2) list.firstElementChild!.remove();
    empty.hidden = true;
  };

  return {
    element,
    badge,
    load(lines: ChatLine[]): void {
      list.replaceChildren();
      empty.hidden = false;
      for (const line of lines) append(line, false);
      toBottom();
    },
    add(line: ChatLine, mine: boolean): void {
      // 위로 올려 읽는 중이면 따라 내리지 않는다
      const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 24;
      append(line, mine);
      if (mine) pending = "";
      if (element.hidden && !mine) unread++;
      paintBadge();
      if (atBottom || mine) toBottom();
    },
    opened(): void {
      unread = 0;
      paintBadge();
      toBottom();
    },
    /** 서버가 거부한 말이면 입력칸에 되돌려 놓고 true */
    refused(message: string): boolean {
      if (!pending || !/채팅|천천히|내용을 입력/.test(message)) return false;
      if (!input.value) input.value = pending;
      pending = "";
      return true;
    },
  };
}
