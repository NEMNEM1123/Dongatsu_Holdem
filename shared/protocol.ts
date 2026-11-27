/** 클라이언트와 서버가 주고받는 데이터 형태 */

export interface MeInfo {
  id: number;
  nickname: string;
  balance: number;
  isAdmin: boolean;
}
