import express from "express";
import Database from "better-sqlite3";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 8080;
const DB_PATH = process.env.DB_PATH || path.join(__dirname, "raid-sync.db");
const WEB_DIR = process.env.WEB_DIR || path.join(__dirname, "..", "web", "dist");

/* ---------- DB ---------- */

const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");

db.exec(`
CREATE TABLE IF NOT EXISTS members (
  id        TEXT PRIMARY KEY,
  name      TEXT NOT NULL UNIQUE,
  is_gm     INTEGER NOT NULL DEFAULT 0,
  salt      TEXT,
  pin_hash  TEXT,
  joined_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS raids (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  start      TEXT NOT NULL,
  end        TEXT NOT NULL,
  created_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS member_raids (
  member_id TEXT NOT NULL,
  raid_id   TEXT NOT NULL,
  avail     TEXT NOT NULL DEFAULT '{}',
  magatama  INTEGER NOT NULL DEFAULT 0,
  tsurugi   INTEGER NOT NULL DEFAULT 0,
  shin_kyomei INTEGER NOT NULL DEFAULT 0,
  kyomei    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (member_id, raid_id),
  FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE,
  FOREIGN KEY (raid_id)   REFERENCES raids(id)   ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS tokens (
  token      TEXT PRIMARY KEY,
  member_id  TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE
);
`);
db.pragma("foreign_keys = ON");

// 既存の DB に後から足した列を追加する
const mrCols = db.prepare("PRAGMA table_info(member_raids)").all().map((c) => c.name);
for (const col of ["shin_kyomei", "kyomei"]) {
  if (!mrCols.includes(col)) {
    db.exec(`ALTER TABLE member_raids ADD COLUMN ${col} INTEGER NOT NULL DEFAULT 0`);
  }
}
// 在庫を最後に変えた日時（ミリ秒）。日程の入力では変わらない。記録前の行は NULL
if (!mrCols.includes("items_at")) db.exec("ALTER TABLE member_raids ADD COLUMN items_at INTEGER");
// 開催の開始・終了時刻（HH:MM）。既存の開催は終日扱い
const raidCols = db.prepare("PRAGMA table_info(raids)").all().map((c) => c.name);
if (!raidCols.includes("start_time")) {
  db.exec(`ALTER TABLE raids ADD COLUMN start_time TEXT NOT NULL DEFAULT '00:00'`);
}
if (!raidCols.includes("end_time")) {
  db.exec(`ALTER TABLE raids ADD COLUMN end_time TEXT NOT NULL DEFAULT '23:59'`);
}

// 進捗度（アカウントごと。開催には紐づかない）：レベルと、進捗の幅（下限〜上限 %）
const memberCols = db.prepare("PRAGMA table_info(members)").all().map((c) => c.name);
for (const col of ["prog_level", "prog_min", "prog_max", "prog_at"]) {
  if (!memberCols.includes(col)) db.exec(`ALTER TABLE members ADD COLUMN ${col} INTEGER`);
}
const PROG_LEVELS = [4, 5];

/* ---------- ヘルパー ---------- */

const rand = (n = 16) => crypto.randomBytes(n).toString("hex");
const hashPin = (pin, salt) =>
  crypto.createHash("sha256").update(`${salt}:${pin}`).digest("hex");
const newId = (p) => `${p}${Date.now().toString(36)}${rand(3)}`;

const issueToken = (memberId) => {
  const token = rand(24);
  db.prepare("INSERT INTO tokens (token, member_id, created_at) VALUES (?,?,?)")
    .run(token, memberId, Date.now());
  return token;
};

const memberByToken = (token) => {
  if (!token) return null;
  const row = db.prepare(`
    SELECT m.* FROM tokens t JOIN members m ON m.id = t.member_id WHERE t.token = ?
  `).get(token);
  return row || null;
};

const publicMember = (m) => ({
  id: m.id,
  name: m.name,
  isGM: !!m.is_gm,
  hasPin: !!m.pin_hash,
  joinedAt: m.joined_at,
  progress: m.prog_level == null ? null
    : { level: m.prog_level, min: m.prog_min, max: m.prog_max, at: m.prog_at },
  raids: Object.fromEntries(
    db.prepare("SELECT * FROM member_raids WHERE member_id = ?").all(m.id)
      .map((r) => [r.raid_id, {
        avail: JSON.parse(r.avail),
        magatama: r.magatama,
        tsurugi: r.tsurugi,
        shinKyomei: r.shin_kyomei,
        kyomei: r.kyomei,
        itemsAt: r.items_at,
      }])
  ),
});

const publicRaid = (r) => ({
  id: r.id, name: r.name, start: r.start, end: r.end,
  startTime: r.start_time, endTime: r.end_time,
  createdBy: r.created_by, createdAt: r.created_at,
});

const auth = (req, res, next) => {
  const token = (req.headers.authorization || "").replace(/^Bearer /, "");
  const m = memberByToken(token);
  if (!m) return res.status(401).json({ error: "ログインし直してください" });
  req.member = m;
  next();
};

/* ---------- API ---------- */

const app = express();
// 画像のアップロードだけは大きい本文を受け付ける（ほかは 256kb まで）
const smallJson = express.json({ limit: "256kb" });
const bigJson = express.json({ limit: "12mb" });
app.use((req, res, next) =>
  (req.method === "POST" && req.path === "/api/parties" ? next() : smallJson(req, res, next)));

// 現在の状態（メンバーと開催をまとめて返す）
app.get("/api/state", (req, res) => {
  res.json({
    members: db.prepare("SELECT * FROM members ORDER BY joined_at").all().map(publicMember),
    raids: db.prepare("SELECT * FROM raids ORDER BY start DESC").all().map(publicRaid),
  });
});

// 新規登録
app.post("/api/register", (req, res) => {
  const name = String(req.body.name || "").trim().slice(0, 16);
  const asGM = !!req.body.isGM;
  const pin = String(req.body.pin || "");
  if (!name) return res.status(400).json({ error: "名前を入力してください" });
  // 「soil」を含む名前には削除の権限がつくため、新しい登録は受け付けない
  if (/soil/i.test(name)) return res.status(403).json({ error: "その名前では登録できません。別の名前にしてください" });
  if (db.prepare("SELECT 1 FROM members WHERE name = ?").get(name)) {
    return res.status(409).json({ error: "その名前はすでに使われています" });
  }
  if (asGM && pin.length < 4) {
    return res.status(400).json({ error: "合言葉は4文字以上にしてください" });
  }
  // 2人目以降のマスターは、今いるマスターのだれかの合言葉（＝許可）が必要
  if (asGM) {
    const gms = db.prepare("SELECT salt, pin_hash FROM members WHERE is_gm = 1").all();
    if (gms.length) {
      const approval = String(req.body.approverPin || "");
      if (!approval) return res.status(403).json({ error: "マスターの登録には、今のギルドマスターの合言葉が必要です" });
      if (!gms.some((g) => hashPin(approval, g.salt) === g.pin_hash)) {
        return res.status(403).json({ error: "今のギルドマスターの合言葉が違います" });
      }
    }
  }
  const salt = asGM ? rand(8) : null;
  const id = newId("m_");
  db.prepare(`
    INSERT INTO members (id, name, is_gm, salt, pin_hash, joined_at) VALUES (?,?,?,?,?,?)
  `).run(id, name, asGM ? 1 : 0, salt, asGM ? hashPin(pin, salt) : null, Date.now());
  const m = db.prepare("SELECT * FROM members WHERE id = ?").get(id);
  res.json({ member: publicMember(m), token: issueToken(id) });
});

// ログイン（名前だけ。ギルドマスターは合言葉も必要）
app.post("/api/login", (req, res) => {
  const name = String(req.body.name || "").trim();
  const pin = String(req.body.pin || "");
  const m = db.prepare("SELECT * FROM members WHERE name = ?").get(name);
  if (!m) return res.status(404).json({ error: "その名前のアカウントが見つかりません" });
  // 合言葉のないマスター（あとからマスターにした人）は、最初のログインで合言葉を決める
  if (m.is_gm && !m.pin_hash) {
    if (pin.length < 4) {
      return res.status(401).json({ error: "初めてのログインです。合言葉（4文字以上）を決めてください", setPin: true });
    }
    const salt = rand(8);
    db.prepare("UPDATE members SET salt = ?, pin_hash = ? WHERE id = ?").run(salt, hashPin(pin, salt), m.id);
    const updated = db.prepare("SELECT * FROM members WHERE id = ?").get(m.id);
    return res.json({ member: publicMember(updated), token: issueToken(m.id) });
  }
  if (m.is_gm || m.pin_hash) {
    if (!pin) {
      return res.status(401).json({ error: m.is_gm ? "ギルドマスターの合言葉を入力してください" : "合言葉を入力してください" });
    }
    if (hashPin(pin, m.salt) !== m.pin_hash) {
      return res.status(401).json({ error: "合言葉が違います" });
    }
  }
  res.json({ member: publicMember(m), token: issueToken(m.id) });
});

app.post("/api/logout", auth, (req, res) => {
  const token = (req.headers.authorization || "").replace(/^Bearer /, "");
  db.prepare("DELETE FROM tokens WHERE token = ?").run(token);
  res.json({ ok: true });
});

// 開催期間を変えたときのリセット：その開催の日程と在庫、全員の進捗度、攻略パーティーの画像を消す。
// 消す前の DB と画像は backups/reset-<日時>/ に控える
const BACKUP_DIR = process.env.BACKUP_DIR || path.join(path.dirname(DB_PATH), "backups");
const RESET_CONFIRM = "開催期間を変えると、この開催の日程と在庫、全員の進捗度、攻略パーティーの画像がすべて消えます。確認してから保存してください";
const backupStamp = () => // 日本時間の 20261219-043000
  new Date(Date.now() + 9 * 3600000).toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
async function resetForNewPeriod(raidId, applyRaid) {
  const dir = path.join(BACKUP_DIR, `reset-${backupStamp()}`);
  fs.mkdirSync(path.join(dir, "uploads"), { recursive: true });
  await db.backup(path.join(dir, "raid-sync.db"));
  const files = db.transaction(() => {
    applyRaid();
    db.prepare("DELETE FROM member_raids WHERE raid_id = ?").run(raidId);
    db.prepare("UPDATE members SET prog_level=NULL, prog_min=NULL, prog_max=NULL, prog_at=NULL").run();
    const list = db.prepare("SELECT file FROM parties").all().map((p) => p.file);
    db.prepare("DELETE FROM parties").run();
    return list;
  })();
  for (const f of files) {
    const from = path.join(UPLOAD_DIR, f), to = path.join(dir, "uploads", f);
    try { fs.renameSync(from, to); }
    catch { try { fs.copyFileSync(from, to); fs.rmSync(from, { force: true }); } catch { /* 画像がないときは何もしない */ } }
  }
  return dir;
}

// 開催の作成・更新
app.put("/api/raids/:id", auth, async (req, res) => {
  const { id } = req.params;
  const { name, start, end } = req.body;
  const startTime = req.body.startTime || "00:00";
  const endTime = req.body.endTime || "23:59";
  const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s);
  const isTime = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
  if (!name || !start || !end) return res.status(400).json({ error: "入力が足りません" });
  if (!isDate(start) || !isDate(end)) return res.status(400).json({ error: "日付の形式が正しくありません" });
  if (!isTime(startTime) || !isTime(endTime)) return res.status(400).json({ error: "時刻の形式が正しくありません" });
  if (`${end} ${endTime}` <= `${start} ${startTime}`) {
    return res.status(400).json({ error: "終了日時は開始日時より後にしてください" });
  }
  const exists = db.prepare("SELECT * FROM raids WHERE id = ?").get(id);
  if (exists) {
    const update = () => db.prepare("UPDATE raids SET name=?, start=?, end=?, start_time=?, end_time=? WHERE id=?")
      .run(name, start, end, startTime, endTime, id);
    const periodChanged = exists.start !== start || exists.end !== end
      || (exists.start_time || "00:00") !== startTime || (exists.end_time || "23:59") !== endTime;
    if (!periodChanged) {
      update();
    } else {
      if (!canDelete(req.member)) {
        return res.status(403).json({ error: "開催期間を変えられるのはギルドマスターだけです" });
      }
      if (req.body.confirmReset !== true) return res.status(409).json({ error: RESET_CONFIRM, needConfirm: true });
      try {
        const dir = await resetForNewPeriod(id, update);
        console.log(`開催期間の変更でリセット（${req.member.name}）。控え: ${dir}`);
      } catch (e) {
        console.error("リセットに失敗", e);
        return res.status(500).json({ error: "リセットに失敗しました。もう一度お試しください" });
      }
    }
  } else {
    db.prepare(`
      INSERT INTO raids (id, name, start, end, start_time, end_time, created_by, created_at)
      VALUES (?,?,?,?,?,?,?,?)
    `).run(id, name, start, end, startTime, endTime, req.member.name, Date.now());
  }
  res.json(publicRaid(db.prepare("SELECT * FROM raids WHERE id = ?").get(id)));
});

// 開催の削除（その開催の全員の日程と在庫も消える）。できるのはギルドマスター・許可されたメンバーだけ。
// 消す前の DB を backups/delete-<日時>/ に控える
app.delete("/api/raids/:id", auth, async (req, res) => {
  if (!canDelete(req.member)) return res.status(403).json({ error: "開催を削除できるのはギルドマスターだけです" });
  const r = db.prepare("SELECT * FROM raids WHERE id = ?").get(req.params.id);
  if (!r) return res.json({ ok: true });
  try {
    const dir = path.join(BACKUP_DIR, `delete-${backupStamp()}`);
    fs.mkdirSync(dir, { recursive: true });
    await db.backup(path.join(dir, "raid-sync.db"));
    db.prepare("DELETE FROM raids WHERE id = ?").run(r.id);
    console.log(`開催「${r.name}」を削除（${req.member.name}）。控え: ${dir}`);
  } catch (e) {
    console.error("開催の削除に失敗", e);
    return res.status(500).json({ error: "削除に失敗しました。もう一度お試しください" });
  }
  res.json({ ok: true });
});

// 自分の開催ごとのデータ（予定・在庫）
app.put("/api/me/raids/:raidId", auth, (req, res) => {
  const { raidId } = req.params;
  if (!db.prepare("SELECT 1 FROM raids WHERE id = ?").get(raidId)) {
    return res.status(404).json({ error: "その開催は見つかりません" });
  }
  const cur = db.prepare("SELECT * FROM member_raids WHERE member_id=? AND raid_id=?")
    .get(req.member.id, raidId) || { avail: "{}", magatama: 0, tsurugi: 0, shin_kyomei: 0, kyomei: 0, items_at: null };
  const num = (key, curVal) => (req.body[key] !== undefined ? Number(req.body[key]) || 0 : curVal);
  const avail = req.body.avail !== undefined ? JSON.stringify(req.body.avail) : cur.avail;
  const magatama = num("magatama", cur.magatama);
  const tsurugi = num("tsurugi", cur.tsurugi);
  const shinKyomei = num("shinKyomei", cur.shin_kyomei);
  const kyomei = num("kyomei", cur.kyomei);
  // 在庫の数字が1つでも変わったときだけ更新日時を付け直す
  const itemsChanged = magatama !== cur.magatama || tsurugi !== cur.tsurugi
    || shinKyomei !== cur.shin_kyomei || kyomei !== cur.kyomei;
  const itemsAt = itemsChanged ? Date.now() : cur.items_at;
  db.prepare(`
    INSERT INTO member_raids (member_id, raid_id, avail, magatama, tsurugi, shin_kyomei, kyomei, items_at)
    VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(member_id, raid_id) DO UPDATE SET avail=excluded.avail,
      magatama=excluded.magatama, tsurugi=excluded.tsurugi,
      shin_kyomei=excluded.shin_kyomei, kyomei=excluded.kyomei, items_at=excluded.items_at
  `).run(req.member.id, raidId, avail, magatama, tsurugi, shinKyomei, kyomei, itemsAt);
  res.json({ ok: true, itemsAt });
});

// 自分の進捗度（レベルと、進捗の幅 下限〜上限 %）。clear: true で未入力に戻す
app.put("/api/me/progress", auth, (req, res) => {
  if (req.body.clear) {
    db.prepare("UPDATE members SET prog_level=NULL, prog_min=NULL, prog_max=NULL, prog_at=NULL WHERE id=?")
      .run(req.member.id);
    return res.json({ progress: null });
  }
  const level = Number(req.body.level);
  const min = Number(req.body.min);
  const max = Number(req.body.max);
  if (!PROG_LEVELS.includes(level)) return res.status(400).json({ error: "レベルは Lv4 か Lv5 を選んでください" });
  const ok = (n) => Number.isInteger(n) && n >= 0 && n <= 100;
  if (!ok(min) || !ok(max)) return res.status(400).json({ error: "進捗は 0〜100% の整数で入力してください" });
  if (min > max) return res.status(400).json({ error: "下限は上限以下にしてください" });
  const at = Date.now();
  db.prepare("UPDATE members SET prog_level=?, prog_min=?, prog_max=?, prog_at=? WHERE id=?")
    .run(level, min, max, at, req.member.id);
  res.json({ progress: { level, min, max, at } });
});

// アカウントを削除できるのは、ギルドマスターと名前に「soil」を含むメンバー（大文字小文字は区別しない）
const canDelete = (m) => !!m.is_gm || /soil/i.test(m.name);
const NO_DELETE = "アカウントを削除できるのはギルドマスターと許可されたメンバーだけです";

// 自分の合言葉を設定・変更する（削除の権限がある、マスター以外のメンバー用）
app.put("/api/me/pin", auth, (req, res) => {
  const m = req.member;
  if (m.is_gm || !canDelete(m)) return res.status(403).json({ error: "このアカウントでは合言葉を設定できません" });
  const pin = String(req.body.pin || "");
  if (pin.length < 4) return res.status(400).json({ error: "合言葉は4文字以上にしてください" });
  if (m.pin_hash && hashPin(String(req.body.currentPin || ""), m.salt) !== m.pin_hash) {
    return res.status(401).json({ error: "今の合言葉が違います" });
  }
  const salt = rand(8);
  db.prepare("UPDATE members SET salt = ?, pin_hash = ? WHERE id = ?").run(salt, hashPin(pin, salt), m.id);
  res.json({ ok: true });
});

// 自分のアカウントを削除（予定・在庫・ログイン情報もまとめて消える）
app.delete("/api/me", auth, (req, res) => {
  if (!canDelete(req.member)) return res.status(403).json({ error: NO_DELETE });
  if (req.member.is_gm) {
    const others = db.prepare("SELECT COUNT(*) n FROM members WHERE is_gm = 1 AND id != ?").get(req.member.id).n;
    if (!others) {
      return res.status(400).json({ error: "ギルドマスターがあなただけなので削除できません。先に別のマスターを登録してください" });
    }
  }
  db.prepare("DELETE FROM members WHERE id = ?").run(req.member.id);
  res.json({ ok: true });
});

// メンバー削除（ギルドマスターと許可されたメンバー。マスターを消せるのはマスターだけ）
app.delete("/api/members/:id", auth, (req, res) => {
  if (!canDelete(req.member)) return res.status(403).json({ error: NO_DELETE });
  if (req.member.id === req.params.id) return res.status(400).json({ error: "自分は削除できません" });
  const target = db.prepare("SELECT is_gm FROM members WHERE id = ?").get(req.params.id);
  if (target?.is_gm && !req.member.is_gm) {
    return res.status(403).json({ error: "ギルドマスターを削除できるのはギルドマスターだけです" });
  }
  db.prepare("DELETE FROM members WHERE id = ?").run(req.params.id);
  res.json({ ok: true });
});

/* ---------- 静的配信 ---------- */

/* ---------- 攻略パーティー（画像の共有） ---------- */

// 載せた人の名前は member_name に写しておく（アカウントが消えても名前が残るように、members への外部キーは付けない）
db.exec(`
CREATE TABLE IF NOT EXISTS parties (
  id          TEXT PRIMARY KEY,
  member_id   TEXT,
  member_name TEXT NOT NULL,
  memo        TEXT NOT NULL DEFAULT '',
  file        TEXT NOT NULL,
  mime        TEXT NOT NULL,
  bytes       INTEGER NOT NULL,
  created_at  INTEGER NOT NULL
);
`);
// 投稿者名と投稿日時（入力で付けられる。member_name / created_at は実際に載せたアカウントと時刻）
const partyCols = db.prepare("PRAGMA table_info(parties)").all().map((c) => c.name);
if (!partyCols.includes("author")) db.exec("ALTER TABLE parties ADD COLUMN author TEXT");
if (!partyCols.includes("posted_at")) db.exec("ALTER TABLE parties ADD COLUMN posted_at INTEGER");
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, "uploads");
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_PARTIES = 500;
// 中身の先頭バイトで画像の種類を確かめる（宣言された種類は信用しない）
const sniffImage = (buf) => {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: "image/jpeg", ext: "jpg" };
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: "image/png", ext: "png" };
  if (buf.length > 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return { mime: "image/webp", ext: "webp" };
  return null;
};
const publicParty = (p) => ({
  id: p.id, memberId: p.member_id, uploader: p.member_name, memo: p.memo, createdAt: p.created_at,
  author: p.author || p.member_name, postedAt: p.posted_at || p.created_at,
  url: `/api/parties/${p.id}/image`,
});

app.get("/api/parties", (_req, res) => {
  res.json({ parties: db.prepare("SELECT * FROM parties ORDER BY COALESCE(posted_at, created_at) DESC, created_at DESC").all().map(publicParty) });
});

app.post("/api/parties", auth, bigJson, (req, res) => { // ログインを先に確かめてから大きい本文を読む
  const memo = String(req.body.memo || "").trim().slice(0, 60);
  const author = String(req.body.author || "").trim().slice(0, 16) || req.member.name;
  const postedAt = req.body.postedAt === undefined || req.body.postedAt === "" ? Date.now() : Number(req.body.postedAt);
  // 2000年〜2100年のあいだのミリ秒だけ受け付ける
  if (!Number.isInteger(postedAt) || postedAt < 946684800000 || postedAt > 4102444800000) {
    return res.status(400).json({ error: "投稿日時の形式が正しくありません" });
  }
  const m = /^data:image\/[a-z+.-]+;base64,(.+)$/i.exec(String(req.body.image || ""));
  if (!m) return res.status(400).json({ error: "画像を選んでください" });
  const buf = Buffer.from(m[1], "base64");
  if (buf.length > MAX_IMAGE_BYTES) return res.status(413).json({ error: "画像が大きすぎます（8MB まで）" });
  const kind = sniffImage(buf);
  if (!kind) return res.status(400).json({ error: "JPEG・PNG・WebP の画像だけを載せられます" });
  if (db.prepare("SELECT COUNT(*) n FROM parties").get().n >= MAX_PARTIES) {
    return res.status(400).json({ error: `載せられるのは ${MAX_PARTIES} 枚までです。古いものを削除してください` });
  }
  const id = newId("p_");
  const file = `${id}.${kind.ext}`;
  fs.writeFileSync(path.join(UPLOAD_DIR, file), buf);
  db.prepare(`
    INSERT INTO parties (id, member_id, member_name, memo, file, mime, bytes, created_at, author, posted_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)
  `).run(id, req.member.id, req.member.name, memo, file, kind.mime, buf.length, Date.now(), author, postedAt);
  res.json({ party: publicParty(db.prepare("SELECT * FROM parties WHERE id = ?").get(id)) });
});

app.get("/api/parties/:id/image", (req, res) => {
  const p = db.prepare("SELECT file, mime FROM parties WHERE id = ?").get(req.params.id);
  if (!p) return res.status(404).end();
  res.set({ "Content-Type": p.mime, "X-Content-Type-Options": "nosniff", "Cache-Control": "public, max-age=31536000, immutable" });
  res.sendFile(path.join(UPLOAD_DIR, p.file));
});

// メモ（名前）の変更。できるのは載せた本人と、ギルドマスター・許可されたメンバー
app.patch("/api/parties/:id", auth, (req, res) => {
  const p = db.prepare("SELECT * FROM parties WHERE id = ?").get(req.params.id);
  if (!p) return res.status(404).json({ error: "見つかりません" });
  if (p.member_id !== req.member.id && !canDelete(req.member)) {
    return res.status(403).json({ error: "変更できるのは載せた本人とギルドマスターだけです" });
  }
  if (typeof req.body.memo !== "string") return res.status(400).json({ error: "メモを入力してください" });
  const memo = req.body.memo.trim().slice(0, 60);
  db.prepare("UPDATE parties SET memo = ? WHERE id = ?").run(memo, p.id);
  res.json({ party: publicParty(db.prepare("SELECT * FROM parties WHERE id = ?").get(p.id)) });
});

// 削除できるのは載せた本人と、ギルドマスター・許可されたメンバー
app.delete("/api/parties/:id", auth, (req, res) => {
  const p = db.prepare("SELECT * FROM parties WHERE id = ?").get(req.params.id);
  if (!p) return res.status(404).json({ error: "見つかりません" });
  if (p.member_id !== req.member.id && !canDelete(req.member)) {
    return res.status(403).json({ error: "削除できるのは載せた本人とギルドマスターだけです" });
  }
  db.prepare("DELETE FROM parties WHERE id = ?").run(p.id);
  fs.rmSync(path.join(UPLOAD_DIR, p.file), { force: true });
  res.json({ ok: true });
});

/* ---------- CSV ダウンロード（ギルドマスター・許可されたメンバーだけ） ---------- */

const jst = (v) => (v == null ? "" : new Date(v).toLocaleString("ja-JP", {
  timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
}));
const slotText = (i) => (i >= 48 ? "24:00" : `${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`);
const availText = (json) => {
  let o;
  try { o = JSON.parse(json || "{}"); } catch { return ""; }
  return Object.keys(o).sort().filter((k) => Array.isArray(o[k]) && o[k].length).map((k) => {
    const s = [...o[k]].sort((a, b) => a - b), parts = [];
    let a = s[0], p = s[0];
    for (const x of s.slice(1)) {
      if (x === p + 1) { p = x; continue; }
      parts.push(`${slotText(a)}-${slotText(p + 1)}`); a = p = x;
    }
    parts.push(`${slotText(a)}-${slotText(p + 1)}`);
    return `${k.slice(5).replace("-", "/")} ${parts.join(",")}`;
  }).join(" / ");
};
// Excel で数式として読まれないよう、= + - @ で始まる文字には ' を付ける
const csvCell = (v) => {
  if (v == null) return "";
  let s = String(v);
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const EXPORTS = {
  members: () => [
    ["ID", "名前", "マスター", "登録日時", "進捗レベル", "進捗下限%", "進捗上限%", "進捗の更新日時"],
    ...db.prepare("SELECT * FROM members ORDER BY joined_at").all().map((m) => [
      m.id, m.name, m.is_gm ? "はい" : "", jst(m.joined_at), m.prog_level ? `Lv${m.prog_level}` : "",
      m.prog_min, m.prog_max, jst(m.prog_at),
    ]),
  ],
  raids: () => [
    ["ID", "名前", "開始日", "開始時刻", "終了日", "終了時刻", "作成者", "作成日時"],
    ...db.prepare("SELECT * FROM raids ORDER BY start").all().map((r) => [
      r.id, r.name, r.start, r.start_time, r.end, r.end_time, r.created_by, jst(r.created_at),
    ]),
  ],
  stock: () => [
    ["レイド", "メンバー", "マガタマ", "ツルギ", "真共鳴", "共鳴", "在庫の更新日時", "参加できる時間"],
    ...db.prepare(`SELECT mr.*, m.name AS mname, r.name AS rname, r.start AS rstart FROM member_raids mr
      LEFT JOIN members m ON m.id = mr.member_id LEFT JOIN raids r ON r.id = mr.raid_id
      ORDER BY r.start, m.joined_at`).all().map((x) => [
      x.rname, x.mname, x.magatama, x.tsurugi, x.shin_kyomei, x.kyomei, jst(x.items_at), availText(x.avail),
    ]),
  ],
  parties: () => [
    ["ID", "載せた人", "投稿者名", "メモ", "投稿日時", "載せた日時", "画像ファイル", "サイズ(KB)"],
    ...db.prepare("SELECT * FROM parties ORDER BY COALESCE(posted_at, created_at) DESC").all().map((p) => [
      p.id, p.member_name, p.author, p.memo, jst(p.posted_at), jst(p.created_at), p.file, Math.round(p.bytes / 1024),
    ]),
  ],
};

app.get("/api/export/:name", auth, (req, res) => {
  if (!canDelete(req.member)) return res.status(403).json({ error: "ダウンロードできるのはギルドマスターだけです" });
  const make = Object.hasOwn(EXPORTS, req.params.name) && EXPORTS[req.params.name];
  if (!make) return res.status(404).json({ error: "見つかりません" });
  const csv = make().map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
  const day = jst(Date.now()).slice(0, 10).replace(/\//g, "");
  res.set({
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="raid-sync-${req.params.name}-${day}.csv"`,
    "Cache-Control": "no-store",
  });
  res.send("﻿" + csv);
});

app.use(express.static(WEB_DIR));
app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(WEB_DIR, "index.html")));

app.listen(PORT, "0.0.0.0", () => {
  console.log(`RAID SYNC listening on http://0.0.0.0:${PORT}`);
});
