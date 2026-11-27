import type { MeInfo } from "../shared/protocol.ts";
import { api, ApiError } from "./api.ts";
import { chips, h, toast } from "./dom.ts";

const root = document.getElementById("app")!;

function showAuth(): void {
  const nickname = h("input", { placeholder: "닉네임", autocomplete: "username", maxLength: 12 });
  const password = h("input", { placeholder: "비밀번호", type: "password", autocomplete: "current-password" });
  const submit = async (path: "login" | "register") => {
    try {
      await api(path, { nickname: nickname.value.trim(), password: password.value });
      await start();
    } catch (error) {
      toast((error as Error).message);
    }
  };
  root.replaceChildren(
    h(
      "form",
      { onsubmit: (e: Event) => (e.preventDefault(), void submit("login")) },
      h("h1", { text: "돈까스 홀덤" }),
      nickname,
      password,
      h("button", { type: "submit", text: "로그인" }),
      h("button", { type: "button", text: "가입하기", onclick: () => void submit("register") }),
    ),
  );
}

async function start(): Promise<void> {
  try {
    const me = await api<MeInfo>("me");
    root.replaceChildren(
      h("h1", { text: "돈까스 홀덤" }),
      h("p", { text: `${me.nickname} · 잔고 ${chips(me.balance)}` }),
      h("button", { text: "로그아웃", onclick: () => void api("logout", {}).then(showAuth) }),
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) showAuth();
    else toast((error as Error).message);
  }
}

void start();
