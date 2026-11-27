import type { AdminOverview, MeInfo, SystemInfo } from "../../shared/protocol.ts";
import { api } from "../api.ts";
import { go, type View } from "../app.ts";
import { chips, h, toast } from "../dom.ts";
import { createFeedbackPanel } from "./admin-feedback.ts";
import { createUserPanel } from "./admin-users.ts";
import { blindText, segmented } from "./lobby.ts";

type Tab = "ops" | "users" | "feedback" | "system";

export const adminView: View = async (root) => {
  let me = await api<MeInfo>("me");
  let tab: Tab = "ops";
  let left = false;
  // 유저 목록은 관리자만 불러올 수 있으므로 탭을 열 때 받는다
  const userPanel = createUserPanel(me.id, () => {
    if (!left && tab === "users") void render();
  });
  const feedbackPanel = createFeedbackPanel(() => {
    if (!left && tab === "feedback") void render();
  });

  const run = async (work: () => Promise<unknown>, done?: string) => {
    try {
      await work();
      if (done) toast(done);
      await render();
    } catch (error) {
      toast((error as Error).message);
    }
  };

  /** 되돌리기 어려운 버튼은 한 번 더 눌러야 실행 */
  const confirmButton = (text: string, action: () => void) => {
    let armed = false;
    const button = h("button", { text });
    button.addEventListener("click", () => {
      if (armed) return action();
      armed = true;
      button.textContent = "한 번 더 눌러 확인";
      setTimeout(() => ((armed = false), (button.textContent = text)), 3000);
    });
    return button;
  };

  const header = () =>
    h("header", { class: "topbar" }, h("button", { class: "ghost", text: "← 로비", onclick: () => go("/") }), h("h1", { class: "logo", text: "개발자 메뉴" }), h("span"));

  const claimForm = () => {
    const key = h("input", { type: "password", placeholder: "관리자 키", autocomplete: "off", "aria-label": "관리자 키" });
    return h(
      "form",
      {
        class: "panel stack",
        onsubmit: (e: Event) => {
          e.preventDefault();
          void run(async () => {
            await api("admin/claim", { key: key.value });
            me = await api<MeInfo>("me");
          });
        },
      },
      h("p", { class: "muted", text: "wrangler secret으로 설정한 ADMIN_KEY를 입력하면 이 계정이 관리자가 됩니다." }),
      key,
      h("button", { class: "primary", type: "submit", text: "확인" }),
    );
  };

  async function render(): Promise<void> {
    if (!me.isAdmin) {
      root.replaceChildren(h("main", { class: "page" }, header(), claimForm()));
      return;
    }
    const tabs = segmented<Tab>(
      "메뉴",
      [{ value: "ops", text: "운영" }, { value: "users", text: "유저" }, { value: "feedback", text: "건의" }, { value: "system", text: "시스템" }],
      tab,
      (v) => {
        tab = v;
        if (v === "users") void userPanel.load();
        if (v === "feedback") void feedbackPanel.load();
        void run(async () => {});
      },
    );
    const asked = tab;
    const panels =
      asked === "ops"
        ? await opsPanels()
        : asked === "system"
          ? await systemPanels()
          : [asked === "users" ? userPanel.render() : feedbackPanel.render()];
    // 불러오는 사이에 다른 탭이나 화면으로 갔으면 버린다
    if (left || asked !== tab) return;
    root.replaceChildren(h("main", { class: "page" }, header(), tabs, ...panels));
  }

  async function systemPanels(): Promise<HTMLElement[]> {
    const info = await api<SystemInfo>("admin/system");
    return [
      ...info.sections.map((section) =>
        h(
          "section",
          { class: "panel stack" },
          h("h2", { text: section.title }),
          h("dl", { class: "system-rows" }, section.rows.flatMap(([label, value]) => [h("dt", { text: label }), h("dd", { class: "num", text: value })])),
        ),
      ),
      h("p", { class: "muted small", text: "읽기 전용입니다. 게임 수치는 shared/rules.ts를 고친 뒤 배포해야 바뀝니다." }),
      h("button", { text: "새로고침", onclick: () => void run(async () => {}) }),
    ];
  }

  async function opsPanels(): Promise<HTMLElement[]> {
    const data = await api<AdminOverview>("admin/overview");
    const nickname = h("input", { placeholder: "닉네임", "aria-label": "대상 닉네임", maxLength: 12 });
    const amount = h("input", { type: "number", placeholder: "증감액 (예: 5000, -1000)", "aria-label": "증감액" });
    return [
      h(
        "section",
        { class: "panel stack" },
        h("h2", { text: `점검 모드: ${data.maintenance ? "켜짐" : "꺼짐"}` }),
        h("p", { class: "muted small", text: "켜면 새 게임을 막고, 진행 중인 테이블은 이번 핸드가 끝나면 닫습니다." }),
        confirmButton(data.maintenance ? "점검 해제" : "점검 시작", () =>
          void run(() => api("admin/maintenance", { on: !data.maintenance })),
        ),
      ),
      h(
        "section",
        { class: "panel stats" },
        h("div", { class: "stat" }, h("span", { class: "label", text: "가입자" }), h("strong", { class: "num", text: chips(data.users) })),
        h("div", { class: "stat" }, h("span", { class: "label", text: "미처리 건의" }), h("strong", { class: "num", text: chips(data.openFeedback) })),
        h("div", { class: "stat" }, h("span", { class: "label", text: "오늘 Worker 요청(추정)" }), h("strong", { class: "num", text: chips(data.usage.worker) })),
        h("div", { class: "stat" }, h("span", { class: "label", text: "오늘 DO 요청(추정)" }), h("strong", { class: "num", text: chips(data.usage.durable) })),
      ),
      h(
        "form",
        {
          class: "panel stack",
          onsubmit: (e: Event) => {
            e.preventDefault();
            void run(() => api("admin/chips", { nickname: nickname.value.trim(), delta: Number(amount.value) }), "칩을 조정했습니다");
          },
        },
        h("h2", { text: "유저 칩 조정" }),
        nickname,
        amount,
        h("button", { type: "submit", text: "적용" }),
      ),
      h(
        "section",
        { class: "panel stack" },
        h("h2", { text: `테이블 ${data.tables.length}개` }),
        h("button", { text: "새로고침", onclick: () => void run(async () => {}) }),
        data.tables.map((t) =>
          h(
            "div",
            { class: "stack" },
            h("p", { text: `${t.mode === "ai" ? "AI" : "방"} ${blindText(t.level)} · #${t.handNo} · ${t.players.join(", ") || "(비어 있음)"}` }),
            confirmButton("강제 종료 (진행 중인 핸드는 취소)", () => void run(() => api("admin/close", { tableId: t.tableId }), "종료했습니다")),
          ),
        ),
      ),
    ];
  }

  await render();
  return () => {
    left = true;
  };
};
