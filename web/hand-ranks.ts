/** 족보 설명 자료. 강한 것부터. 이름은 evaluator의 handName과 같아야 한다(테스트로 확인). */
import { parseCards, type Card } from "../shared/cards.ts";

export interface HandRank {
  name: string;
  desc: string;
  cards: Card[];
  /** 앞에서부터 이 수만큼이 족보를 이루는 카드. 나머지는 흐리게 보여준다 */
  core: number;
}

const rank = (name: string, desc: string, cards: string, core = 5): HandRank => ({ name, desc, cards: parseCards(cards), core });

export const HAND_RANKS: readonly HandRank[] = [
  rank("로열 스트레이트 플러시", "같은 무늬의 10·J·Q·K·A", "As Ks Qs Js Ts"),
  rank("스트레이트 플러시", "같은 무늬로 이어지는 숫자 5장", "9h 8h 7h 6h 5h"),
  rank("포카드", "같은 숫자 4장", "Qs Qh Qd Qc 4s", 4),
  rank("풀하우스", "같은 숫자 3장 + 같은 숫자 2장", "Ks Kh Kd 7c 7s"),
  rank("플러시", "숫자와 상관없이 같은 무늬 5장", "Ad Jd 8d 6d 3d"),
  rank("스트레이트", "무늬와 상관없이 이어지는 숫자 5장", "Ts 9h 8d 7c 6s"),
  rank("트리플", "같은 숫자 3장", "8s 8h 8d Kc 4s", 3),
  rank("투페어", "같은 숫자 2장씩 두 쌍", "Js Jh 5d 5c As", 4),
  rank("원페어", "같은 숫자 2장", "Ts Th Ad 7c 3s", 2),
  rank("하이카드", "아무 조합도 없으면 가장 높은 카드", "As Jh 8d 6c 2s", 1),
];
