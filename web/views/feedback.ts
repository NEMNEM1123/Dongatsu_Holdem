/** 건의 사항 보내기와 내가 보낸 글 확인 */
import type { FeedbackCategory, MyFeedback } from "../../shared/protocol.ts";
import { FEEDBACK } from "../../shared/rules.ts";
import { api } from "../api.ts";
import { go, type View } from "../app.ts";
import { h, toast } from "../dom.ts";
import { segmented } from "./lobby.ts";

export const CATEGORY_TEXT: Record<FeedbackCategory, string> = { bug: "버그", idea: "건의", etc: "기타" };

export const feedbackTime = (t: number): string =>
  new Date(t).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** 글 한 건의 머리말, 내용, 답변. 내용은 항상 글자로만 넣는다 */
export function feedbackBody(entry: MyFeedback, author?: string): HTMLElement[] {
  return [
    h(
      "div",
      { class: "user-head" },
      h("span", { class: "user-badge", text: CATEGORY_TEXT[entry.category] }),
      author ? h("strong", { text: author }) : null,
      h("span", { class: "muted small num", text: feedbackTime(entry.createdAt) }),
      h("span", { class: `user-badge ${entry.done ? "done" : ""}`, text: entry.done ? "처리 완료" : "접수" }),
    ),
    h("p", { class: "feedback-text", text: entry.body }),
    ...(entry.reply ? [h("p", { class: "feedback-text feedback-reply", text: `답변: ${entry.reply}` })] : []),
  ];
}

export const feedbackView: View = async (root) => {
  let mine = await api<MyFeedback[]>("feedback");
  let category: FeedbackCategory = "idea";
  let busy = false;

  const picker = h("div");
  const list = h("section", { class: "panel stack" });
  const counter = h("span", { class: "muted small num" });
  const body = h("textarea", {
    rows: 6,
    maxLength: FEEDBACK.bodyMax,
    placeholder: "불편한 점이나 바라는 기능을 적어 주세요. 버그는 언제 어떻게 생겼는지 알려주면 도움이 됩니다.",
    "aria-label": "건의 내용",
  });
  const submit = h("button", { type: "submit", class: "primary big", text: "보내기" });

  const paintCounter = () => {
    const length = body.value.trim().length;
    counter.textContent = `${length}/${FEEDBACK.bodyMax}자`;
    submit.disabled = busy || length < FEEDBACK.bodyMin;
  };
  body.addEventListener("input", paintCounter);

  const paintPicker = () =>
    picker.replaceChildren(
      segmented<FeedbackCategory>(
        "종류",
        (Object.keys(CATEGORY_TEXT) as FeedbackCategory[]).map((value) => ({ value, text: CATEGORY_TEXT[value] })),
        category,
        (v) => {
          category = v;
          paintPicker();
        },
      ),
    );

  const paintList = () =>
    list.replaceChildren(
      h("h2", { text: "내가 보낸 글" }),
      ...(mine.length
        ? mine.map((entry) => h("div", { class: "user-row" }, feedbackBody(entry)))
        : [h("p", { class: "muted", text: "아직 보낸 글이 없습니다." })]),
    );

  const send = async () => {
    if (busy) return;
    busy = true;
    paintCounter();
    try {
      await api("feedback", { category, body: body.value });
      body.value = "";
      toast("보냈습니다. 답변은 이 화면에서 볼 수 있습니다");
      mine = await api<MyFeedback[]>("feedback");
      paintList();
    } catch (error) {
      toast((error as Error).message);
    } finally {
      busy = false;
      paintCounter();
    }
  };

  paintPicker();
  paintList();
  paintCounter();
  root.replaceChildren(
    h(
      "main",
      { class: "page" },
      h("header", { class: "topbar" }, h("button", { class: "ghost", text: "← 로비", onclick: () => go("/") }), h("h1", { class: "logo", text: "건의 사항" }), h("span")),
      h(
        "form",
        {
          class: "panel stack",
          onsubmit: (e: Event) => {
            e.preventDefault();
            void send();
          },
        },
        picker,
        body,
        counter,
        h("p", { class: "muted small", text: `관리자에게만 보입니다. 하루 ${FEEDBACK.perDay}개까지 보낼 수 있습니다. 비밀번호 같은 개인 정보는 적지 마세요.` }),
        submit,
      ),
      list,
    ),
  );
};
