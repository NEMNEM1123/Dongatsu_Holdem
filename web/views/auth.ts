import { AUTH } from "../../shared/rules.ts";
import { api } from "../api.ts";
import { go, type View } from "../app.ts";
import { h, toast } from "../dom.ts";

export const authView: View = (root) => {
  const nickname = h("input", { placeholder: "닉네임 (2~12자)", autocomplete: "username", maxLength: 12, required: true, "aria-label": "닉네임" });
  const password = h("input", {
    placeholder: `비밀번호 (${AUTH.passwordMin}자 이상)`,
    type: "password",
    autocomplete: "current-password",
    maxLength: AUTH.passwordMax,
    required: true,
    "aria-label": "비밀번호",
  });
  let busy = false;
  const submit = async (path: "login" | "register") => {
    if (busy) return;
    busy = true;
    try {
      await api(path, { nickname: nickname.value.trim(), password: password.value });
      go("/");
    } catch (error) {
      toast((error as Error).message);
    } finally {
      busy = false;
    }
  };
  root.replaceChildren(
    h(
      "main",
      { class: "page auth" },
      h("h1", { class: "logo", text: "돈까스 홀덤" }),
      h(
        "form",
        { class: "panel stack", onsubmit: (e: Event) => (e.preventDefault(), void submit("login")) },
        nickname,
        password,
        h("button", { type: "submit", class: "primary", text: "로그인" }),
        h("button", { type: "button", text: "새로 가입하기", onclick: () => void submit("register") }),
      ),
      h("p", { class: "muted small", text: "칩은 게임 안에서만 쓰는 가상 화폐입니다. 충전·환전·거래는 없습니다." }),
    ),
  );
};
