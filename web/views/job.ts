/**
 * 알바(청소하기). 칩 지급 조건과 최소 작업 시간은 서버가 확인한다.
 * 로비가 다시 그려져도 청소 중인 화면이 유지되도록 같은 요소를 계속 쓴다.
 */
import type { MeInfo } from "../../shared/protocol.ts";
import { CHIPS, JOB } from "../../shared/rules.ts";
import { api } from "../api.ts";
import { chips, h, toast } from "../dom.ts";
import { play } from "../sound.ts";

/** 문지를 때 이만큼(px) 움직이면 한 번 닦은 것으로 친다 */
const SCRUB_DISTANCE = 40;
/** 서버 시계 기준의 최소 시간보다 조금 늦게 보낸다 */
const SUBMIT_MARGIN_MS = 500;
const COLUMNS = 4;

export function createJobPanel(context: { me: () => MeInfo; paid: () => Promise<void> }) {
  const element = h("section", { class: "panel stack job" });
  let phase: "idle" | "starting" | "working" = "idle";
  let timer = 0;
  let disposed = false;

  const intro = () => [
    h("h2", { text: "🧹 청소 알바" }),
    h("p", { class: "muted", text: `칩이 ${chips(CHIPS.brokeBelow)} 미만일 때, 테이블을 닦으면 ${chips(JOB.reward)}칩을 받습니다.` }),
  ];

  const paintIdle = () => {
    const available = context.me().jobAvailable;
    element.replaceChildren(
      ...intro(),
      available
        ? h("button", { type: "button", class: "primary big", text: "청소 시작", onclick: () => void start() })
        : h("p", { class: "job-locked", text: `지금은 칩이 충분해서 일할 수 없습니다. (잔고 ${chips(context.me().balance)})` }),
    );
  };

  const start = async () => {
    if (phase !== "idle") return;
    phase = "starting";
    try {
      await api("job/start", {});
      if (!disposed) work(Date.now());
    } catch (error) {
      phase = "idle";
      toast((error as Error).message);
    }
  };

  const work = (startedAt: number) => {
    phase = "working";
    const left = new Array<number>(JOB.stains).fill(JOB.scrubsPerStain);
    let cleaned = 0;
    const status = h("p", { class: "job-status", role: "status" });
    const bar = h("progress", { max: JOB.stains * JOB.scrubsPerStain, value: 0, "aria-label": "청소 진행도" });
    const rows = Math.ceil(JOB.stains / COLUMNS);

    const scrub = (i: number) => {
      if (left[i]! <= 0) return;
      left[i]!--;
      bar.value += 1;
      const stain = stains[i]!;
      stain.style.setProperty("--dirt", String(left[i]! / JOB.scrubsPerStain));
      if (left[i] === 0) {
        stain.disabled = true;
        stain.classList.add("clean");
        cleaned++;
        play("chip");
        paintStatus();
        if (cleaned === JOB.stains) finishWhenReady();
      }
    };

    const stains = left.map((_, i) => {
      const stain = h("button", { type: "button", class: "stain", "aria-label": `얼룩 ${i + 1} 닦기`, onclick: () => scrub(i) });
      // 겹치지 않게 칸을 나누고 칸 안에서만 흩뿌린다
      stain.style.left = `${(((i % COLUMNS) + 0.25 + Math.random() * 0.5) / COLUMNS) * 100}%`;
      stain.style.top = `${((Math.floor(i / COLUMNS) + 0.25 + Math.random() * 0.5) / rows) * 100}%`;
      stain.style.setProperty("--turn", `${Math.floor(Math.random() * 360)}deg`);
      stain.style.setProperty("--dirt", "1");
      return stain;
    });

    // 누른 채 문지르기. 터치에서는 처음 누른 요소로만 이벤트가 오므로 좌표로 얼룩을 찾는다
    let last: { x: number; y: number } | null = null;
    let travel = 0;
    const surface = h("div", { class: "job-surface" }, stains);
    surface.addEventListener("pointerdown", (e) => {
      last = { x: e.clientX, y: e.clientY };
      travel = 0;
    });
    surface.addEventListener("pointermove", (e) => {
      if (!last || e.buttons === 0) return;
      const target = document.elementFromPoint(e.clientX, e.clientY);
      const i = stains.indexOf(target as HTMLButtonElement);
      if (i >= 0) travel += Math.hypot(e.clientX - last.x, e.clientY - last.y);
      last = { x: e.clientX, y: e.clientY };
      if (travel >= SCRUB_DISTANCE) {
        travel = 0;
        scrub(i);
      }
    });
    for (const type of ["pointerup", "pointercancel"]) surface.addEventListener(type, () => (last = null));

    const paintStatus = () => (status.textContent = `남은 얼룩 ${JOB.stains - cleaned}개 · 누르거나 문질러서 닦으세요`);

    const finishWhenReady = () => {
      const wait = () => {
        const remaining = startedAt + JOB.minMs + SUBMIT_MARGIN_MS - Date.now();
        if (remaining <= 0) {
          clearInterval(timer);
          void submit(status);
        } else status.textContent = `반짝반짝! 마무리하는 중… ${Math.ceil(remaining / 1000)}초`;
      };
      timer = window.setInterval(wait, 250);
      wait();
    };

    paintStatus();
    element.replaceChildren(...intro(), bar, surface, status);
  };

  const submit = async (status: HTMLElement) => {
    status.textContent = "알바비를 받는 중…";
    try {
      const { amount } = await api<{ amount: number }>("job/finish", {});
      phase = "idle";
      play("win");
      toast(`알바비 ${chips(amount)}칩을 받았습니다`);
      await context.paid();
    } catch (error) {
      toast((error as Error).message);
      // 통신 오류라면 청소한 것을 버리지 않고 다시 보낼 수 있게 한다
      element.append(
        h("button", {
          type: "button",
          class: "primary",
          text: "다시 받기",
          onclick: (e: Event) => {
            (e.currentTarget as HTMLElement).remove();
            void submit(status);
          },
        }),
        h("button", {
          type: "button",
          text: "처음으로",
          onclick: () => {
            phase = "idle";
            void context.paid();
          },
        }),
      );
      status.textContent = "알바비를 받지 못했습니다.";
    }
  };

  return {
    render(): HTMLElement {
      if (phase === "idle") paintIdle();
      return element;
    },
    dispose(): void {
      disposed = true;
      clearInterval(timer);
    },
  };
}
