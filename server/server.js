import express from "express";
import Database from "better-sqlite3";
import crypto from "node:crypto";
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
app.use(express.json({ limit: "256kb" }));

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

// 開催の作成・更新
app.put("/api/raids/:id", auth, (req, res) => {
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
  const exists = db.prepare("SELECT 1 FROM raids WHERE id = ?").get(id);
  if (exists) {
    db.prepare("UPDATE raids SET name=?, start=?, end=?, start_time=?, end_time=? WHERE id=?")
      .run(name, start, end, startTime, endTime, id);
  } else {
    db.prepare(`
      INSERT INTO raids (id, name, start, end, start_time, end_time, created_by, created_at)
      VALUES (?,?,?,?,?,?,?,?)
    `).run(id, name, start, end, startTime, endTime, req.member.name, Date.now());
  }
  res.json(publicRaid(db.prepare("SELECT * FROM raids WHERE id = ?").get(id)));
});

app.delete("/api/raids/:id", auth, (req, res) => {
  db.prepare("DELETE FROM raids WHERE id = ?").run(req.params.id);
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

app.use(express.static(WEB_DIR));
app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(WEB_DIR, "index.html")));

app.listen(PORT, "0.0.0.0", () => {
  console.log(`RAID SYNC listening on http://0.0.0.0:${PORT}`);
});
