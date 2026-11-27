/** 개발자 메뉴의 유저 검색, 정지·해제, 삭제 */
import type { AdminUser } from "../../shared/protocol.ts";
import { ADMIN } from "../../shared/rules.ts";
import { api } from "../api.ts";
import { chips, h, toast } from "../dom.ts";

export function createUserPanel(myId: number, rerender: () => void) {
  let users: AdminUser[] | null = null;
  /** 지금 펼친 작업 */
  let open: { id: number; kind: "ban" | "delete" } | null = null;
  let busy = false;
  const search = h("input", { type: "search", placeholder: "닉네임 검색 (비우면 최근 가입순)", maxLength: 12, "aria-label": "유저 검색" });

  const load = async () => {
    try {
      users = await api<AdminUser[]>(`admin/users?q=${encodeURIComponent(search.value)}`);
      rerender();
    } catch (error) {
      toast((error as Error).message);
    }
  };

  const act = async (path: string, body: unknown, done: string) => {
    if (busy) return;
    busy = true;
    try {
      await api(`admin/${path}`, body);
      open = null;
      toast(done);
    } catch (error) {
      toast((error as Error).message);
    } finally {
      busy = false;
      await load();
    }
  };

  const toggle = (id: number, kind: "ban" | "delete") => {
    open = open?.id === id && open.kind === kind ? null : { id, kind };
    rerender();
  };

  const banForm = (user: AdminUser) => {
    const reason = h("input", { placeholder: "사유 (선택, 본인에게 보입니다)", maxLength: ADMIN.banReasonMax, "aria-label": "정지 사유" });
    return h(
      "form",
      {
        class: "stack",
        onsubmit: (e: Event) => {
          e.preventDefault();
          void act("ban", { userId: user.id, reason: reason.value }, `${user.nickname} 계정을 정지했습니다`);
        },
      },
      h("p", { class: "muted small", text: "바로 로그아웃되고, 테이블에 있으면 내보냅니다. 나중에 해제할 수 있습니다." }),
      reason,
      h("button", { type: "submit", class: "danger", text: "정지하기" }),
    );
  };

  const deleteForm = (user: AdminUser) => {
    const confirm = h("input", { placeholder: user.nickname, maxLength: 12, autocomplete: "off", "aria-label": "삭제 확인용 닉네임" });
    const button = h("button", { type: "submit", class: "danger", text: "영구 삭제", disabled: true });
    confirm.addEventListener("input", () => (button.disabled = confirm.value !== user.nickname));
    return h(
      "form",
      {
        class: "stack",
        onsubmit: (e: Event) => {
          e.preventDefault();
          if (confirm.value === user.nickname) void act("delete", { userId: user.id, confirm: confirm.value }, `${user.nickname} 계정을 삭제했습니다`);
        },
      },
      h("p", { class: "small", text: `계정, 칩, 개인 기록이 지워지며 되돌릴 수 없습니다. 확인하려면 ${user.nickname} 을(를) 입력하세요.` }),
      confirm,
      button,
    );
  };

  const row = (user: AdminUser) => {
    const banned = user.banReason !== null;
    const protectedUser = user.isAdmin || user.id === myId;
    return h(
      "div",
      { class: "user-row" },
      h(
        "div",
        { class: "user-head" },
        h("strong", { text: user.nickname }),
        user.isAdmin ? h("span", { class: "user-badge", text: "관리자" }) : null,
        banned ? h("span", { class: "user-badge banned", text: "정지" }) : null,
        user.tableChips !== null ? h("span", { class: "user-badge", text: "게임 중" }) : null,
      ),
      h("p", {
        class: "muted small num",
        text: `#${user.id} · 잔고 ${chips(user.balance)}${user.tableChips === null ? "" : ` + 테이블 ${chips(user.tableChips)}`} · ${chips(user.hands)}핸드 · ${new Date(user.createdAt).toLocaleDateString("ko-KR")} 가입`,
      }),
      banned && user.banReason ? h("p", { class: "small", text: `정지 사유: ${user.banReason}` }) : null,
      protectedUser
        ? null
        : h(
            "div",
            { class: "user-actions" },
            banned
              ? h("button", { type: "button", text: "정지 해제", onclick: () => void act("unban", { userId: user.id }, `${user.nickname} 계정의 정지를 해제했습니다`) })
              : h("button", { type: "button", text: "정지", "aria-expanded": String(open?.id === user.id && open.kind === "ban"), onclick: () => toggle(user.id, "ban") }),
            h("button", { type: "button", class: "danger", text: "삭제", "aria-expanded": String(open?.id === user.id && open.kind === "delete"), onclick: () => toggle(user.id, "delete") }),
          ),
      open?.id === user.id ? (open.kind === "delete" ? deleteForm(user) : banned ? null : banForm(user)) : null,
    );
  };

  const render = () =>
    h(
      "section",
      { class: "panel stack" },
      h(
        "form",
        {
          class: "stack",
          onsubmit: (e: Event) => {
            e.preventDefault();
            open = null;
            void load();
          },
        },
        h("h2", { text: "유저 관리" }),
        search,
        h("button", { type: "submit", text: "검색" }),
      ),
      users === null
        ? h("p", { class: "muted", text: "불러오는 중…" })
        : users.length === 0
          ? h("p", { class: "muted", text: "검색 결과가 없습니다." })
          : users.map(row),
      users && users.length >= ADMIN.userListLimit ? h("p", { class: "muted small", text: `${ADMIN.userListLimit}명까지만 보입니다. 검색으로 좁혀 보세요.` }) : null,
    );

  return { load, render };
}
