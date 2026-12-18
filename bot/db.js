import Database from "better-sqlite3";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

// DB_PATH が相対パスならプロジェクトのルートから数える
export const resolveDbPath = (p) =>
  p ? path.resolve(ROOT, p) : path.join(ROOT, "server", "raid-sync.db");

// 今日の日付（Asia/Tokyo）を YYYY-MM-DD で返す
export const tokyoToday = (now = new Date()) =>
  new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(now);

// 在庫の項目（コマンドのオプション名 → member_raids の列名）
export const STOCK_FIELDS = [
  { key: "magatama", column: "magatama", label: "マガタマ" },
  { key: "tsurugi", column: "tsurugi", label: "ツルギ" },
  { key: "shin_kyomei", column: "shin_kyomei", label: "真共鳴" },
  { key: "kyomei", column: "kyomei", label: "共鳴" },
];

export function openDb(dbPath) {
  const db = new Database(dbPath);
  db.pragma("busy_timeout = 5000"); // サーバーが書き込み中でも待ってから実行する
  db.pragma("foreign_keys = ON");

  db.exec(`
  CREATE TABLE IF NOT EXISTS discord_links (
    discord_user_id TEXT PRIMARY KEY,
    member_id       TEXT NOT NULL UNIQUE,
    linked_at       INTEGER NOT NULL,
    FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE
  );
  `);

  const q = {
    memberByName: db.prepare("SELECT * FROM members WHERE name = ?"),
    searchMembers: db.prepare(`
      SELECT name FROM members WHERE instr(name, ?) > 0 ORDER BY joined_at LIMIT 25
    `),
    allMembers: db.prepare("SELECT * FROM members ORDER BY joined_at"),
    linkByUser: db.prepare(`
      SELECT m.* FROM discord_links l JOIN members m ON m.id = l.member_id
      WHERE l.discord_user_id = ?
    `),
    linkByMember: db.prepare("SELECT * FROM discord_links WHERE member_id = ?"),
    upsertLink: db.prepare(`
      INSERT INTO discord_links (discord_user_id, member_id, linked_at) VALUES (?,?,?)
      ON CONFLICT(discord_user_id) DO UPDATE SET member_id=excluded.member_id, linked_at=excluded.linked_at
    `),
    activeRaid: db.prepare(`
      SELECT * FROM raids WHERE start <= ? AND end >= ? ORDER BY start DESC, created_at DESC LIMIT 1
    `),
    memberRaid: db.prepare("SELECT * FROM member_raids WHERE member_id = ? AND raid_id = ?"),
    ensureMemberRaid: db.prepare("INSERT OR IGNORE INTO member_raids (member_id, raid_id) VALUES (?,?)"),
  };
  // 在庫の更新日時の列（サーバーより先にボットが起動しても書けるように、ここでも足す）
  const mrCols = db.prepare("PRAGMA table_info(member_raids)").all().map((c) => c.name);
  if (mrCols.length && !mrCols.includes("items_at")) {
    try { db.exec("ALTER TABLE member_raids ADD COLUMN items_at INTEGER"); } catch { /* サーバーが同時に足した */ }
  }
  const touchItems = db.prepare("UPDATE member_raids SET items_at = ? WHERE member_id = ? AND raid_id = ?");

  // 列ごとの UPDATE（列名は STOCK_FIELDS の固定値だけを使う）
  const setColumn = Object.fromEntries(STOCK_FIELDS.map(({ key, column }) => [
    key, db.prepare(`UPDATE member_raids SET ${column} = ? WHERE member_id = ? AND raid_id = ?`),
  ]));

  // 名前の候補（autocomplete 用、最大25件）
  const searchMemberNames = (text) => q.searchMembers.all(String(text || "")).map((r) => r.name);

  // Discord ユーザーと RAID SYNC のメンバーを紐付ける
  const link = (discordUserId, name) => {
    const member = q.memberByName.get(String(name || "").trim());
    if (!member) return { error: "その名前のメンバーは見つかりません。先に Web で登録してください" };
    const taken = q.linkByMember.get(member.id);
    if (taken && taken.discord_user_id !== discordUserId) {
      return { error: `「${member.name}」はすでに別の Discord ユーザーと連携されています` };
    }
    const prev = q.linkByUser.get(discordUserId);
    q.upsertLink.run(discordUserId, member.id, Date.now());
    return { member, previous: prev && prev.id !== member.id ? prev : null };
  };

  const linkedMember = (discordUserId) => q.linkByUser.get(discordUserId) || null;

  const activeRaid = (today = tokyoToday()) => q.activeRaid.get(today, today) || null;

  // 指定された項目だけを書き換える（ほかの列には触れない）
  const updateStock = db.transaction((memberId, raidId, patch) => {
    q.ensureMemberRaid.run(memberId, raidId);
    const before = q.memberRaid.get(memberId, raidId);
    for (const { key } of STOCK_FIELDS) {
      if (patch[key] !== undefined) setColumn[key].run(patch[key], memberId, raidId);
    }
    const after = q.memberRaid.get(memberId, raidId);
    // 在庫の数字が1つでも変わったときだけ更新日時を付け直す
    if (STOCK_FIELDS.some(({ column }) => before[column] !== after[column])) {
      touchItems.run(Date.now(), memberId, raidId);
    }
    return { before, after: q.memberRaid.get(memberId, raidId) };
  });

  // 開催ごとの全メンバーの在庫（未入力の人は0）
  const stockList = (raidId) => {
    const rows = q.allMembers.all().map((m) => {
      const r = q.memberRaid.get(m.id, raidId);
      const row = { name: m.name, isGM: !!m.is_gm };
      for (const { key, column } of STOCK_FIELDS) row[key] = r?.[column] || 0;
      return row;
    });
    const total = Object.fromEntries(STOCK_FIELDS.map(({ key }) => [
      key, rows.reduce((a, r) => a + r[key], 0),
    ]));
    return { rows, total };
  };

  return { db, searchMemberNames, link, linkedMember, activeRaid, updateStock, stockList };
}
