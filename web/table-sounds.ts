/** 테이블에서 일어난 일에 맞는 효과음 */
import type { HandEvent } from "../shared/engine.ts";
import type { TableView } from "../shared/protocol.ts";
import { play } from "./sound.ts";

/** 한 번에 여러 일이 도착해도 겹치지 않게 띄우는 간격(초) */
const GAP = 0.12;

export function createTableSounds(dealStaggerSeconds: number) {
  let dealtHand = 0;
  let turnKey = "";
  let tickSecond = 0;

  return {
    /** 서버가 보낸 새 상태 */
    update(view: TableView, events: HandEvent[]): void {
      let at = 0;
      let potPlayed = false;
      for (const e of events) {
        if (e.type === "blind") {
          if (dealtHand !== view.handNo) {
            dealtHand = view.handNo;
            // 내 카드 두 장
            play("deal", at);
            play("deal", at + 0.15);
            at += 0.35;
          }
          play("chip", at);
          at += GAP;
        } else if (e.type === "action") {
          if (e.allIn && e.action !== "fold") play("allin", at);
          else if (e.action === "fold" || e.action === "check") play(e.action, at);
          else play(e.action === "call" ? "chip" : "raise", at);
          at += GAP;
        } else if (e.type === "street") {
          for (let i = 0; i < e.cards.length; i++) play("deal", at + i * dealStaggerSeconds);
          at += e.cards.length * dealStaggerSeconds;
        } else if (e.type === "pot" && !potPlayed) {
          potPlayed = true;
          const mine = events.some((x) => x.type === "pot" && x.winners.some((w) => w.seat === view.you?.seat));
          // 칩이 승자에게 날아가는 애니메이션에 맞춘다
          play(mine ? "win" : "collect", at + 0.5);
        }
      }

      const key = view.you?.legal ? `${view.handNo}:${view.actionSeq}` : "";
      if (key && key !== turnKey) play("turn", at + 0.15);
      turnKey = key;
    },

    /** 내 차례가 5초 이하로 남으면 초마다 한 번 */
    countdown(secondsLeft: number): void {
      if (secondsLeft > 5 || secondsLeft <= 0) tickSecond = 0;
      else if (secondsLeft !== tickSecond) {
        tickSecond = secondsLeft;
        play("tick");
      }
    },

    emote: (): void => play("emote"),
  };
}
