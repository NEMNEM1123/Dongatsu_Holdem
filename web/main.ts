import "./styles.css";
import { ApiError } from "./api.ts";
import { go, type View } from "./app.ts";
import { applyDeckSetting } from "./cards.ts";
import { h, toast } from "./dom.ts";
import { initSound } from "./sound.ts";
import { adminView } from "./views/admin.ts";
import { authView } from "./views/auth.ts";
import { blackjackTableView } from "./views/blackjack-table.ts";
import { feedbackView } from "./views/feedback.ts";
import { lobbyView } from "./views/lobby.ts";
import { oneCardView } from "./views/onecard.ts";
import { recordsView } from "./views/records.ts";
import { tableView, watchView } from "./views/table.ts";
import { tutorialView } from "./views/tutorial.ts";

const root = document.getElementById("app")!;
const routes: Record<string, View> = { "": lobbyView, game: lobbyView, login: authView, table: tableView, watch: watchView, onecard: oneCardView, bjtable: blackjackTableView, tutorial: tutorialView, records: recordsView, admin: adminView, feedback: feedbackView };

let cleanup: (() => void) | void;
let navigation = 0;

async function route(): Promise<void> {
  const current = ++navigation;
  cleanup?.();
  cleanup = undefined;
  const [, name = "", ...rest] = location.hash.slice(1).split("/");
  const param = rest.join("/");
  const view = routes[name] ?? lobbyView;
  try {
    const result = await view(root, param);
    // 그리는 사이에 다른 화면으로 넘어갔으면 바로 정리
    if (current !== navigation) result?.();
    else cleanup = result;
  } catch (error) {
    if (current !== navigation) return;
    if (error instanceof ApiError && error.status === 401) return go("/login");
    toast((error as Error).message);
    root.replaceChildren(h("main", { class: "page" }, h("button", { text: "다시 시도", onclick: () => void route() })));
  }
}

applyDeckSetting();
initSound();
window.addEventListener("hashchange", () => void route());
void route();
