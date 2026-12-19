import { useState, useEffect, useRef, useCallback, useMemo } from "react";

/* ===================== 定数 ===================== */

const TOKEN_KEY = "raidsync.token";    // 端末に保存するログイン情報
const LAST_RAID_KEY = "raidsync.raid";  // 最後に開いた開催
const POLL_MS = 15000;                  // 他の人の入力を取り込む間隔

const SLOT_MIN = 30;
const SLOTS_PER_DAY = 48;
const NIGHT_FROM = 36;           // 18:00
const WD = ["日", "月", "火", "水", "木", "金", "土"];

const slotLabel = (i) => {
  const h = Math.floor((i * SLOT_MIN) / 60) % 24;
  const m = (i * SLOT_MIN) % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
};
const slotEnd = (i) => (i + 1 >= SLOTS_PER_DAY ? "24:00" : slotLabel(i + 1));

const dateKey = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const parseKey = (k) => { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d); };
const mdw = (k) => { const d = parseKey(k); return `${d.getMonth() + 1}/${d.getDate()}(${WD[d.getDay()]})`; };
const daysBetween = (a, b) => Math.round((parseKey(b) - parseKey(a)) / 86400000);

const fmtNum = (n) => Number(n || 0).toLocaleString("ja-JP");
const newId = (p) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/* 開催ごとのデータ（過去の開催は持ち越さない） */
const EMPTY = { avail: {}, magatama: 0, tsurugi: 0, shinKyomei: 0, kyomei: 0 };

/* 在庫の項目（入力欄と一覧の列はこの順に並ぶ） */
const ITEMS = [
  { key: "magatama", label: "マガタマ" },
  { key: "tsurugi", label: "ツルギ" },
  { key: "shinKyomei", label: "真共鳴" },
  { key: "kyomei", label: "共鳴" },
];
const raidOf = (m, rid) => (m?.raids?.[rid]) || EMPTY;

/* アカウントを削除できる人（サーバー側と同じ条件）：ギルドマスターと名前に「soil」を含むメンバー */
const canDelete = (m) => !!m?.isGM || /soil/i.test(m?.name || "");
const canDeleteMember = (me, m) => canDelete(me) && m.id !== me.id && (!m.isGM || !!me.isGM);

/* 開催の開始・終了時刻（時刻のない古い開催は終日扱い） */
const DEFAULT_START_TIME = "15:00";
const DEFAULT_END_TIME = "23:59";
const startTimeOf = (r) => r.startTime || "00:00";
const endTimeOf = (r) => r.endTime || "23:59";
const toMin = (hm) => { const [h, m] = hm.split(":").map(Number); return h * 60 + m; };
const nowHM = () => { const d = new Date(); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };

// その日に選べる時間枠 [from, to)。開始日は開始時刻の枠から、最終日は終了時刻の枠まで
const slotRange = (r, k) => [
  k === r.start ? Math.floor(toMin(startTimeOf(r)) / SLOT_MIN) : 0,
  k === r.end ? Math.ceil(toMin(endTimeOf(r)) / SLOT_MIN) : SLOTS_PER_DAY,
];

const periodLabel = (r) =>
  `${mdw(r.start)} ${startTimeOf(r)} 〜 ${mdw(r.end)} ${endTimeOf(r)}`;

const raidState = (r) => {
  const t = dateKey(new Date());
  const now = `${t} ${nowHM()}`;
  if (now < `${r.start} ${startTimeOf(r)}`) {
    return { cls: "soon", txt: t === r.start ? `${startTimeOf(r)} 開始` : `開始まで ${daysBetween(t, r.start)}日` };
  }
  if (now > `${r.end} ${endTimeOf(r)}`) return { cls: "done", txt: "終了" };
  const left = daysBetween(t, r.end);
  return { cls: "live", txt: left === 0 ? `${endTimeOf(r)} まで` : `残り ${left}日` };
};

/* ===================== スタイル ===================== */

const CSS = `
@import url('https://fonts.googleapis.com/css2?family=Dela+Gothic+One&family=M+PLUS+Rounded+1c:wght@500;700;800&family=Oswald:wght@600;700&display=swap');

.gr {
  display: flow-root;
  --bg: #fff1f8; --surface: #ffffff; --surface-2: #fff7d6;
  --line: #2b1d4e; --line-soft: #e9dcf5;
  --gold: #ff4f9a; --violet: #6c5cff; --mint: #2ed49a; --rose: #ff4f5e; --sun: #ffd23f; --sky: #44c4f2;
  --text: #2b1d4e; --muted: #7d6f9c;
  --pop: 3px 3px 0 var(--line);
  --disp: 'Dela Gothic One', 'M PLUS Rounded 1c', sans-serif;
  --num: 'Oswald', 'Dela Gothic One', 'M PLUS Rounded 1c', sans-serif; /* 数字は長体。漢字・かなは Dela Gothic One に落ちる */
  --body: 'M PLUS Rounded 1c', 'Hiragino Maru Gothic ProN', sans-serif;
  min-height: 100vh;
  background:
    radial-gradient(circle at 12% 18%, rgba(255,210,63,.35) 0 90px, transparent 91px),
    radial-gradient(circle at 92% 8%, rgba(68,196,242,.28) 0 120px, transparent 121px),
    radial-gradient(circle at 85% 85%, rgba(108,92,255,.14) 0 160px, transparent 161px),
    var(--bg);
  background-attachment: fixed;
  color: var(--text); font-family: var(--body); font-weight: 500; -webkit-font-smoothing: antialiased;
  position: relative; isolation: isolate;
}
/* 背景のイラスト：薄く敷き詰める（文字の読みやすさを優先して不透明度は低め） */
.gr::before {
  content: ""; position: fixed; inset: 0; z-index: -1; pointer-events: none;
  background: url("/bg-tile.png") 0 0 / 500px 500px repeat; /* 元画像 bg-hightouch.png を市松・傾きつきで並べたタイル */
  opacity: .12; mix-blend-mode: multiply; /* 白地を背景のピンクに溶かす */
}
.gr *, .gr *::before, .gr *::after { box-sizing: border-box; }
.gr h1,.gr h2,.gr h3,.gr p,.gr ul { margin: 0; padding: 0; }
.gr li { list-style: none; }
.gr button { font-family: var(--body); cursor: pointer; }
.gr button:focus-visible, .gr input:focus-visible { outline: 3px solid var(--sky); outline-offset: 2px; }

.gr-wrap { max-width: 1040px; margin: 0 auto; padding: 0 14px 90px; }

.gr-top {
  position: sticky; top: 0; z-index: 20;
  background: var(--gold); border-bottom: 3px solid var(--line);
  padding: 10px 0; margin-bottom: 18px;
}
.gr-top:has(.gr-account) { z-index: 30; }
.gr-top-in { max-width: 1040px; margin: 0 auto; padding: 0 14px; display: flex; align-items: center; gap: 10px; }
.gr-logo {
  font-family: var(--disp); font-size: 20px; color: #fff; letter-spacing: .04em; line-height: 1.1;
  text-shadow: 2px 2px 0 var(--line);
}
.gr-logo small {
  display: block; font-family: var(--body); font-weight: 800; font-size: 10.5px; color: var(--line);
  letter-spacing: .08em; margin-top: 3px; text-shadow: none;
}
.gr-logo .nw, .gr-gate h2 .nw { white-space: nowrap; }
@media (max-width: 420px) { .gr-logo { font-size: 16px; } }
@media (max-width: 340px) { .gr-logo { font-size: 14.5px; } }
.gr-top-r { margin-left: auto; display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.gr-top-r .gr-btn { white-space: nowrap; }
.gr-avatar {
  width: 36px; height: 36px; border-radius: 50%; display: grid; place-items: center;
  background: var(--sun); border: 3px solid var(--line); box-shadow: 2px 2px 0 var(--line);
  font-family: var(--disp); font-size: 15px; color: var(--line); flex-shrink: 0;
}

.gr-tabs {
  display: flex; gap: 6px; margin-bottom: 18px; padding: 5px;
  background: #fff; border: 3px solid var(--line); border-radius: 999px; box-shadow: var(--pop);
}
.gr-tab {
  flex: 1; background: transparent; border: 0; color: var(--muted);
  border-radius: 999px; padding: 10px 6px; font-size: 14px; font-weight: 800; min-height: 44px;
  transition: color .15s, background .15s;
}
.gr-tab[aria-current="page"] { color: #fff; background: var(--violet); }
.gr-tab:hover:not([aria-current="page"]) { color: var(--text); background: var(--surface-2); }
@media (max-width: 520px) {
  .gr-tabs { gap: 3px; padding: 4px; }
  .gr-tab { font-size: 12.5px; padding: 10px 5px; white-space: nowrap; flex: 1 1 auto; }
}
@media (max-width: 374px) { .gr-tab { font-size: 11.5px; padding: 10px 3px; } }

/* --- 攻略パーティー --- */
.gr-file { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
.gr-pick {
  display: flex; align-items: center; justify-content: center; gap: 8px; width: 100%; min-height: 120px;
  border: 3px dashed var(--line-soft); border-radius: 16px; background: #fffafd; color: var(--violet);
  font-weight: 800; font-size: 14px; cursor: pointer; text-align: center; padding: 14px; line-height: 1.6;
}
.gr-pick:hover { border-color: var(--violet); }
.gr-file:focus-visible + .gr-pick { outline: 3px solid var(--sky); outline-offset: 2px; }
.gr-pick img { max-width: 100%; max-height: 260px; border-radius: 10px; border: 2px solid var(--line); }
.gr-ptgrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 14px; }
.gr-ptcard { border: 3px solid var(--line); border-radius: 16px; background: #fff; overflow: hidden; display: flex; flex-direction: column; }
.gr-ptcard.mine { box-shadow: 3px 3px 0 var(--gold); }
.gr-ptimg { display: block; width: 100%; padding: 0; border: 0; border-bottom: 3px solid var(--line); background: #f6f0fc; cursor: zoom-in; }
.gr-ptimg img { display: block; width: 100%; height: 220px; object-fit: contain; }
.gr-ptbody { padding: 10px 12px 12px; display: flex; flex-direction: column; gap: 4px; }
.gr-ptbody .memo { font-weight: 800; font-size: 14px; word-break: break-all; }
.gr-ptbody .by { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; font-size: 12.5px; font-weight: 800; color: var(--text); }
.gr-ptbody .by .at { font-family: var(--num); font-weight: 600; color: var(--muted); }
.gr-ptbody .by .sp { margin-left: auto; }
.gr-ptbody .memo-row { display: flex; align-items: flex-start; gap: 8px; }
.gr-ptbody .memo-row .memo { flex: 1; min-width: 0; }
.gr-ptbody .memo.none { color: #c6bcd9; font-weight: 700; font-size: 13px; }
.gr-editbtn {
  flex-shrink: 0; background: #fff; border: 2px solid var(--line-soft); color: var(--violet);
  border-radius: 999px; padding: 3px 10px; font-size: 12px; font-weight: 800; min-height: 30px;
}
.gr-editbtn:hover { border-color: var(--violet); }
.gr-ptedit input {
  width: 100%; border: 2.5px solid var(--line); border-radius: 10px; padding: 8px 10px;
  font-family: var(--body); font-weight: 700; font-size: 16px; color: var(--text); background: #fff;
}
.gr-ptbody .up { font-size: 11.5px; font-weight: 700; color: var(--muted); }
/* 日時の入力欄：iPhone の Safari は幅の指定を無視して中身の幅に広がるので、見た目の既定を外して枠に収める */
.gr-ptmeta .gr-field { min-width: 0; }
.gr-field input[type=datetime-local], .gr-field input[type=date], .gr-field input[type=time] {
  display: block; width: 100%; max-width: 100%; min-width: 0;
  -webkit-appearance: none; appearance: none;
  min-height: 46px; font-size: 16px; text-align: left;
}
.gr-field input::-webkit-date-and-time-value { text-align: left; }
.gr-field input::-webkit-datetime-edit { padding: 0; }
@media (max-width: 520px) { .gr-ptmeta { flex-direction: column; gap: 0; } }
.gr-viewer { position: fixed; inset: 0; z-index: 110; background: rgba(20,12,40,.88); display: grid; place-items: center; padding: 14px; }
.gr-viewer img { max-width: 100%; max-height: calc(100dvh - 140px); border-radius: 10px; background: #fff; }
.gr-viewer .cap { color: #fff; font-size: 13px; font-weight: 800; margin-top: 10px; text-align: center; }
.gr-viewer .gr-btn { margin-top: 10px; }

.gr-cols { display: grid; gap: 18px; }
.gr-cols > * { min-width: 0; }
@media (min-width: 900px) { .gr-cols.split { grid-template-columns: 380px 1fr; align-items: start; } }

.gr-panel {
  background: var(--surface); border: 3px solid var(--line); border-radius: 22px;
  padding: 18px; box-shadow: 5px 5px 0 var(--line);
}
.gr-panel + .gr-panel { margin-top: 16px; }
.gr-ttl {
  font-family: var(--disp); font-size: 16px; color: var(--text);
  margin-bottom: 14px; display: flex; align-items: center; gap: 10px;
}
.gr-ttl .sp { margin-left: auto; }

/* --- 開催バー --- */
.gr-evbar {
  display: flex; align-items: center; gap: 11px; flex-wrap: wrap;
  background: var(--sun); border: 3px solid var(--line); border-radius: 20px;
  padding: 14px 16px; margin-bottom: 18px; box-shadow: 5px 5px 0 var(--line);
}
.gr-evname { font-family: var(--disp); font-size: 20px; line-height: 1.2; }
.gr-evdate { font-size: 13px; font-weight: 800; color: var(--line); margin-top: 3px; }
.gr-state {
  font-weight: 800; font-size: 12.5px; padding: 5px 13px; border-radius: 999px;
  border: 2.5px solid var(--line); box-shadow: 2px 2px 0 var(--line); white-space: nowrap;
}
.gr-state.live { background: var(--mint); color: var(--line); }
.gr-state.soon { background: var(--sky); color: var(--line); }
.gr-state.done { background: #eee8f5; color: var(--muted); }
.gr-evbar .gr-state { margin-left: auto; }
.gr-evbar .gr-btn { background: #fff; }

/* --- 開催リスト --- */
.gr-evlist li + li { margin-top: 10px; }
.gr-evcard {
  width: 100%; text-align: left; display: flex; align-items: center; gap: 11px; flex-wrap: wrap;
  background: #fff; border: 3px solid var(--line); border-radius: 16px;
  padding: 13px 15px; color: var(--text); transition: transform .1s, box-shadow .1s;
}
.gr-evcard:hover { transform: translate(-2px,-2px); box-shadow: var(--pop); }
.gr-evcard[aria-current="true"] { background: #ffe3f0; box-shadow: var(--pop); }
.gr-evcard .nm { font-family: var(--disp); font-size: 16px; }
.gr-evcard .dt { font-size: 12.5px; font-weight: 700; color: var(--muted); margin-top: 3px; }

/* --- フォーム --- */
.gr-lead { font-size: 13.5px; color: var(--muted); line-height: 1.8; margin-bottom: 16px; }
.gr-field { display: block; margin-bottom: 12px; min-width: 0; }
.gr-field span { display: block; font-size: 12.5px; font-weight: 800; color: var(--text); margin-bottom: 5px; }
.gr-field input {
  width: 100%; background: #fff; border: 2.5px solid var(--line); border-radius: 12px;
  padding: 10px 12px; color: var(--text); font-family: var(--body); font-weight: 700; font-size: 16px;
}
.gr-field input:focus { outline: 3px solid var(--sky); outline-offset: 1px; }
.gr-field-row { display: flex; gap: 10px; }
.gr-field-row .gr-field { flex: 1; }
/* 日付は時刻より文字が長いので広くとる（スマホ幅で末尾が欠けないように） */
.gr-field-row .gr-field.wide { flex: 1.6; }
@media (max-width: 400px) {
  .gr-field-row { gap: 8px; }
  .gr-field-row .gr-field input { padding-left: 10px; padding-right: 8px; }
}
@media (max-width: 340px) {
  .gr-field-row .gr-field.wide { flex: 1.4; }
  .gr-field-row .gr-field input { padding-left: 8px; padding-right: 6px; }
}

/* --- カレンダー --- */
.gr-cal-head { display: flex; align-items: center; gap: 9px; margin-bottom: 12px; }
.gr-cal-month { font-family: var(--disp); font-size: 20px; }
.gr-nav {
  background: var(--sun); border: 2.5px solid var(--line); color: var(--line); box-shadow: 2px 2px 0 var(--line);
  border-radius: 50%; width: 36px; height: 36px; font-size: 18px; font-weight: 800; line-height: 1;
}
.gr-nav:active { transform: translate(2px,2px); box-shadow: none; }
.gr-grid { display: grid; grid-template-columns: repeat(7, minmax(0,1fr)); gap: 5px; }
.gr-wd { text-align: center; font-size: 12px; font-weight: 800; color: var(--muted); padding: 4px 0; }
.gr-wd.sun { color: var(--rose); } .gr-wd.sat { color: var(--sky); }
.gr-day {
  position: relative; aspect-ratio: 1/1; min-height: 40px;
  background: #fff; border: 2.5px solid var(--line); border-radius: 12px;
  color: var(--text); display: flex; flex-direction: column; align-items: center;
  justify-content: center; gap: 2px; font-size: 14px; padding: 2px; transition: transform .1s, box-shadow .1s;
}
.gr-day.blank { background: transparent; border-color: transparent; pointer-events: none; }
.gr-day.out { opacity: .3; background: transparent; border-style: dashed; border-color: var(--muted); cursor: not-allowed; }
.gr-day.today { background: #e3f6fd; }
.gr-day[aria-pressed="true"] { background: var(--gold); color: #fff; box-shadow: 2px 2px 0 var(--line); transform: translate(-1px,-1px); }
.gr-day:hover:not(.blank):not(.out):not([aria-pressed="true"]) { background: var(--surface-2); }
.gr-day .n { font-family: var(--disp); line-height: 1; }
.gr-day .cnt {
  font-size: 10px; font-weight: 800; line-height: 1; padding: 2px 5px;
  border-radius: 999px; background: var(--violet); color: #fff;
}
.gr-day .cnt.hot { background: var(--sun); color: var(--line); }

/* --- 時間帯 --- */
.gr-slotwrap { touch-action: none; user-select: none; -webkit-user-select: none; }
.gr-slot { display: flex; align-items: center; gap: 8px; padding: 3px 0; }
.gr-slot-time {
  font-weight: 800; font-size: 12px; color: var(--muted); width: 44px;
  flex-shrink: 0; font-variant-numeric: tabular-nums;
}
.gr-slot-time.hour { color: var(--text); }
.gr-slot-me {
  width: 38px; height: 30px; flex-shrink: 0; border-radius: 10px;
  border: 2.5px solid var(--line); background: #fff; color: var(--muted);
  font-size: 15px; font-weight: 800; line-height: 1; display: grid; place-items: center;
  transition: transform .08s;
}
.gr-slot-me.on { background: var(--mint); color: var(--line); box-shadow: 2px 2px 0 var(--line); transform: translate(-1px,-1px); }
.gr-slot-bar {
  position: relative; flex: 1; min-width: 0; height: 30px; background: #f6f0fc;
  border: 2.5px solid var(--line-soft); border-radius: 10px; overflow: hidden;
}
.gr-slot-fill {
  position: absolute; inset: 0 auto 0 0; transition: width .25s;
  background: repeating-linear-gradient(-45deg, #8f82ff 0 8px, #7b6dff 8px 16px);
}
button.gr-slot-bar { display: block; padding: 0; text-align: left; color: inherit; font: inherit; }
.gr-slot-bar:hover { border-color: var(--violet); }
.gr-slot-bar[aria-expanded="true"] { border-color: var(--line); }
.gr-slot-bar.best { border-color: var(--line); }
.gr-slot-bar.best .gr-slot-fill { background: repeating-linear-gradient(-45deg, #ff6aab 0 8px, #ff4f9a 8px 16px); }
.gr-slot-names {
  position: relative; height: 100%; display: flex; align-items: center; padding: 0 10px;
  font-size: 12px; font-weight: 800; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.gr-slot-fill + .gr-slot-names { text-shadow: 0 0 3px #fff, 0 0 3px #fff, 0 0 3px #fff; }
.gr-slot-num {
  font-weight: 800; font-size: 13px; width: 40px; flex-shrink: 0; text-align: right;
  color: var(--muted); font-variant-numeric: tabular-nums;
}
.gr-slot-num.best { color: var(--gold); }

.gr-slot-detail {
  margin: 4px 48px 10px 98px; padding: 12px 14px;
  background: #fff; border: 2.5px solid var(--line); border-radius: 14px; box-shadow: var(--pop);
}
.gr-slot-detail .hd { font-weight: 800; font-size: 13px; color: var(--text); margin-bottom: 8px; }
.gr-slot-detail .sub { font-size: 12px; font-weight: 700; color: var(--muted); margin: 10px 0 6px; }
.gr-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.gr-chip {
  font-size: 12.5px; font-weight: 800; padding: 3px 11px; border-radius: 999px;
  background: #ece9ff; border: 2px solid var(--violet); color: var(--violet);
}
.gr-chip.self { background: var(--gold); border-color: var(--line); color: #fff; }
.gr-chip.off { background: transparent; border-color: var(--line-soft); color: var(--muted); }
@media (max-width: 520px) { .gr-slot-detail { margin-left: 0; margin-right: 0; } }

.gr-best {
  background: var(--gold); color: #fff;
  border: 3px solid var(--line); border-radius: 18px; padding: 14px 16px; box-shadow: var(--pop);
  margin-bottom: 16px; display: flex; align-items: center; gap: 14px; flex-wrap: wrap;
}
.gr-best-lb { font-size: 12px; font-weight: 800; color: #fff; }
.gr-best-tm { font-family: var(--disp); font-size: 28px; color: #fff; line-height: 1.15; text-shadow: 2px 2px 0 var(--line); }
.gr-best-n { margin-left: auto; text-align: right; font-size: 12px; font-weight: 800; color: #fff; }
.gr-best-n b { font-family: var(--disp); font-size: 26px; color: var(--sun); text-shadow: 2px 2px 0 var(--line); }

/* --- 在庫 --- */
.gr-inputs { display: grid; grid-template-columns: minmax(0,1fr) minmax(0,1fr); gap: 12px; }
.gr-inbox { min-width: 0; display: block; }
.gr-inbox span { display: block; font-size: 12.5px; font-weight: 800; color: var(--text); margin-bottom: 5px; }
.gr-numin {
  width: 100%; background: var(--surface-2); border: 2.5px solid var(--line); border-radius: 14px;
  color: var(--gold); font-family: var(--disp); font-size: 30px; line-height: 1.15;
  padding: 8px 12px; text-align: right; font-variant-numeric: tabular-nums;
}
.gr-numin:focus { outline: 3px solid var(--sky); outline-offset: 1px; }

.gr-tblwrap { overflow-x: auto; margin: 0 -4px; }
.gr-tbl { width: 100%; border-collapse: collapse; font-size: 13.5px; }
.gr-tbl th {
  text-align: left; font-size: 12px; color: var(--muted); font-weight: 800;
  padding: 0 8px 8px; border-bottom: 3px solid var(--line);
}
.gr-tbl td { padding: 10px 8px; border-bottom: 2px dashed var(--line-soft); }
.gr-tbl tr.me td { background: #ffe3f0; }
.gr-tbl .num { font-weight: 800; text-align: right; font-variant-numeric: tabular-nums; }
.gr-tbl .num.zero { color: #c6bcd9; }
.gr-tbl tfoot td {
  border-top: 3px solid var(--line); border-bottom: none; padding-top: 12px;
  font-size: 13px; font-weight: 800; color: var(--text);
}
.gr-tbl tfoot .num { font-family: var(--disp); font-size: 18px; color: var(--gold); }
.gr-tbl th, .gr-tbl .num { white-space: nowrap; }
.gr-tbl td:first-child { word-break: break-all; }
.gr-tbl td.upd {
  font-family: var(--num); font-size: 12px; font-weight: 600; color: var(--muted);
  text-align: right; white-space: nowrap; line-height: 1.25;
}
.gr-tbl td.upd .zero { color: #c6bcd9; }
.gr-tbl th.updh { text-align: right; }
@media (max-width: 520px) { .gr-tbl th.updh { white-space: normal; line-height: 1.2; } }
@media (max-width: 520px) {
  .gr-tbl { font-size: 13px; }
  .gr-tbl th, .gr-tbl td { padding-left: 4px; padding-right: 4px; }
  .gr-tbl tfoot .num { font-size: 15px; }
  .gr-panel { padding: 15px 13px; border-radius: 18px; box-shadow: 4px 4px 0 var(--line); }
}

/* --- 共通 --- */
.gr-btn {
  border-radius: 999px; padding: 9px 16px; font-size: 14px; font-weight: 800; min-height: 40px;
  border: 2.5px solid var(--line); background: #fff; color: var(--text); box-shadow: 2px 2px 0 var(--line);
  transition: transform .08s, box-shadow .08s, background .15s;
}
.gr-btn:hover:not(:disabled) { background: var(--surface-2); }
.gr-btn:active:not(:disabled) { transform: translate(2px,2px); box-shadow: none; }
.gr .gr-btn:disabled {
  cursor: not-allowed; box-shadow: none; transform: none;
  background: #f4e9f1; color: #b8a9c9; border-color: #cdbfdc; /* 半透明にせず、背景の絵が透けないように */
}
.gr-btn.gold { background: var(--gold); color: #fff; }
.gr-btn.gold:hover:not(:disabled) { background: #ff3b8c; }
.gr-btn.sm { padding: 6px 13px; font-size: 13px; min-height: 36px; }
.gr-btn.danger { color: var(--rose); background: #fff; border-color: var(--rose); box-shadow: 2px 2px 0 var(--rose); }
.gr-btnrow { display: flex; flex-wrap: wrap; gap: 8px; }

.gr-hint { font-size: 12.5px; color: var(--muted); line-height: 1.8; margin-top: 14px; }
.gr-hint b { color: var(--gold); font-weight: 800; }
.gr-empty {
  text-align: center; color: var(--muted); font-size: 13.5px; line-height: 1.9;
  padding: 28px 14px; border: 3px dashed #d9c9ee; border-radius: 18px; background: #fffafd;
}
.gr-empty .pix { font-family: var(--disp); color: var(--violet); font-size: 16px; margin-bottom: 5px; }
.gr-err {
  color: #fff; background: var(--rose); border: 2.5px solid var(--line); border-radius: 12px;
  font-size: 13px; font-weight: 800; padding: 8px 12px; margin-bottom: 12px;
}
.gr-foot { text-align: center; font-size: 12px; color: var(--muted); margin-top: 28px; line-height: 1.9; }

.gr-gate { max-width: 400px; margin: 10vh auto 0; padding: 0 16px; text-align: center; }
.gr-gate h2 {
  font-family: var(--disp); font-size: 30px; color: var(--gold); margin-bottom: 10px;
  text-shadow: 3px 3px 0 var(--line); -webkit-text-stroke: 1px var(--line);
}
.gr-gate p { font-size: 13.5px; color: var(--muted); line-height: 1.8; margin-bottom: 18px; }
.gr-gate input {
  width: 100%; background: #fff; border: 3px solid var(--line); border-radius: 16px; box-shadow: var(--pop);
  padding: 12px 14px; color: var(--text); font-size: 17px; font-weight: 800; font-family: var(--body);
  text-align: center; margin-bottom: 12px;
}
.gr-gate input:focus { outline: 3px solid var(--sky); outline-offset: 2px; }
.gr-gate p.gr-firstpin { color: var(--text); font-weight: 700; text-align: left; margin: 4px 0 10px; }
.gr-gate .gr-btn { width: 100%; padding: 13px; font-size: 16px; }

.gr-namelist { display: flex; flex-wrap: wrap; gap: 7px; justify-content: center; margin-bottom: 12px; }
.gr-nametag {
  background: #fff; border: 2.5px solid var(--line); color: var(--text); font-weight: 800;
  border-radius: 999px; padding: 6px 14px; font-size: 13.5px; min-height: 40px;
}
.gr-nametag.on { background: var(--sun); box-shadow: 2px 2px 0 var(--line); }

.gr-account {
  position: absolute; left: 0; right: 0; top: 100%;
  background: #fff; border-bottom: 3px solid var(--line); padding: 16px;
}
.gr-acc-in { max-width: 1040px; margin: 0 auto; }
.gr-acc-name { font-family: var(--disp); font-size: 18px; margin-bottom: 6px; }
.gr-acc-lead { font-size: 12.5px; color: var(--muted); line-height: 1.8; margin-bottom: 10px; }
.gr-acc-lead b { color: var(--rose); }
.gr-acc-del { margin-top: 14px; padding-top: 12px; border-top: 2px dashed var(--line-soft); text-align: right; }
.gr-acc-del .gr-acc-lead, .gr-acc-del .gr-err { text-align: left; }
.gr-reset {
  margin-top: 12px; padding: 12px 14px; border: 2.5px solid var(--line); border-radius: 14px;
  background: #fff4f4; box-shadow: 3px 3px 0 var(--line);
}
.gr-reset .t { font-weight: 900; color: var(--rose); font-size: 14px; margin-bottom: 6px; }
.gr-reset ul { margin: 0 0 6px; padding-left: 1.2em; }
.gr-reset li { list-style: disc; font-size: 13px; line-height: 1.8; }
.gr-reset p { font-size: 12.5px; color: var(--muted); margin: 0 0 4px; }
.gr-acc-csv { margin-top: 14px; padding-top: 12px; border-top: 2px dashed var(--line-soft); }
.gr-acc-csv .gr-btnrow { flex-wrap: wrap; gap: 8px; margin: 8px 0; }
.gr-acc-csv .gr-acc-lead { margin: 0; }
.gr-acc-sub { font-size: 13px; font-weight: 800; color: var(--text); }
.gr-acc-pin { margin-top: 14px; padding-top: 12px; border-top: 2px dashed var(--line-soft); }
.gr-acc-pin .gr-field { margin-bottom: 8px; }
.gr-field-col { max-width: 360px; margin-left: auto; }
.gr-ok {
  color: var(--line); background: var(--mint); border: 2.5px solid var(--line); border-radius: 12px;
  font-size: 13px; font-weight: 800; padding: 8px 12px; margin-bottom: 12px;
}
.gr-linkbtn {
  background: none; border: 0; padding: 8px 2px; min-height: 36px;
  color: var(--rose); font-size: 13px; font-weight: 800; text-decoration: underline;
}
.gr-gm {
  display: inline-block; margin-left: 7px; font-family: var(--body); font-weight: 800; font-size: 11px;
  padding: 2px 9px; border-radius: 999px; vertical-align: middle;
  background: var(--sun); color: var(--line); border: 2px solid var(--line);
}
.gr-gm.sm { font-size: 10px; padding: 1px 7px; margin-left: 5px; }

.gr-check {
  display: flex; align-items: flex-start; gap: 8px; text-align: left;
  font-size: 13px; font-weight: 700; color: var(--muted); margin-bottom: 12px; cursor: pointer;
}
.gr-check input { width: 18px; height: 18px; margin: 1px 0 0; accent-color: var(--gold); flex-shrink: 0; }

.gr-xbtn {
  width: 28px; height: 28px; border-radius: 50%; line-height: 1; font-weight: 800;
  background: #fff; border: 2px solid var(--line-soft); color: var(--muted); font-size: 13px;
}
.gr-xbtn:hover { color: #fff; background: var(--rose); border-color: var(--line); }
.gr-confirm { display: inline-flex; gap: 5px; }

.gr-narrow { max-width: 500px; margin: 0 auto; }

/* --- 数字（長体） --- */
.gr-cal-month, .gr-day .n, .gr-day .cnt, .gr-slot-time, .gr-slot-num,
.gr-best-tm, .gr-best-n b, .gr-numin, .gr-tbl .num, .gr-tbl tfoot .num {
  font-family: var(--num); font-weight: 700; letter-spacing: .01em;
}
.gr-slot-num { font-size: 16px; }
.gr-slot-num small { font-family: var(--body); font-weight: 800; font-size: 11px; margin-left: 1px; }
.gr-cal-month { font-size: 24px; }
.gr-day .n { font-size: 17px; }
.gr-best-tm { font-size: 34px; }
.gr-best-n b { font-size: 30px; }
.gr-numin { font-size: 34px; }
.gr-tbl .num { font-size: 15px; font-weight: 600; }
.gr-tbl tfoot .num { font-size: 21px; font-weight: 700; }
@media (max-width: 520px) { .gr-tbl tfoot .num { font-size: 18px; } }

/* --- 在庫の更新・ダイアログ --- */
.gr-numin.dirty { background: #fff; border-color: var(--gold); box-shadow: 2px 2px 0 var(--gold); }
.gr-unsaved { font-size: 12px; font-weight: 800; color: var(--gold); margin-right: auto; }
.gr-modal {
  position: fixed; inset: 0; z-index: 100; display: grid; place-items: center; padding: 20px;
  background: rgba(43,29,78,.45);
}
.gr-dialog {
  width: 100%; max-width: 320px; text-align: center;
  background: #fff; border: 3px solid var(--line); border-radius: 22px; box-shadow: 5px 5px 0 var(--line);
  padding: 22px 18px 18px;
}
.gr-dialog .mk {
  width: 52px; height: 52px; margin: 0 auto 10px; border-radius: 50%; display: grid; place-items: center;
  background: var(--mint); border: 3px solid var(--line); font-size: 26px; font-weight: 800; color: var(--line);
}
.gr-dialog .t { font-family: var(--disp); font-size: 20px; margin-bottom: 6px; }
.gr-dialog .s { font-size: 13px; font-weight: 700; color: var(--muted); line-height: 1.7; margin-bottom: 16px; word-break: break-all; white-space: pre-line; }
.gr-dialog .gr-btn { width: 100%; }

/* --- 進捗度 --- */
.gr-seg { display: flex; gap: 8px; margin-bottom: 16px; }
.gr-seg button {
  flex: 1; min-height: 48px; border-radius: 14px; border: 2.5px solid var(--line);
  background: #fff; color: var(--muted); font-family: var(--num); font-weight: 700; font-size: 22px;
}
/* レベルごとの色（Lv4 は青、Lv5 はピンク）。印・ボタン・バーで同じ色を使う */
.gr .lv4 { --lvc: #1677b5; --lvb1: #5cc0f2; --lvb2: #2a9be0; }
.gr .lv5 { --lvc: #d6246f; --lvb1: #ff6aab; --lvb2: #ff4f9a; }
.gr-seg button[aria-pressed="true"] { background: var(--lvc, var(--violet)); color: #fff; box-shadow: 2px 2px 0 var(--line); }
.gr-pnow {
  display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap;
  background: var(--surface-2); border: 2.5px solid var(--line); border-radius: 16px;
  padding: 10px 14px; margin-bottom: 14px;
}
.gr-pnow .lv { font-family: var(--num); font-weight: 700; font-size: 22px; color: var(--lvc, var(--violet)); }
.gr-pnow .pc { font-family: var(--num); font-weight: 700; font-size: 34px; color: var(--lvc, var(--gold)); line-height: 1.1; }
.gr-pnow .pc small { font-size: 18px; margin-left: 2px; }
.gr-pnow .st { margin-left: auto; font-size: 12px; font-weight: 800; color: var(--muted); }
.gr-prow { display: flex; align-items: center; gap: 10px; margin-bottom: 12px; }
.gr-prow > span { width: 34px; flex-shrink: 0; font-size: 12.5px; font-weight: 800; }
.gr-prow input[type=range] { flex: 1; min-width: 0; height: 32px; accent-color: var(--lvc, var(--gold)); }
.gr-prow input[type=number] {
  width: 62px; flex-shrink: 0; border: 2.5px solid var(--line); border-radius: 10px; background: #fff;
  padding: 6px 4px; text-align: right; color: var(--text);
  font-family: var(--num); font-weight: 700; font-size: 18px;
}
.gr-prow em { font-style: normal; font-size: 12px; font-weight: 800; color: var(--muted); margin-left: -6px; }
.gr-pbar {
  position: relative; height: 16px; border-radius: 999px; overflow: hidden;
  background: #f6f0fc; border: 2px solid var(--line-soft);
}
.gr-pband {
  position: absolute; top: 0; bottom: 0; min-width: 4px; border-radius: 999px;
  background: repeating-linear-gradient(-45deg, var(--lvb1, #ff6aab) 0 8px, var(--lvb2, #ff4f9a) 8px 16px);
}
.gr-ptick { display: flex; justify-content: space-between; font-family: var(--num); font-size: 11px; color: var(--muted); margin: 3px 2px 0; }
.gr-plist li { padding: 11px 2px; border-bottom: 2px dashed var(--line-soft); }
.gr-plist li.me { background: #ffe3f0; border-radius: 10px; padding-left: 8px; padding-right: 8px; }
.gr-plist .hd { display: flex; align-items: baseline; gap: 8px; margin-bottom: 6px; }
.gr-plist .nm { font-weight: 800; font-size: 14px; word-break: break-all; }
.gr-plist .lv {
  font-family: var(--num); font-weight: 700; font-size: 13px; color: #fff; background: var(--lvc, var(--violet));
  border-radius: 999px; padding: 1px 9px; flex-shrink: 0;
}
.gr-plist .pc { margin-left: auto; font-family: var(--num); font-weight: 700; font-size: 18px; color: var(--text); white-space: nowrap; }
.gr-plist .dt { font-size: 11px; font-weight: 700; color: var(--muted); white-space: nowrap; }
.gr-plist .none { margin-left: auto; font-size: 12.5px; font-weight: 800; color: #c6bcd9; }
.gr-plist .grp { font-size: 12px; font-weight: 800; color: var(--muted); margin: 14px 0 2px; }

@media (prefers-reduced-motion: reduce) { .gr * { transition: none !important; } }
`;

/* ===================== サーバーとのやりとり ===================== */

const token = {
  get: () => localStorage.getItem(TOKEN_KEY),
  set: (v) => localStorage.setItem(TOKEN_KEY, v),
  clear: () => localStorage.removeItem(TOKEN_KEY),
};

const CSV_FILES = [
  { name: "members", label: "メンバー" },
  { name: "raids", label: "開催" },
  { name: "stock", label: "在庫と日程" },
  { name: "parties", label: "攻略パーティー" },
];

// データを CSV でダウンロード（ギルドマスター・許可されたメンバーだけ）
function CsvDownloads() {
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const download = async (f) => {
    setBusy(f.name); setErr("");
    try {
      const res = await fetch(`/api/export/${f.name}`, { headers: { Authorization: `Bearer ${token.get()}` } });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || (res.status === 404
          ? "この機能はサーバーの更新待ちです。サーバーの再起動が終わると使えます" : "ダウンロードに失敗しました"));
      }
      const blob = await res.blob();
      const name = (res.headers.get("Content-Disposition") || "").match(/filename="([^"]+)"/)?.[1] || `raid-sync-${f.name}.csv`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (e) {
      setErr(e.message || "ダウンロードに失敗しました");
    } finally {
      setBusy("");
    }
  };
  return (
    <div className="gr-acc-csv">
      <div className="gr-acc-sub">データを CSV でダウンロード</div>
      {err && <div className="gr-err">⚠ {err}</div>}
      <div className="gr-btnrow">
        {CSV_FILES.map((f) => (
          <button key={f.name} className="gr-btn sm" disabled={!!busy} onClick={() => download(f)}>
            {busy === f.name ? "準備中…" : `⬇ ${f.label}`}
          </button>
        ))}
      </div>
      <p className="gr-acc-lead">ギルドマスターだけが使えます。合言葉などのログイン情報は入りません。</p>
    </div>
  );
}

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token.get() ? { Authorization: `Bearer ${token.get()}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // 受け口がない（サーバーが古いまま）ときは、そう伝える
    throw new Error(data.error || (res.status === 404
      ? "この機能はサーバーの更新待ちです。サーバーの再起動が終わると使えます"
      : "通信に失敗しました"));
  }
  return data;
}

const fetchState = () => api("/state");
const putRaid = (r) => api(`/raids/${r.id}`, { method: "PUT", body: r });
const deleteRaid = (id) => api(`/raids/${id}`, { method: "DELETE" });
const putMyRaid = (raidId, patch) => api(`/me/raids/${raidId}`, { method: "PUT", body: patch });
const deleteMember = (id) => api(`/members/${id}`, { method: "DELETE" });

/* ===================== 合言葉の設定（削除の権限があるマスター以外のメンバー） ===================== */

function PinSetter({ me, onDone }) {
  const [open, setOpen] = useState(false);
  const [cur, setCur] = useState("");
  const [pin, setPin] = useState("");
  const [pin2, setPin2] = useState("");
  const [msg, setMsg] = useState(null); // { ok, text }

  const save = async () => {
    if (pin.length < 4) return setMsg({ text: "合言葉は4文字以上にしてください" });
    if (pin !== pin2) return setMsg({ text: "合言葉が一致しません" });
    try {
      await api("/me/pin", { method: "PUT", body: { pin, currentPin: cur } });
      setMsg({ ok: true, text: "合言葉を保存しました。次からはこの名前で入るときに必要です" });
      setOpen(false); setCur(""); setPin(""); setPin2("");
      onDone();
    } catch (e) { setMsg({ text: e.message }); }
  };

  return (
    <div className="gr-acc-pin">
      <p className="gr-acc-lead">
        {me.hasPin
          ? "合言葉：設定済み。この名前で入るには合言葉が必要です。"
          : <><b>合言葉：未設定。</b>このアカウントは削除の権限があるので、合言葉の設定をおすすめします。今はだれでもこの名前で入れます。</>}
      </p>
      {msg && <div className={msg.ok ? "gr-ok" : "gr-err"}>{msg.ok ? "✓" : "⚠"} {msg.text}</div>}
      {open ? (
        <div className="gr-field-col">
          {me.hasPin && (
            <label className="gr-field"><span>今の合言葉</span>
              <input type="password" value={cur} onChange={(e) => setCur(e.target.value)} autoComplete="current-password" /></label>
          )}
          <label className="gr-field"><span>新しい合言葉（4文字以上）</span>
            <input type="password" value={pin} onChange={(e) => setPin(e.target.value)} autoComplete="new-password" /></label>
          <label className="gr-field"><span>もう一度</span>
            <input type="password" value={pin2} onChange={(e) => setPin2(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && save()} autoComplete="new-password" /></label>
          <div className="gr-btnrow" style={{ justifyContent: "flex-end" }}>
            <button className="gr-btn sm" onClick={() => { setOpen(false); setMsg(null); }}>やめる</button>
            <button className="gr-btn sm gold" onClick={save}>保存</button>
          </div>
        </div>
      ) : (
        <div className="gr-btnrow" style={{ justifyContent: "flex-end" }}>
          <button className="gr-btn sm" onClick={() => { setOpen(true); setMsg(null); }}>
            {me.hasPin ? "合言葉を変更" : "合言葉を設定"}
          </button>
        </div>
      )}
    </div>
  );
}

/* ===================== 入口 ===================== */

function Gate({ members, onEnter, onCreate }) {
  const [name, setName] = useState("");
  const [pin, setPin] = useState("");
  const [pin2, setPin2] = useState("");
  const [approverPin, setApproverPin] = useState(""); // 2人目以降のマスター登録に必要な、今のマスターの合言葉
  const [asGM, setAsGM] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const trimmed = name.trim();
  const found = members.find((m) => m.name === trimmed);
  const isNew = !!trimmed && !found;
  const needPin = !!(found?.isGM || found?.hasPin);
  const firstPin = !!(found?.isGM && !found?.hasPin); // 合言葉のないマスター：最初のログインで決める

  const submit = async () => {
    setErr("");
    if (!trimmed) return setErr("名前を入力してください");
    if (firstPin) {
      if (pin.length < 4) return setErr("合言葉は4文字以上にしてください");
      if (pin !== pin2) return setErr("合言葉が一致しません");
    }
    setBusy(true);
    let msg = null;
    if (found) {
      msg = await onEnter(found, needPin ? pin : null);
    } else {
      if (asGM) {
        if (pin.length < 4) { setBusy(false); return setErr("合言葉は4文字以上にしてください"); }
        if (pin !== pin2) { setBusy(false); return setErr("合言葉が一致しません"); }
        if (gmExists && !approverPin) { setBusy(false); return setErr("今のギルドマスターの合言葉を入力してください"); }
      }
      msg = await onCreate(trimmed, asGM ? pin : null, asGM && gmExists ? approverPin : null);
    }
    if (msg) setErr(msg);
    setBusy(false);
  };

  const gmExists = members.some((m) => m.isGM);

  return (
    <div className="gr">
      <style>{CSS}</style>
      <div className="gr-gate">
        <h2><span className="nw">はいたっち</span> <span className="nw">RAID SYNC</span></h2>
        <p>
          ギルドで共鳴の時間を合わせるためのアプリです。<br />
          名前を入れるだけで、どの端末からでも同じアカウントに入れます。
        </p>

        {err && <div className="gr-err" style={{ textAlign: "left" }}>⚠ {err}</div>}

        {members.length > 0 && (
          <div className="gr-namelist">
            {members.map((m) => (
              <button
                key={m.id}
                className={`gr-nametag ${trimmed === m.name ? "on" : ""}`}
                onClick={() => { setName(m.name); setErr(""); }}
              >{m.name}{m.isGM && " ★"}</button>
            ))}
          </div>
        )}

        <input
          value={name}
          onChange={(e) => { setName(e.target.value); setErr(""); }}
          onKeyDown={(e) => e.key === "Enter" && !needPin && !asGM && submit()}
          placeholder="ゲーム内の名前" maxLength={16} aria-label="名前" autoComplete="off"
        />

        {firstPin ? (
          <>
            <p className="gr-firstpin">ギルドマスターになりました。初めてのログインなので、合言葉を決めてください。次からはこの合言葉で入ります。</p>
            <input
              type="password" value={pin} onChange={(e) => setPin(e.target.value)}
              placeholder="新しい合言葉（4文字以上）" aria-label="新しい合言葉" autoComplete="new-password"
            />
            <input
              type="password" value={pin2} onChange={(e) => setPin2(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && submit()}
              placeholder="合言葉をもう一度" aria-label="合言葉の確認" autoComplete="new-password"
            />
          </>
        ) : needPin && (
          <input
            type="password" value={pin} onChange={(e) => setPin(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && submit()}
            placeholder={found?.isGM ? "ギルドマスターの合言葉" : "合言葉"} aria-label="合言葉" autoComplete="off"
          />
        )}

        {isNew && (
          <>
            <label className="gr-check">
              <input type="checkbox" checked={asGM} onChange={(e) => setAsGM(e.target.checked)} />
              <span>ギルドマスターとして登録する{gmExists && "（今のマスターの許可が必要です）"}</span>
            </label>
            {asGM && (
              <>
                {gmExists && (
                  <input
                    type="password" value={approverPin} onChange={(e) => setApproverPin(e.target.value)}
                    placeholder="今のギルドマスターの合言葉（許可）" aria-label="今のギルドマスターの合言葉" autoComplete="off"
                  />
                )}
                <input
                  type="password" value={pin} onChange={(e) => setPin(e.target.value)}
                  placeholder="あなたの合言葉（4文字以上）" aria-label="合言葉" autoComplete="off"
                />
                <input
                  type="password" value={pin2} onChange={(e) => setPin2(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && submit()}
                  placeholder="合言葉をもう一度" aria-label="合言葉の確認" autoComplete="off"
                />
              </>
            )}
          </>
        )}

        <button className="gr-btn gold" disabled={busy || !trimmed} onClick={submit}>
          {busy ? "処理中…" : isNew ? "この名前で始める" : "入る"}
        </button>

        <p style={{ marginTop: 16, fontSize: 11 }}>
          名前と入力内容は、同じリンクを開いたギルドメンバー全員に見えます。<br />
          アカウントの削除ができるのは、ギルドマスターと許可されたメンバーだけです。
        </p>
      </div>
    </div>
  );
}


function RaidForm({ initial, onSave, onCancel, canChangePeriod = true, saving = false }) {
  const [name, setName] = useState(initial?.name || "");
  const [start, setStart] = useState(initial?.start || dateKey(new Date()));
  const [end, setEnd] = useState(initial?.end || dateKey(new Date(Date.now() + 6 * 86400000)));
  const [startTime, setStartTime] = useState(initial ? startTimeOf(initial) : DEFAULT_START_TIME);
  const [endTime, setEndTime] = useState(initial ? endTimeOf(initial) : DEFAULT_END_TIME);
  const [err, setErr] = useState("");
  const [confirm, setConfirm] = useState(false); // 期間を変えるときのリセット確認
  const lockPeriod = !!initial && !canChangePeriod;
  const periodChanged = !!initial && (start !== initial.start || end !== initial.end
    || startTime !== startTimeOf(initial) || endTime !== endTimeOf(initial));

  const submit = () => {
    if (!start || !end || !startTime || !endTime) return setErr("開催期間を日付と時刻で入力してください");
    if (`${end} ${endTime}` <= `${start} ${startTime}`) return setErr("終了日時は開始日時より後にしてください");
    if (daysBetween(start, end) > 30) return setErr("期間が長すぎます。31日以内で設定してください");
    setErr("");
    if (periodChanged) return setConfirm(true);
    onSave({ name: name.trim() || "レイドバトル", start, end, startTime, endTime });
  };
  const saveWithReset = () =>
    onSave({ name: name.trim() || "レイドバトル", start, end, startTime, endTime, confirmReset: true });

  return (
    <section className="gr-panel gr-narrow">
      <div className="gr-ttl">▸ {initial ? "開催内容を編集" : "新しいレイドを登録"}</div>
      <p className="gr-lead">
        開催期間を決めると、その範囲のなかだけで共鳴の日程を調整できます。<br />
        予定と在庫はこの開催だけのものとして記録され、次の開催には持ち越されません。
      </p>
      {err && <div className="gr-err">⚠ {err}</div>}

      <label className="gr-field">
        <span>レイド名</span>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="例：オロチ討伐" maxLength={24} />
      </label>
      <div className="gr-field-row">
        <label className="gr-field wide"><span>開始日</span>
          <input type="date" value={start} disabled={lockPeriod || confirm} onChange={(e) => setStart(e.target.value)} /></label>
        <label className="gr-field"><span>開始時刻</span>
          <input type="time" value={startTime} disabled={lockPeriod || confirm} onChange={(e) => setStartTime(e.target.value)} /></label>
      </div>
      <div className="gr-field-row">
        <label className="gr-field wide"><span>終了日</span>
          <input type="date" value={end} disabled={lockPeriod || confirm} onChange={(e) => setEnd(e.target.value)} /></label>
        <label className="gr-field"><span>終了時刻</span>
          <input type="time" value={endTime} disabled={lockPeriod || confirm} onChange={(e) => setEndTime(e.target.value)} /></label>
      </div>
      {lockPeriod && <div className="gr-hint" style={{ marginTop: 0 }}>開催期間を変えられるのはギルドマスターだけです。レイド名は変えられます。</div>}
      {initial && !lockPeriod && !confirm && (
        <div className="gr-hint" style={{ marginTop: 0 }}>開催期間を変えると、日程・在庫・進捗度・攻略パーティーがすべてリセットされます。</div>
      )}

      {confirm ? (
        <div className="gr-reset" role="alert">
          <div className="t">⚠ 開催期間を変えると、次のものがすべて消えます</div>
          <ul>
            <li>この開催の共鳴の日程（全員分）</li>
            <li>この開催の在庫（全員分）</li>
            <li>全員の進捗度</li>
            <li>攻略パーティーの画像（全部）</li>
          </ul>
          <p>新しい期間：{start} {startTime} 〜 {end} {endTime}</p>
          <div className="gr-btnrow" style={{ justifyContent: "flex-end" }}>
            <button className="gr-btn" disabled={saving} onClick={() => setConfirm(false)}>やめる</button>
            <button className="gr-btn danger" disabled={saving} onClick={saveWithReset}>{saving ? "リセット中…" : "リセットして保存"}</button>
          </div>
        </div>
      ) : (
        <div className="gr-btnrow" style={{ justifyContent: "flex-end" }}>
          {onCancel && <button className="gr-btn" onClick={onCancel}>キャンセル</button>}
          <button className="gr-btn gold" onClick={submit}>{initial ? "変更を保存" : "この期間で始める"}</button>
        </div>
      )}
      <div className="gr-hint">登録した開催はギルド全員に共有されます。<b>1週間ほど</b>が目安です。</div>
    </section>
  );
}

function RaidList({ raids, currentId, members, onPick, onNew, onEdit, onDelete, canManage = false }) {
  const [askDelete, setAskDelete] = useState(null); // 削除を確かめている開催の id
  return (
    <section className="gr-panel gr-narrow">
      <div className="gr-ttl">
        ▸ レイド開催
        <button className="gr-btn sm gold sp" onClick={onNew}>＋ 新しい開催</button>
      </div>

      {raids.length === 0 ? (
        <div className="gr-empty">
          <div className="pix">まだ開催がありません</div>
          「＋ 新しい開催」からレイドの期間を登録してください
        </div>
      ) : (
        <ul className="gr-evlist">
          {raids.map((r) => {
            const s = raidState(r);
            const joined = members.filter((m) => Object.keys(raidOf(m, r.id).avail).length).length;
            return (
              <li key={r.id}>
                <button className="gr-evcard" aria-current={r.id === currentId} onClick={() => onPick(r.id)}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="nm">{r.name}</div>
                    <div className="dt">
                      {periodLabel(r)}
                      {joined > 0 && `・${joined}人が入力済み`}
                    </div>
                  </div>
                  <span className={`gr-state ${s.cls}`}>{s.txt}</span>
                </button>
                {r.id === currentId && askDelete !== r.id && (
                  <div className="gr-btnrow" style={{ marginTop: 7, justifyContent: "flex-end" }}>
                    <button className="gr-btn sm" onClick={() => onEdit(r)}>{canManage ? "期間を編集" : "名前を編集"}</button>
                    {canManage && <button className="gr-btn sm danger" onClick={() => setAskDelete(r.id)}>この開催を削除</button>}
                  </div>
                )}
                {r.id === currentId && askDelete === r.id && (
                  <div className="gr-reset" role="alert">
                    <div className="t">⚠「{r.name}」を削除しますか？</div>
                    <p>この開催の共鳴の日程と在庫（全員分）も一緒に消えます。</p>
                    <div className="gr-btnrow" style={{ justifyContent: "flex-end" }}>
                      <button className="gr-btn sm" onClick={() => setAskDelete(null)}>やめる</button>
                      <button className="gr-btn sm danger" onClick={() => { setAskDelete(null); onDelete(r); }}>削除する</button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <div className="gr-hint">
        開催を選ぶと、その回の日程と在庫に切り替わります。<b>前回の入力は混ざりません</b>。
      </div>
    </section>
  );
}

/* ===================== カレンダー ===================== */

function Calendar({ raid, cursor, setCursor, selected, onSelect, countsByDate, memberTotal }) {
  const y = cursor.getFullYear(), m = cursor.getMonth();
  const days = new Date(y, m + 1, 0).getDate();
  const lead = new Date(y, m, 1).getDay();
  const todayK = dateKey(new Date());

  const cells = [];
  for (let i = 0; i < lead; i++) cells.push(null);
  for (let d = 1; d <= days; d++) cells.push(new Date(y, m, d));

  const jump = () => {
    const s = parseKey(raid.start);
    setCursor(new Date(s.getFullYear(), s.getMonth(), 1));
    onSelect(todayK >= raid.start && todayK <= raid.end ? todayK : raid.start);
  };

  return (
    <section className="gr-panel">
      <div className="gr-cal-head">
        <button className="gr-nav" onClick={() => setCursor(new Date(y, m - 1, 1))} aria-label="前の月">‹</button>
        <div className="gr-cal-month">{y}.{String(m + 1).padStart(2, "0")}</div>
        <button className="gr-nav" onClick={() => setCursor(new Date(y, m + 1, 1))} aria-label="次の月">›</button>
        <button className="gr-btn sm" style={{ marginLeft: "auto" }} onClick={jump}>開催期間へ</button>
      </div>

      <div className="gr-grid" style={{ marginBottom: 4 }}>
        {WD.map((w, i) => <div key={w} className={`gr-wd ${i === 0 ? "sun" : i === 6 ? "sat" : ""}`}>{w}</div>)}
      </div>

      <div className="gr-grid">
        {cells.map((d, i) => {
          if (!d) return <div key={`b${i}`} className="gr-day blank" />;
          const k = dateKey(d);
          const inRange = k >= raid.start && k <= raid.end;
          const count = countsByDate[k] || 0;
          return (
            <button
              key={k} disabled={!inRange}
              className={`gr-day ${inRange ? "" : "out"} ${k === todayK ? "today" : ""}`}
              aria-pressed={k === selected} onClick={() => onSelect(k)}
            >
              <span className="n">{d.getDate()}</span>
              {inRange && count > 0 && (
                <span className={`cnt ${memberTotal > 0 && count >= memberTotal * 0.6 ? "hot" : ""}`}>{count}</span>
              )}
            </button>
          );
        })}
      </div>

      <div className="gr-hint">選べるのは<b>開催期間中の日</b>だけです。数字はその日に1枠でも参加できる人数です。</div>
    </section>
  );
}

/* ===================== 時間帯調整 ===================== */

function DayPlanner({ raid, dateK, members, me, onToggleSlots }) {
  const raidId = raid.id;
  const [from, to] = slotRange(raid, dateK);
  const [showAll, setShowAll] = useState(false);
  const [openSlot, setOpenSlot] = useState(null); // 名前を広げて見ている時間帯
  const drag = useRef(null);

  useEffect(() => { setOpenSlot(null); }, [dateK]);

  const mySlots = useMemo(
    () => new Set(raidOf(me, raidId).avail[dateK] || []),
    [me, raidId, dateK]
  );

  const perSlot = useMemo(() => {
    const arr = Array.from({ length: SLOTS_PER_DAY }, () => []);
    for (const m of members) {
      for (const s of raidOf(m, raidId).avail[dateK] || []) {
        if (arr[s] && s >= from && s < to) arr[s].push(m.name);
      }
    }
    return arr;
  }, [members, raidId, dateK, from, to]);

  const max = Math.max(0, ...perSlot.map((a) => a.length));
  const idx = [];
  for (let i = Math.max(from, showAll ? 0 : NIGHT_FROM); i < to; i++) idx.push(i);
  const limited = from > 0 || to < SLOTS_PER_DAY;

  const apply = (i) => {
    const d = drag.current;
    if (!d || d.touched.has(i)) return;
    d.touched.add(i);
    onToggleSlots(dateK, [i], d.mode === "add");
  };
  const start = (i) => {
    drag.current = { mode: mySlots.has(i) ? "remove" : "add", touched: new Set() };
    apply(i);
  };

  useEffect(() => {
    const up = () => { drag.current = null; };
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => { window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up); };
  }, []);

  // 最多人数が続く区間のうち、いちばん長いものを表示
  let bestLabel = null;
  if (max > 0) {
    let bs = -1, bl = 0, cs = -1;
    for (let i = 0; i <= SLOTS_PER_DAY; i++) {
      if (i < SLOTS_PER_DAY && perSlot[i].length === max) { if (cs < 0) cs = i; }
      else if (cs >= 0) { if (i - cs > bl) { bl = i - cs; bs = cs; } cs = -1; }
    }
    bestLabel = `${slotLabel(bs)} 〜 ${slotEnd(bs + bl - 1)}`;
  }

  return (
    <section className="gr-panel">
      <div className="gr-ttl">
        ▸ {mdw(dateK)} の調整
        <button className="gr-btn sm sp" onClick={() => setShowAll((v) => !v)}>{showAll ? "夜だけ表示" : "全時間帯"}</button>
      </div>

      {max > 0 ? (
        <div className="gr-best">
          <div>
            <div className="gr-best-lb">一番集まる時間</div>
            <div className="gr-best-tm">{bestLabel}</div>
          </div>
          <div className="gr-best-n"><b>{max}</b> / {members.length}人<br />参加可能</div>
        </div>
      ) : (
        <div className="gr-empty" style={{ marginBottom: 14 }}>
          <div className="pix">この日はまだ誰も未入力</div>
          左のボタンをなぞって、参加できる時間を選んでください
        </div>
      )}

      {limited && (
        <div className="gr-hint" style={{ marginTop: 0, marginBottom: 10 }}>
          この日に選べるのは<b>{slotLabel(from)} 〜 {slotEnd(to - 1)}</b>（開催期間内）です。
        </div>
      )}
      {idx.length === 0 && (
        <div className="gr-empty" style={{ marginBottom: 14 }}>
          この日の開催時間は夜の表示範囲に入っていません。「全時間帯」を押してください
        </div>
      )}

      <div className="gr-slotwrap">
        {idx.map((i) => {
          const names = perSlot[i];
          const on = mySlots.has(i);
          const best = max > 0 && names.length === max;
          const pct = members.length ? (names.length / members.length) * 100 : 0;
          const open = openSlot === i;
          const absent = members.filter((m) => !names.includes(m.name));
          return (
            <div key={i}>
              <div className="gr-slot">
                <span className={`gr-slot-time ${i % 2 === 0 ? "hour" : ""}`}>{i % 2 === 0 ? slotLabel(i) : ""}</span>
                <button
                  className={`gr-slot-me ${on ? "on" : ""}`} aria-pressed={on}
                  aria-label={`${slotLabel(i)} 自分の参加可否`}
                  onPointerDown={(e) => { e.preventDefault(); start(i); }}
                  onPointerEnter={() => drag.current && apply(i)}
                >{on ? "✓" : "＋"}</button>
                <button
                  className={`gr-slot-bar ${best ? "best" : ""}`} aria-expanded={open}
                  aria-label={`${slotLabel(i)}〜${slotEnd(i)} の参加者を表示`}
                  onClick={() => setOpenSlot(open ? null : i)}
                >
                  <span className="gr-slot-fill" style={{ width: `${pct}%` }} />
                  <span className="gr-slot-names">{names.join("・")}</span>
                </button>
                <span className={`gr-slot-num ${best ? "best" : ""}`}>{names.length ? <>{names.length}<small>人</small></> : ""}</span>
              </div>
              {open && (
                <div className="gr-slot-detail">
                  <div className="hd">{slotLabel(i)} 〜 {slotEnd(i)}　参加できる人 {names.length} / {members.length}人</div>
                  {names.length ? (
                    <div className="gr-chips">
                      {names.map((n) => <span key={n} className={`gr-chip ${n === me.name ? "self" : ""}`}>{n}</span>)}
                    </div>
                  ) : (
                    <div className="sub" style={{ margin: 0 }}>まだ誰もいません</div>
                  )}
                  {absent.length > 0 && (
                    <>
                      <div className="sub">この時間に入れていない人（{absent.length}人）</div>
                      <div className="gr-chips">
                        {absent.map((m) => <span key={m.id} className="gr-chip off">{m.name}</span>)}
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="gr-btnrow" style={{ marginTop: 12 }}>
        <button className="gr-btn sm" onClick={() => onToggleSlots(dateK, idx, true)}>表示中をすべて可</button>
        <button className="gr-btn sm" onClick={() => onToggleSlots(dateK, Array.from({ length: SLOTS_PER_DAY }, (_, i) => i), false)}>この日の選択を解除</button>
      </div>

      <div className="gr-hint">
        ボタンを<b>押したまま上下になぞる</b>とまとめて選べます。30分単位＝共鳴1回分です。<br />
        バーを<b>タップ</b>すると、その時間に参加できる人を全員表示します。
      </div>
    </section>
  );
}

/* ===================== 在庫 ===================== */

function NumBox({ label, value, draft, onDraft, onEnter }) {
  return (
    <label className="gr-inbox"><span>{label}</span>
      <input className={`gr-numin ${draft !== undefined ? "dirty" : ""}`} type="number" inputMode="numeric" min="0"
        value={draft ?? (value || 0)}
        onChange={(e) => onDraft(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e) => e.key === "Enter" && onEnter()} />
    </label>
  );
}

/* 完了を知らせるダイアログ（OK・Esc・外側タップで閉じる） */
function Notice({ text, sub, onClose }) {
  const ok = useRef(null);
  useEffect(() => {
    ok.current?.focus();
    const esc = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    <div className="gr-modal" onClick={onClose}>
      <div className="gr-dialog" role="alertdialog" aria-modal="true" aria-labelledby="gr-dlg-t" onClick={(e) => e.stopPropagation()}>
        <div className="mk" aria-hidden="true">✓</div>
        <div className="t" id="gr-dlg-t">{text}</div>
        {sub && <div className="s">{sub}</div>}
        <button ref={ok} className="gr-btn gold" onClick={onClose}>OK</button>
      </div>
    </div>
  );
}

/* ヘッダーの「すべて更新」に、まだ保存していない入力の保存役を登録する。
   save は保存するものがなければ null、あれば { text } か { error } を返す非同期関数を返す */
function usePendingSaver(register, name, save) {
  const ref = useRef(save);
  ref.current = save;
  useEffect(() => {
    if (!register) return undefined;
    register(name, () => ref.current);
    return () => register(name, null);
  }, [register, name]);
}

function Items({ raidId, me, members, onPatch, onRefresh, onRemoveMember, registerSaver }) {
  const [confirmId, setConfirmId] = useState(null);
  const [drafts, setDrafts] = useState({}); // 打ち替えたけれどまだ更新していない値
  const [saving, setSaving] = useState(false);
  const [saveErr, setSaveErr] = useState("");
  const [done, setDone] = useState(null); // 更新後のダイアログに出す内容
  const mine = raidOf(me, raidId);
  const canDel = canDelete(me);

  // 実際に変わった項目だけを送る
  const changes = Object.fromEntries(Object.entries(drafts)
    .filter(([, v]) => v !== "")
    .map(([k, v]) => [k, Math.max(0, Math.floor(Number(v) || 0))])
    .filter(([k, v]) => v !== (Number(mine[k]) || 0)));
  const dirty = Object.keys(changes).length > 0;
  const changesLabel = ITEMS.filter(({ key }) => key in changes).map(({ key, label }) => `${label} ${fmtNum(changes[key])}`).join("・");

  usePendingSaver(registerSaver, "items", dirty ? async () => {
    const e = await onPatch(changes);
    if (e) return { error: e };
    setDrafts({}); setSaveErr("");
    return { text: `在庫：${changesLabel}` };
  } : null);

  const update = async () => {
    if (saving) return;
    if (document.activeElement?.blur) document.activeElement.blur();
    setSaving(true); setSaveErr("");
    let e = dirty ? await onPatch(changes) : null;
    if (!e) e = await onRefresh(); // 他の人の在庫も読み直して一覧に反映
    setSaving(false);
    if (e) return setSaveErr(e);
    setDrafts({});
    setDone(dirty ? changesLabel : "ギルドの一覧を最新にしました");
  };

  const totals = Object.fromEntries(ITEMS.map(({ key }) => [
    key, members.reduce((a, m) => a + (Number(raidOf(m, raidId)[key]) || 0), 0),
  ]));

  return (
    <>
      <section className="gr-panel">
        <div className="gr-ttl">▸ 自分の在庫</div>
        <div className="gr-inputs">
          {ITEMS.map(({ key, label }) => (
            <NumBox key={key} label={label} value={mine[key]} draft={drafts[key]}
              onDraft={(v) => { setDrafts((d) => ({ ...d, [key]: v })); setSaveErr(""); }}
              onEnter={update} />
          ))}
        </div>
        {saveErr && <div className="gr-err" style={{ marginTop: 12, marginBottom: 0 }}>⚠ {saveErr}</div>}
        <div className="gr-btnrow" style={{ justifyContent: "flex-end", alignItems: "center", marginTop: 14 }}>
          {dirty && <span className="gr-unsaved">未更新の入力があります</span>}
          {dirty && <button className="gr-btn sm" disabled={saving} onClick={() => setDrafts({})}>元に戻す</button>}
          <button className="gr-btn gold" disabled={saving} onClick={update}>{saving ? "更新中…" : "更新"}</button>
        </div>
        <div className="gr-hint">数字を打ち替えて<b>「更新」</b>を押すと、ギルドの一覧に反映されます。この開催だけの記録です。</div>
      </section>
      {done && <Notice text="更新しました" sub={done} onClose={() => setDone(null)} />}

      <section className="gr-panel">
        <div className="gr-ttl">▸ ギルドの在庫
          <span className="sp" style={{ fontFamily: "var(--body)", fontSize: 11 }}>{members.length}人</span>
        </div>
        <div className="gr-tblwrap">
          <table className="gr-tbl">
            <thead>
              <tr>
                <th>メンバー</th>
                {ITEMS.map(({ key, label }) => (
                  <th key={key} style={{ textAlign: "right" }}>{label}</th>
                ))}
                <th className="updh">更新<wbr />日時</th>
                {canDel && <th style={{ width: 34 }} aria-label="削除" />}
              </tr>
            </thead>
            <tbody>
              {members.map((m) => {
                const r = raidOf(m, raidId);
                const self = m.id === me.id;
                return (
                  <tr key={m.id} className={self ? "me" : ""}>
                    <td>
                      {m.name}{self && "（自分）"}
                      {m.isGM && <span className="gr-gm sm">マスター</span>}
                    </td>
                    {ITEMS.map(({ key }) => (
                      <td key={key} className={`num ${!r[key] ? "zero" : ""}`}>{fmtNum(r[key])}</td>
                    ))}
                    <td className="upd">
                      {r.itemsAt ? (() => { const [d, t] = shortDate(r.itemsAt).split(" "); return <>{d}<br />{t}</>; })()
                        : <span className="zero">—</span>}
                    </td>
                    {canDel && (
                      <td style={{ textAlign: "right" }}>
                        {canDeleteMember(me, m) && (
                          confirmId === m.id ? (
                            <span className="gr-confirm">
                              <button className="gr-btn sm danger" onClick={() => { onRemoveMember(m); setConfirmId(null); }}>削除</button>
                              <button className="gr-btn sm" onClick={() => setConfirmId(null)}>やめる</button>
                            </span>
                          ) : (
                            <button className="gr-xbtn" onClick={() => setConfirmId(m.id)} aria-label={`${m.name}を削除`}>×</button>
                          )
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <td>ギルド合計</td>
                {ITEMS.map(({ key }) => (
                  <td key={key} className="num">{fmtNum(totals[key])}</td>
                ))}
                <td />
                {canDel && <td />}
              </tr>
            </tfoot>
          </table>
        </div>
        {canDel && (
          <div className="gr-hint">
            ×を押すとメンバーを削除できます。<b>この操作は取り消せません</b>。削除するとそのメンバーの予定と在庫も消えます。
          </div>
        )}
      </section>
    </>
  );
}

/* ===================== 進捗度 ===================== */

const PROG_LEVELS = [4, 5];
const clampPct = (v) => Math.min(100, Math.max(0, Math.round(Number(v) || 0)));
const pctLabel = (p) => (p.min === p.max ? `${p.min}%` : `${p.min}〜${p.max}%`);
// 更新日時（例：12/19 14:05）
const shortDate = (t) => {
  const d = new Date(t);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

function ProgBar({ min, max, label, level }) {
  return (
    <div className={`gr-pbar lv${level}`} role="img" aria-label={label}>
      <span className="gr-pband" style={{ left: `${min}%`, width: `${max - min}%` }} />
    </div>
  );
}

// 数字で入れる欄。打っている途中は反映せず、欄を離れたとき（または Enter）に反映する
function PctBox({ value, onCommit, label }) {
  const [draft, setDraft] = useState(null);
  const commit = () => { if (draft !== null && draft !== "") onCommit(draft); setDraft(null); };
  return (
    <input type="number" inputMode="numeric" min="0" max="100" value={draft ?? value} aria-label={label}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      onBlur={commit} />
  );
}

function Progress({ me, members, onSave, registerSaver }) {
  const saved = me.progress;
  const [level, setLevel] = useState(saved?.level ?? 4);
  const [min, setMin] = useState(saved?.min ?? 90);
  const [max, setMax] = useState(saved?.max ?? 100);
  const [msg, setMsg] = useState(null); // { ok, text }
  const [busy, setBusy] = useState(false);
  const [touched, setTouched] = useState(false); // 自分で動かしたか（開いただけの初期値は保存しない）

  // 自分で動かしていない間は、保存済みの値（別の端末で保存した分も）に合わせる
  useEffect(() => {
    if (touched || !saved) return;
    setLevel(saved.level); setMin(saved.min); setMax(saved.max);
  }, [saved?.at, touched]); // eslint-disable-line react-hooks/exhaustive-deps

  // 「すべて更新」で保存するのは、自分で動かして、まだ保存していないときだけ
  const pending = saved !== undefined && touched
    && (!saved || saved.level !== level || saved.min !== min || saved.max !== max);
  usePendingSaver(registerSaver, "progress", pending ? async () => {
    const e = await onSave({ level, min, max });
    if (e) { setMsg({ text: e }); return { error: e }; }
    setMsg({ ok: true, text: "保存しました" }); setTouched(false);
    return { text: `進捗度：Lv${level} ${pctLabel({ min, max })}` };
  } : null);

  // サーバーが古いまま（進捗度の項目が届いていない）
  if (saved === undefined) {
    return (
      <section className="gr-panel gr-narrow">
        <div className="gr-empty">
          <div className="pix">準備中です</div>
          サーバーの更新が終わると、ここで進捗度を入力できます
        </div>
      </section>
    );
  }

  // 下限を上げたら上限も押し上げる（逆も同じ）
  const changeMin = (v) => { const n = clampPct(v); setMin(n); if (n > max) setMax(n); setMsg(null); setTouched(true); };
  const changeMax = (v) => { const n = clampPct(v); setMax(n); if (n < min) setMin(n); setMsg(null); setTouched(true); };
  const dirty = !saved || saved.level !== level || saved.min !== min || saved.max !== max;

  const save = async (body) => {
    setBusy(true);
    const e = await onSave(body);
    setMsg(e ? { text: e } : { ok: true, text: body.clear ? "未入力に戻しました" : "保存しました" });
    if (!e) setTouched(false);
    setBusy(false);
  };

  const entered = members.filter((m) => m.progress)
    .sort((a, b) => b.progress.level - a.progress.level || b.progress.max - a.progress.max
      || b.progress.min - a.progress.min);
  const empty = members.filter((m) => !m.progress);

  return (
    <div className="gr-cols split">
      <section className={`gr-panel lv${level}`}>
        <div className="gr-ttl">▸ 自分の進捗度</div>

        <div className="gr-seg" role="group" aria-label="レベル">
          {PROG_LEVELS.map((lv) => (
            <button key={lv} className={`lv${lv}`} aria-pressed={level === lv} onClick={() => { setLevel(lv); setMsg(null); setTouched(true); }}>Lv{lv}</button>
          ))}
        </div>

        <div className="gr-pnow">
          <span className={`lv lv${level}`}>Lv{level}</span>
          <span className="pc">{min === max ? min : `${min}〜${max}`}<small>%</small></span>
          <span className="st">{saved ? (dirty ? "未保存" : `保存済み ${shortDate(saved.at)}`) : "未入力"}</span>
        </div>

        <div className="gr-prow">
          <span>下限</span>
          <input type="range" min="0" max="100" step="1" value={min}
            onChange={(e) => changeMin(e.target.value)} aria-label="進捗の下限" />
          <PctBox value={min} onCommit={changeMin} label="進捗の下限（数字）" />
          <em>%</em>
        </div>
        <div className="gr-prow">
          <span>上限</span>
          <input type="range" min="0" max="100" step="1" value={max}
            onChange={(e) => changeMax(e.target.value)} aria-label="進捗の上限" />
          <PctBox value={max} onCommit={changeMax} label="進捗の上限（数字）" />
          <em>%</em>
        </div>

        <ProgBar min={min} max={max} level={level} label={`Lv${level} ${pctLabel({ min, max })}`} />
        <div className="gr-ptick"><span>0</span><span>50</span><span>100%</span></div>

        {msg && <div className={msg.ok ? "gr-ok" : "gr-err"} style={{ marginTop: 12, marginBottom: 0 }}>{msg.ok ? "✓" : "⚠"} {msg.text}</div>}

        <div className="gr-btnrow" style={{ justifyContent: "flex-end", marginTop: 14 }}>
          {saved && <button className="gr-btn sm" disabled={busy} onClick={() => save({ clear: true })}>未入力に戻す</button>}
          <button className="gr-btn gold" disabled={busy || !dirty} onClick={() => save({ level, min, max })}>
            {busy ? "保存中…" : "保存"}
          </button>
        </div>

        <div className="gr-hint">
          レベル到達を<b>100%</b>として、今どのくらいかをスライダーで入れます。<br />
          はっきりしないときは<b>下限と上限</b>で幅をつけてください（例：90〜100%）。ぴったりなら両方を同じ値にします。
        </div>
      </section>

      <section className="gr-panel">
        <div className="gr-ttl">▸ 個人のレイド進捗度
          <span className="sp" style={{ fontFamily: "var(--body)", fontSize: 11 }}>{entered.length} / {members.length}人 入力済み</span>
        </div>
        {entered.length === 0 && (
          <div className="gr-empty"><div className="pix">まだ誰も未入力</div>左で自分の進捗度を保存すると、ここに並びます</div>
        )}
        <ul className="gr-plist">
          {entered.map((m) => {
            const p = m.progress;
            return (
              <li key={m.id} className={m.id === me.id ? "me" : ""}>
                <div className="hd">
                  <span className="nm">{m.name}{m.id === me.id && "（自分）"}</span>
                  <span className={`lv lv${p.level}`}>Lv{p.level}</span>
                  <span className="pc">{pctLabel(p)}</span>
                </div>
                <ProgBar min={p.min} max={p.max} level={p.level} label={`${m.name} Lv${p.level} ${pctLabel(p)}`} />
                <div className="dt" style={{ textAlign: "right", marginTop: 3 }}>{shortDate(p.at)} 更新</div>
              </li>
            );
          })}
        </ul>
        {empty.length > 0 && (
          <>
            <div className="gr-plist"><div className="grp">未入力（{empty.length}人）</div></div>
            <div className="gr-chips">
              {empty.map((m) => <span key={m.id} className={`gr-chip off`}>{m.name}</span>)}
            </div>
          </>
        )}
        <div className="gr-hint">レベルの高い順、同じレベルなら進捗の高い順です。</div>
      </section>
    </div>
  );
}

/* ===================== 攻略パーティー ===================== */

const IMG_MAX_SIDE = 1600; // 送る前にこの大きさまで縮める（スマホのスクショは大きいので）

// 選んだ画像を読み込み、縮小した JPEG の data URL にする（PNG・HEIC のスクショもここで JPEG になる）
const shrinkImage = (file) => new Promise((resolve, reject) => {
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    const scale = Math.min(1, IMG_MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.round(img.naturalWidth * scale), h = Math.round(img.naturalHeight * scale);
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h); // 透明部分は白に
    ctx.drawImage(img, 0, 0, w, h);
    URL.revokeObjectURL(url);
    resolve(c.toDataURL("image/jpeg", 0.85));
  };
  img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("この画像は読み込めませんでした。スクリーンショット（PNG・JPEG）を選んでください")); };
  img.src = url;
});

// ミリ秒 ⇔ 日時入力欄（datetime-local）の値 "YYYY-MM-DDTHH:MM"
const toLocalInput = (t) => {
  const d = new Date(t), z = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}T${z(d.getHours())}:${z(d.getMinutes())}`;
};
const fromLocalInput = (v) => { const t = new Date(v).getTime(); return Number.isFinite(t) ? t : null; };
const fullDate = (t) => `${new Date(t).getFullYear()}/${shortDate(t)}`;

function Parties({ me, tick, registerSaver }) {
  const [list, setList] = useState(null); // null = 読み込み中
  const [err, setErr] = useState("");
  const [image, setImage] = useState(null); // 縮小済みの data URL
  const [memo, setMemo] = useState("");
  const [author, setAuthor] = useState(me.name);       // 投稿者名（書き換えられる）
  const [postedAt, setPostedAt] = useState(() => toLocalInput(Date.now())); // 投稿日時（変えられる）
  const [timeTouched, setTimeTouched] = useState(false); // 日時を自分で変えたか（変えていなければ画像を選んだ時刻にする）
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);
  const [confirmId, setConfirmId] = useState(null);
  const [view, setView] = useState(null); // 拡大表示中の1枚
  const [editing, setEditing] = useState(null); // { id, memo } メモを書き換え中の1枚
  const [editErr, setEditErr] = useState("");
  const fileRef = useRef(null);

  useEffect(() => {
    if (!view) return undefined;
    const esc = (e) => e.key === "Escape" && setView(null);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [view]);

  const load = useCallback(async () => {
    try {
      const r = await api("/parties");
      if (!Array.isArray(r.parties)) { setList([]); setErr("準備中です。サーバーの更新が終わると使えます"); return; }
      setList(r.parties); setErr("");
    }
    catch (e) { setErr(e.message); setList((l) => l || []); }
  }, []);
  useEffect(() => { load(); }, [load, tick]);

  const choose = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = ""; // 同じ画像をもう一度選べるように
    if (!f) return;
    setErr(""); setBusy(true);
    try {
      setImage(await shrinkImage(f));
      if (!timeTouched) setPostedAt(toLocalInput(Date.now()));
    } catch (x) { setErr(x.message); }
    setBusy(false);
  };

  const send = async () => {
    const at = fromLocalInput(postedAt);
    if (at === null) throw new Error("投稿日時を入れてください");
    const body = { image, memo, author: author.trim() || me.name, postedAt: at };
    const p = (await api("/parties", { method: "POST", body })).party;
    setList((l) => [p, ...(l || [])].sort((a, b) => b.postedAt - a.postedAt || b.createdAt - a.createdAt));
    setImage(null); setMemo(""); setTimeTouched(false); setPostedAt(toLocalInput(Date.now()));
    return p;
  };

  const upload = async () => {
    if (!image || busy) return;
    setBusy(true); setErr("");
    try {
      const p = await send();
      setDone(`${p.author}・${fullDate(p.postedAt)}${p.memo ? `\n${p.memo}` : ""}`);
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };

  // 画像を選んだままなら、右上の「すべて更新」でもアップロードする
  usePendingSaver(registerSaver, "parties", image ? async () => {
    try { const p = await send(); return { text: `攻略パーティー：${p.memo || "画像"}` }; }
    catch (e) { setErr(e.message); return { error: e.message }; }
  } : null);

  const remove = async (p) => {
    setConfirmId(null);
    try { await api(`/parties/${p.id}`, { method: "DELETE" }); setList((l) => l.filter((x) => x.id !== p.id)); }
    catch (e) { setErr(e.message); }
  };
  const canRemove = (p) => p.memberId === me.id || canDelete(me);

  // メモ（名前）を変える
  const saveMemo = async () => {
    if (!editing) return;
    try {
      const { party } = await api(`/parties/${editing.id}`, { method: "PATCH", body: { memo: editing.memo } });
      setList((l) => l.map((x) => (x.id === party.id ? party : x)));
      setEditing(null); setEditErr("");
    } catch (e) { setEditErr(e.message); }
  };

  return (
    <>
      <section className="gr-panel gr-narrow">
        <div className="gr-ttl">▸ 攻略パーティーを載せる</div>
        <p className="gr-lead" style={{ marginTop: -6, marginBottom: 12 }}>パーティーの虫眼鏡マークのスクショを添付する</p>
        <input ref={fileRef} id="gr-ptfile" className="gr-file" type="file" accept="image/*" onChange={choose} />
        <label className="gr-pick" htmlFor="gr-ptfile">
          {busy && !image ? "読み込み中…" : image
            ? <img src={image} alt="アップロードする画像" />
            : <span>📷 画像を選ぶ<br /><small>スマホのスクリーンショットもそのまま選べます</small></span>}
        </label>
        {image && (
          <div className="gr-btnrow" style={{ justifyContent: "flex-end", marginTop: 8 }}>
            <button className="gr-btn sm" onClick={() => fileRef.current?.click()}>別の画像にする</button>
            <button className="gr-btn sm" onClick={() => setImage(null)}>やめる</button>
          </div>
        )}
        <div className="gr-field-row gr-ptmeta" style={{ marginTop: 12 }}>
          <label className="gr-field">
            <span>投稿者名</span>
            <input value={author} maxLength={16} onChange={(e) => setAuthor(e.target.value)} placeholder={me.name} />
          </label>
          <label className="gr-field">
            <span>投稿日時</span>
            <input type="datetime-local" value={postedAt}
              onChange={(e) => { setPostedAt(e.target.value); setTimeTouched(true); }} />
          </label>
        </div>
        <label className="gr-field">
          <span>メモ（ボス名・ひとことなど。なくても可）</span>
          <input value={memo} maxLength={60} onChange={(e) => setMemo(e.target.value)} placeholder="例：オロチ 物理パ"
            onKeyDown={(e) => e.key === "Enter" && upload()} />
        </label>
        {err && <div className="gr-err">⚠ {err}</div>}
        <div className="gr-btnrow" style={{ justifyContent: "flex-end" }}>
          <button className="gr-btn gold" disabled={!image || busy} onClick={upload}>{busy && image ? "アップロード中…" : "アップロード"}</button>
        </div>
        <div className="gr-hint">
          <b>投稿者名</b>と<b>投稿日時</b>が一緒に残ります（最初は自分の名前と今の日時。書き換えられます）。画像はギルドのメンバー全員に見えます。
        </div>
      </section>

      <section className="gr-panel">
        <div className="gr-ttl">▸ 攻略パーティー
          <span className="sp" style={{ fontFamily: "var(--body)", fontSize: 11 }}>{list ? `${list.length}件` : ""}</span>
        </div>
        {list === null ? (
          <div className="gr-empty"><div className="pix">NOW LOADING...</div></div>
        ) : list.length === 0 ? (
          <div className="gr-empty"><div className="pix">まだありません</div>上から攻略パーティーの画像を載せてください</div>
        ) : (
          <div className="gr-ptgrid">
            {list.map((p) => (
              <div key={p.id} className={`gr-ptcard ${p.memberId === me.id ? "mine" : ""}`}>
                <button className="gr-ptimg" onClick={() => setView(p)} aria-label={`${p.memo || "攻略パーティー"}を大きく表示`}>
                  <img src={p.url} alt={p.memo || "攻略パーティー"} loading="lazy" />
                </button>
                <div className="gr-ptbody">
                  {editing?.id === p.id ? (
                    <div className="gr-ptedit">
                      <input value={editing.memo} maxLength={60} autoFocus aria-label="メモ（名前）"
                        placeholder="例：オロチ 物理パ"
                        onChange={(e) => setEditing({ ...editing, memo: e.target.value })}
                        onKeyDown={(e) => { if (e.key === "Enter") saveMemo(); if (e.key === "Escape") setEditing(null); }} />
                      {editErr && <div className="gr-err" style={{ margin: "6px 0 0" }}>⚠ {editErr}</div>}
                      <div className="gr-btnrow" style={{ justifyContent: "flex-end", marginTop: 6 }}>
                        <button className="gr-btn sm" onClick={() => { setEditing(null); setEditErr(""); }}>やめる</button>
                        <button className="gr-btn sm gold" onClick={saveMemo}>保存</button>
                      </div>
                    </div>
                  ) : (
                    <div className="memo-row">
                      {p.memo ? <div className="memo">{p.memo}</div> : <div className="memo none">メモなし</div>}
                      {canRemove(p) && (
                        <button className="gr-editbtn" onClick={() => { setEditing({ id: p.id, memo: p.memo }); setEditErr(""); }}
                          aria-label={`${p.memo || "この画像"}のメモを変更`}>✎ 変更</button>
                      )}
                    </div>
                  )}
                  {p.uploader !== p.author && <div className="up">載せた人：{p.uploader}</div>}
                  <div className="by">
                    <span>{p.author}{p.memberId === me.id && "（自分）"}</span>
                    <span className="at">{fullDate(p.postedAt)}</span>
                    {canRemove(p) && (
                      <span className="sp">
                        {confirmId === p.id ? (
                          <span className="gr-confirm">
                            <button className="gr-btn sm danger" onClick={() => remove(p)}>削除</button>
                            <button className="gr-btn sm" onClick={() => setConfirmId(null)}>やめる</button>
                          </span>
                        ) : (
                          <button className="gr-xbtn" onClick={() => setConfirmId(p.id)} aria-label="この画像を削除">×</button>
                        )}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
        <div className="gr-hint">画像をタップすると大きく表示します。メモの変更と削除ができるのは載せた本人とギルドマスターだけです。</div>
      </section>

      {view && (
        <div className="gr-viewer" onClick={() => setView(null)} role="dialog" aria-modal="true" aria-label="攻略パーティーの画像">
          <div style={{ textAlign: "center" }}>
            <img src={view.url} alt={view.memo || "攻略パーティー"} />
            <div className="cap">{view.memo && <>{view.memo}<br /></>}{view.author}・{fullDate(view.postedAt)}</div>
            <button className="gr-btn" onClick={() => setView(null)}>閉じる</button>
          </div>
        </div>
      )}
      {done && <Notice text="アップロードしました" sub={done} onClose={() => setDone(null)} />}
    </>
  );
}

/* ===================== 本体 ===================== */

export default function RaidSync() {
  const [meId, setMeId] = useState(null);
  const [members, setMembers] = useState([]);
  const [raids, setRaids] = useState([]);
  const [raidId, setRaidId] = useState(null);
  const [editing, setEditing] = useState(null); // null | "new" | raid
  const [tab, setTab] = useState("schedule");
  const [cursor, setCursor] = useState(() => { const t = new Date(); return new Date(t.getFullYear(), t.getMonth(), 1); });
  const [selected, setSelected] = useState(() => dateKey(new Date()));
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [deleteAsk, setDeleteAsk] = useState(false); // 自分のアカウント削除の確認中
  const [deleteErr, setDeleteErr] = useState("");
  useEffect(() => { if (!accountOpen) { setDeleteAsk(false); setDeleteErr(""); } }, [accountOpen]);
  const [err, setErr] = useState("");

  const me = members.find((m) => m.id === meId) || null;
  const raid = raids.find((r) => r.id === raidId) || null;

  const refresh = useCallback(async (quiet = false) => {
    if (!quiet) setBusy(true);
    try {
      const { members: ms, raids: rs } = await fetchState();
      setMembers(ms);
      setRaids(rs);
      setErr("");
      if (!quiet) setBusy(false);
      return true;
    } catch {
      if (!quiet) { setErr("サーバーにつながりませんでした。接続を確認して更新してください。"); setBusy(false); }
      return false;
    }
  }, []);

  // 右上の「すべて更新」：まだ保存していない入力（在庫・進捗度）を保存してから、全体を読み直す
  const savers = useRef({});
  const registerSaver = useCallback((name, get) => {
    if (get) savers.current[name] = get; else delete savers.current[name];
  }, []);
  const [refreshed, setRefreshed] = useState(null); // { at, saved: [...] }
  const [partyTick, setPartyTick] = useState(0); // 増やすと攻略パーティーの一覧を読み直す
  const refreshByButton = async () => {
    if (document.activeElement?.blur) document.activeElement.blur(); // 打ちかけの数字欄を確定させる
    await new Promise((r) => setTimeout(r, 0));
    setBusy(true);
    const saved = [], errors = [];
    for (const get of Object.values(savers.current)) {
      const save = get();
      if (!save) continue;
      const r = await save();
      if (r.error) errors.push(r.error); else saved.push(r.text);
    }
    const ok = await refresh(true);
    setPartyTick((t) => t + 1); // 攻略パーティーの一覧も読み直す
    setBusy(false);
    if (errors.length) return setErr(`保存できなかった入力があります：${errors.join(" / ")}`);
    if (!ok) return setErr("サーバーにつながりませんでした。接続を確認して更新してください。");
    setRefreshed({ at: nowHM(), saved });
  };
  const closeRefreshed = useCallback(() => setRefreshed(null), []);

  // 起動時：保存済みのログイン情報で復帰する
  useEffect(() => {
    (async () => {
      const saved = localStorage.getItem(LAST_RAID_KEY);
      if (saved) setRaidId(saved);
      const savedMe = localStorage.getItem("raidsync.me");
      if (token.get() && savedMe) setMeId(savedMe);
      await refresh();
      setReady(true);
    })();
  }, [refresh]);

  // 他の人の入力を定期的に取り込む
  useEffect(() => {
    if (!meId) return;
    const t = setInterval(() => refresh(true), POLL_MS);
    const onFocus = () => refresh(true);
    window.addEventListener("focus", onFocus);
    return () => { clearInterval(t); window.removeEventListener("focus", onFocus); };
  }, [meId, refresh]);

  // 開催が未選択、または消えた開催を指していたら直近の開催に寄せる
  useEffect(() => {
    if (!raids.length) return;
    if (!raidId || !raids.some((r) => r.id === raidId)) pickRaid(raids[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [raids]);

  // 選択中の日を開催期間内に寄せる
  useEffect(() => {
    if (!raid) return;
    setSelected((cur) => {
      if (cur >= raid.start && cur <= raid.end) return cur;
      const t = dateKey(new Date());
      return t >= raid.start && t <= raid.end ? t : raid.start;
    });
    const s = parseKey(raid.start);
    setCursor((c) => (c.getFullYear() === s.getFullYear() && c.getMonth() === s.getMonth()
      ? c : new Date(s.getFullYear(), s.getMonth(), 1)));
  }, [raid]);

  const pickRaid = (id) => {
    setRaidId(id);
    localStorage.setItem(LAST_RAID_KEY, id);
  };

  const signedIn = (res) => {
    token.set(res.token);
    localStorage.setItem("raidsync.me", res.member.id);
    setMembers((prev) => {
      const rest = prev.filter((m) => m.id !== res.member.id);
      return [...rest, res.member].sort((a, b) => (a.joinedAt || 0) - (b.joinedAt || 0));
    });
    setMeId(res.member.id);
  };

  const createAccount = async (name, pin, approverPin) => {
    try {
      signedIn(await api("/register", { method: "POST", body: { name, isGM: !!pin, pin, approverPin } }));
      return null;
    } catch (e) { return e.message; }
  };

  const enterAs = async (m, pin) => {
    try {
      signedIn(await api("/login", { method: "POST", body: { name: m.name, pin } }));
      return null;
    } catch (e) { return e.message; }
  };

  const signOut = async () => {
    try { await api("/logout", { method: "POST" }); } catch { /* 期限切れなら無視 */ }
    token.clear();
    localStorage.removeItem("raidsync.me");
    setMeId(null);
    setAccountOpen(false);
  };

  const deleteSelf = async () => {
    try {
      await api("/me", { method: "DELETE" });
    } catch (e) { setDeleteErr(e.message); return; }
    const id = me.id;
    token.clear();
    localStorage.removeItem("raidsync.me");
    setMembers((prev) => prev.filter((x) => x.id !== id));
    setMeId(null);
    setAccountOpen(false);
  };

  const removeMember = async (target) => {
    if (!me || !canDeleteMember(me, target)) return;
    const before = members;
    setMembers((prev) => prev.filter((x) => x.id !== target.id));
    try { await deleteMember(target.id); setErr(""); }
    catch (e) { setMembers(before); setErr(e.message); }
  };

  // 開催期間を変えたとき：サーバーでリセットしてから、すべて読み直す
  const [resetting, setResetting] = useState(false);
  const [resetN, setResetN] = useState(0); // 増やすと在庫・進捗度の打ちかけを捨てて作り直す
  const [resetDone, setResetDone] = useState(null);
  const commitRaidWithReset = async (data) => {
    const next = { ...editing, ...data };
    setResetting(true);
    try {
      await putRaid(next);
      await refresh(true);
      setResetN((n) => n + 1);
      setPartyTick((t) => t + 1);
      setEditing(null);
      setErr("");
      setResetDone(`新しい期間：${periodLabel({ ...next })}`);
    } catch (e) {
      setErr(e.message);
    } finally {
      setResetting(false);
    }
  };

  const commitRaid = async (data) => {
    if (data.confirmReset) return commitRaidWithReset(data);
    const isNew = editing === "new";
    const next = isNew ? { id: newId("r_"), ...data } : { ...editing, ...data };
    const before = raids;
    setRaids((prev) => {
      const rest = prev.filter((r) => r.id !== next.id);
      return [next, ...rest].sort((a, b) => (b.start || "").localeCompare(a.start || ""));
    });
    setEditing(null);
    if (isNew) { pickRaid(next.id); setTab("schedule"); }
    try { await putRaid(next); setErr(""); }
    catch (e) { setRaids(before); setErr(e.message); }
  };

  const dropRaid = async (r) => {
    const before = raids;
    setRaids((prev) => prev.filter((x) => x.id !== r.id));
    if (raidId === r.id) setRaidId(null);
    try { await deleteRaid(r.id); }
    catch (e) { setRaids(before); setErr(e.message); }
  };

  // 自分の開催ごとのデータを更新
  const patchMyRaid = async (p) => {
    if (!me || !raidId) return;
    const cur = raidOf(me, raidId);
    const merged = { ...cur, ...p };
    setMembers((prev) => prev.map((m) =>
      m.id === me.id ? { ...m, raids: { ...(m.raids || {}), [raidId]: merged } } : m));
    try { await putMyRaid(raidId, p); setErr(""); return null; }
    catch (e) { setErr(e.message); return e.message; }
  };

  // 在庫の「更新」用：最新の状態を読み直す（失敗したらエラー文を返す）
  const reloadState = async () => {
    try {
      const { members: ms, raids: rs } = await fetchState();
      setMembers(ms); setRaids(rs); setErr("");
      return null;
    } catch { return "保存はできましたが、一覧の読み直しに失敗しました。右上の「すべて更新」を押してください"; }
  };

  // 自分の進捗度を保存（失敗したらエラー文を返す）
  const saveProgress = async (body) => {
    try {
      const { progress } = await api("/me/progress", { method: "PUT", body });
      setMembers((prev) => prev.map((m) => (m.id === meId ? { ...m, progress } : m)));
      return null;
    } catch (e) { return e.message; }
  };

  const toggleSlots = (dk, slots, on) => {
    if (!me || !raidId) return;
    const cur = raidOf(me, raidId);
    const set = new Set(cur.avail[dk] || []);
    for (const s of slots) on ? set.add(s) : set.delete(s);
    const avail = { ...cur.avail };
    if (set.size) avail[dk] = [...set].sort((a, b) => a - b);
    else delete avail[dk];
    patchMyRaid({ avail });
  };

  const countsByDate = useMemo(() => {
    const c = {};
    if (!raidId) return c;
    for (const m of members) {
      for (const [k, v] of Object.entries(raidOf(m, raidId).avail)) {
        if (v.length) c[k] = (c[k] || 0) + 1;
      }
    }
    return c;
  }, [members, raidId]);

  if (!ready) {
    return (
      <div className="gr"><style>{CSS}</style>
        <div className="gr-wrap" style={{ paddingTop: 40 }}>
          <div className="gr-empty"><div className="pix">NOW LOADING...</div></div>
        </div>
      </div>
    );
  }

  if (!meId || !me) {
    return <Gate members={members} onEnter={enterAs} onCreate={createAccount} />;
  }

  const noRaid = !raid;

  return (
    <div className="gr">
      <style>{CSS}</style>

      <div className="gr-top">
        <div className="gr-top-in">
          <div className="gr-logo"><span className="nw">はいたっち</span> <span className="nw">RAID SYNC</span><small>まもダン ギルド共鳴調整</small></div>
          <div className="gr-top-r">
            <button className="gr-btn sm" onClick={refreshByButton} disabled={busy}>{busy ? "更新中" : "すべて更新"}</button>
            <button
              className="gr-avatar" onClick={() => setAccountOpen((v) => !v)}
              aria-expanded={accountOpen} aria-label="アカウント"
            >{me.name.slice(0, 1)}</button>
          </div>
        </div>

        {accountOpen && (
          <div className="gr-account">
            <div className="gr-acc-in">
              <div className="gr-acc-name">
                {me.name}
                {me.isGM && <span className="gr-gm">ギルドマスター</span>}
              </div>
              <p className="gr-acc-lead">
                別の端末から入るときは、同じ名前を選ぶだけで戻れます。
                {me.isGM && "マスターとして入るときは合言葉も必要です。"}
              </p>
              <div className="gr-btnrow" style={{ justifyContent: "flex-end" }}>
                <button className="gr-btn sm" onClick={() => setAccountOpen(false)}>閉じる</button>
                <button className="gr-btn sm danger" onClick={signOut}>ログアウト</button>
              </div>

              {canDelete(me) && <CsvDownloads />}

              {canDelete(me) && !me.isGM && <PinSetter me={me} onDone={() => refresh(true)} />}

              {canDelete(me) && <div className="gr-acc-del">
                {deleteErr && <div className="gr-err">⚠ {deleteErr}</div>}
                {deleteAsk ? (
                  <>
                    <p className="gr-acc-lead">
                      <b>「{me.name}」を削除しますか？</b>すべての開催の予定と在庫も消え、元に戻せません。
                    </p>
                    <div className="gr-btnrow" style={{ justifyContent: "flex-end" }}>
                      <button className="gr-btn sm" onClick={() => setDeleteAsk(false)}>やめる</button>
                      <button className="gr-btn sm danger" onClick={deleteSelf}>削除する</button>
                    </div>
                  </>
                ) : (
                  <button className="gr-linkbtn" onClick={() => setDeleteAsk(true)}>このアカウントを削除</button>
                )}
              </div>}
            </div>
          </div>
        )}
      </div>

      <div className="gr-wrap">
        {err && <div className="gr-err">⚠ {err}</div>}


        <nav className="gr-tabs">
          <button className="gr-tab" aria-current={tab === "raids" ? "page" : undefined}
            onClick={() => { setTab("raids"); setEditing(null); refresh(); }}>開催</button>
          <button className="gr-tab" aria-current={tab === "schedule" ? "page" : undefined}
            onClick={() => { setTab("schedule"); refresh(); }}>共鳴の日程</button>
          <button className="gr-tab" aria-current={tab === "items" ? "page" : undefined}
            onClick={() => { setTab("items"); refresh(); }}>在庫</button>
          <button className="gr-tab" aria-current={tab === "progress" ? "page" : undefined}
            onClick={() => { setTab("progress"); setEditing(null); refresh(); }}>進捗度</button>
          <button className="gr-tab" aria-current={tab === "parties" ? "page" : undefined}
            onClick={() => { setTab("parties"); setEditing(null); setPartyTick((t) => t + 1); }}>攻略パーティー</button>
        </nav>

        {tab === "parties" ? (
          <Parties me={me} tick={partyTick} registerSaver={registerSaver} />
        ) : tab === "progress" ? null : editing ? (
          <RaidForm
            initial={editing === "new" ? null : editing}
            onSave={commitRaid}
            onCancel={() => setEditing(null)}
            canChangePeriod={canDelete(me)} saving={resetting}
          />
        ) : tab === "raids" ? (
          <RaidList
            raids={raids} currentId={raidId} members={members}
            onPick={(id) => { pickRaid(id); setTab("schedule"); }}
            onNew={() => setEditing("new")}
            onEdit={(r) => setEditing(r)}
            onDelete={dropRaid}
            canManage={canDelete(me)}
          />
        ) : noRaid ? (
          <div className="gr-panel gr-narrow">
            <div className="gr-empty">
              <div className="pix">開催が選ばれていません</div>
              「開催」タブでレイドを登録すると、日程と在庫を使えます
            </div>
            <div className="gr-btnrow" style={{ justifyContent: "center", marginTop: 14 }}>
              <button className="gr-btn gold" onClick={() => setEditing("new")}>＋ 新しい開催を登録</button>
            </div>
          </div>
        ) : (
          <>
            <div className="gr-evbar">
              <div>
                <div className="gr-evname">{raid.name}</div>
                <div className="gr-evdate">
                  {periodLabel(raid)}
                </div>
              </div>
              <span className={`gr-state ${raidState(raid).cls}`}>{raidState(raid).txt}</span>
              <button className="gr-btn sm" onClick={() => setTab("raids")}>開催を切替</button>
            </div>

            {tab === "schedule" && (
              <div className="gr-cols split">
                <Calendar
                  raid={raid} cursor={cursor} setCursor={setCursor}
                  selected={selected} onSelect={setSelected}
                  countsByDate={countsByDate} memberTotal={members.length}
                />
                <DayPlanner
                  raid={raid} dateK={selected} members={members} me={me}
                  onToggleSlots={toggleSlots}
                />
              </div>
            )}
          </>
        )}

        {/* 在庫と進捗度は、ほかのタブを見ている間も入力を保つ（「すべて更新」でまとめて保存できるように）。見えないだけで常に置いておく */}
        {raid && (
          <div hidden={tab !== "items" || !!editing}>
            <div className="gr-cols">
              <Items key={`${raidId}-${resetN}`} raidId={raidId} me={me} members={members} onPatch={patchMyRaid} onRefresh={reloadState} onRemoveMember={removeMember} registerSaver={registerSaver} />
            </div>
          </div>
        )}
        <div hidden={tab !== "progress"}>
          <Progress key={resetN} me={me} members={members} onSave={saveProgress} registerSaver={registerSaver} />
        </div>

        <div className="gr-foot">
          開催・予定・在庫は同じリンクを開いたメンバー全員で共有されます。<br />
          右上の「すべて更新」で、まだ保存していない入力を保存し、他の人の入力も反映します。
        </div>
      </div>

      {resetDone && (
        <Notice text="期間を変更してリセットしました" onClose={() => setResetDone(null)}
          sub={`${resetDone}\n日程・在庫・進捗度・攻略パーティーは空になりました`} />
      )}
      {refreshed && (
        <Notice text="更新が完了しました" onClose={closeRefreshed}
          sub={[...(refreshed.saved.length ? ["保存した入力", ...refreshed.saved, ""] : []),
            `${refreshed.at} 時点の最新の内容を表示しています`].join("\n")} />
      )}
    </div>
  );
}
