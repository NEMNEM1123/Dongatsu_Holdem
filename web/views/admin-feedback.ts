/** 개발자 메뉴의 건의 사항: 답변, 처리 상태, 삭제 */
import type { AdminFeedback } from "../../shared/protocol.ts";
import { FEEDBACK } from "../../shared/rules.ts";
import { api } from "../api.ts";
import { h, toast } from "../dom.ts";
import { feedbackBody } from "./feedback.ts";
import { segmented } from "./lobby.ts";

export function createFeedbackPanel(rerender: () => void) {
  let entries: AdminFeedback[] | null = null;
  let done = false;
  let busy = false;
  /** 삭제를 한 번 누른 글 */
  let armed: number | null = null;
  /** 다시 그려도 쓰던 답변이 남도록 */
  const drafts = new Map<number, string>();

  const load = async () => {
    try {
      const asked = done;
      const result = await api<AdminFeedback[]>(`admin/feedback?done=${asked ? 1 : 0}`);
      if (asked !== done) return;
      entries = result;
      rerender();
    } catch (error) {
      toast((error as Error).message);
    }
  };

  const act = async (path: string, body: { id: number; reply?: string; done?: boolean }, message: string) => {
    if (busy) return;
    busy = true;
    try {
      await api(`admin/feedback/${path}`, body);
      drafts.delete(body.id);
      armed = null;
      toast(message);
    } catch (error) {
      toast((error as Error).message);
    } finally {
      busy = false;
      await load();
    }
  };

  const row = (entry: AdminFeedback) => {
    const reply = h("textarea", { rows: 2, maxLength: FEEDBACK.replyMax, placeholder: "답변 (선택, 보낸 사람에게 보입니다)", "aria-label": "답변" });
    reply.value = drafts.get(entry.id) ?? entry.reply;
    reply.addEventListener("input", () => drafts.set(entry.id, reply.value));
    return h(
      "div",
      { class: "user-row" },
      feedbackBody(entry, entry.nickname),
      reply,
      h(
        "div",
        { class: "user-actions" },
        h("button", {
          type: "button",
          text: "답변 저장",
          onclick: () => void act("update", { id: entry.id, reply: reply.value, done: entry.done }, "답변을 저장했습니다"),
        }),
        h("button", {
          type: "button",
          text: entry.done ? "다시 열기" : "처리 완료",
          onclick: () =>
            void act("update", { id: entry.id, reply: reply.value, done: !entry.done }, entry.done ? "미처리로 옮겼습니다" : "처리 완료했습니다"),
        }),
        h("button", {
          type: "button",
          class: "danger",
          text: armed === entry.id ? "한 번 더 눌러 삭제" : "삭제",
          onclick: () => {
            if (armed === entry.id) return void act("delete", { id: entry.id }, "삭제했습니다");
            armed = entry.id;
            rerender();
          },
        }),
      ),
    );
  };

  const render = () =>
    h(
      "section",
      { class: "panel stack" },
      h("h2", { text: "건의 사항" }),
      segmented<"open" | "done">(
        "상태",
        [{ value: "open", text: "미처리" }, { value: "done", text: "처리 완료" }],
        done ? "done" : "open",
        (v) => {
          done = v === "done";
          entries = null;
          armed = null;
          rerender();
          void load();
        },
      ),
      h("button", { type: "button", text: "새로고침", onclick: () => void load() }),
      entries === null
        ? h("p", { class: "muted", text: "불러오는 중…" })
        : entries.length === 0
          ? h("p", { class: "muted", text: done ? "처리한 글이 없습니다." : "새 건의가 없습니다." })
          : entries.map(row),
      entries && entries.length >= FEEDBACK.adminLimit ? h("p", { class: "muted small", text: `${FEEDBACK.adminLimit}개까지만 보입니다.` }) : null,
    );

  return { load, render };
}
