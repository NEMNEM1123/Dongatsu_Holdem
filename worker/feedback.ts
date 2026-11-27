/** 건의 사항. Lobby의 SQLite를 사용한다. */
import type { AdminFeedback, FeedbackCategory, MyFeedback } from "../shared/protocol.ts";
import { FEEDBACK } from "../shared/rules.ts";

type Row = {
  id: number;
  category: FeedbackCategory;
  body: string;
  done: number;
  reply: string;
  created_at: number;
};

const toEntry = (r: Row): MyFeedback => ({
  id: r.id,
  category: r.category,
  body: r.body,
  done: r.done === 1,
  reply: r.reply,
  createdAt: r.created_at,
});

/** 줄바꿈은 남기고 그 밖의 제어 문자는 지운다 */
export const cleanText = (value: unknown): string =>
  typeof value === "string"
    ? value.replace(/\r\n?/g, "\n").replace(/[^\P{Cc}\n]/gu, " ").replace(/\n{3,}/g, "\n\n").trim()
    : "";

export class FeedbackStore {
  private sql: SqlStorage;

  constructor(sql: SqlStorage) {
    this.sql = sql;
    sql.exec(`
      CREATE TABLE IF NOT EXISTS feedback (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        category TEXT NOT NULL,
        body TEXT NOT NULL,
        done INTEGER NOT NULL DEFAULT 0,
        reply TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS feedback_user ON feedback (user_id, created_at);
    `);
  }

  countSince(userId: number, since: number): number {
    return this.sql
      .exec<{ n: number }>("SELECT COUNT(*) AS n FROM feedback WHERE user_id = ? AND created_at >= ?", userId, since)
      .one().n;
  }

  add(userId: number, category: FeedbackCategory, body: string, now: number): void {
    this.sql.exec("INSERT INTO feedback (user_id, category, body, created_at) VALUES (?, ?, ?, ?)", userId, category, body, now);
  }

  mine(userId: number): MyFeedback[] {
    return this.sql
      .exec<Row>("SELECT * FROM feedback WHERE user_id = ? ORDER BY id DESC LIMIT ?", userId, FEEDBACK.mineLimit)
      .toArray()
      .map(toEntry);
  }

  /** 미처리는 오래된 것부터(먼저 온 것 먼저), 처리한 것은 최신부터 */
  list(done: boolean): AdminFeedback[] {
    return this.sql
      .exec<Row & { nickname: string }>(
        `SELECT f.*, u.nickname FROM feedback f JOIN users u ON u.id = f.user_id
         WHERE f.done = ? ORDER BY f.id ${done ? "DESC" : "ASC"} LIMIT ?`,
        done ? 1 : 0, FEEDBACK.adminLimit,
      )
      .toArray()
      .map((r) => ({ ...toEntry(r), nickname: r.nickname }));
  }

  openCount(): number {
    return this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM feedback WHERE done = 0").one().n;
  }

  /** 없는 글이면 false */
  update(id: number, reply: string, done: boolean): boolean {
    return this.sql.exec("UPDATE feedback SET reply = ?, done = ? WHERE id = ? RETURNING id", reply, done ? 1 : 0, id).toArray().length > 0;
  }

  remove(id: number): boolean {
    return this.sql.exec("DELETE FROM feedback WHERE id = ? RETURNING id", id).toArray().length > 0;
  }
}
