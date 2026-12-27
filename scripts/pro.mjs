// プロの判断の検証（日本株）。2026-11-17〜 オーナーの指示「機械的すぎる。もっと専門性を持って、突き詰めてちゃんとやって」
// 増配・上方修正のイベントごとに「プロが見るもの」を数字にして、どれが本当に効くかを前半（学習）・後半（テスト）で確かめる。
//   1) 相場の空気：前日の市場全体（全銘柄の平均）、市場の流れ（25日平均との差）、前夜の米国株（SPY）
//   2) 材料の中身：増配の大きさ、業績の上方修正も同時か、配当利回り、発表の時刻（場中か引け後か休日か）、発表日の反応、発表前の上昇
//   3) 銘柄の性格：値動きの荒さ、売買代金、株価の流れ（25日線との差）
//   4) 寄り付き（買う瞬間に分かる）：その株の寄り付きの上げ下げ、市場全体の寄り付き
//   売り方：その日の引け／5日／10日／マイナスなら最長10日持ち越し／値動きの荒さに合わせた損切り・利確
// 未来の情報は使わない：特徴は「シグナル日の終値まで」＋（寄り付きの特徴だけ）「買う日の始値」。モデルは前半だけで作り、後半で成績を見る。
// 出力は集計値だけ（個別銘柄の価格は出さない）。reports-out/pro-jp.json
import fs from 'node:fs';
import path from 'node:path';
import { detectEvents } from './lib/events.mjs';
import { proFeatures, proScore, divReasonFeatures } from './lib/pro-features.mjs';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith('--') ? [...a, [v.slice(2), arr[i + 1]]] : a), [])
);
const DATA = args.data ?? 'data';
const OUT = args.out ?? 'reports-out';
const SLIP = 0.001;
const MIN_TURNOVER = 1e8, MIN_PRICE = 100;
fs.mkdirSync(OUT, { recursive: true });
const status = { startedAt: new Date().toISOString() };
const writeOut = (o) => fs.writeFileSync(path.join(OUT, 'pro-jp.json'), JSON.stringify(o, null, 1));

// ---------- データ ----------
const pdir = path.join(DATA, 'prices');
const files = fs.existsSync(pdir) ? fs.readdirSync(pdir).filter((f) => f.endsWith('.json')).sort() : [];
if (files.length < 300) { writeOut({ ok: false, reason: `データ不足（${files.length}日分）` }); process.exit(0); }
const master = JSON.parse(fs.readFileSync(path.join(DATA, 'master.json'), 'utf8'));
const STOCK_MKT = new Set(['0111', '0112', '0113']);
const codes = master.filter((m) => STOCK_MKT.has(m.Mkt)).map((m) => m.Code);
const ci = new Map(codes.map((c, i) => [c, i]));
const N = codes.length;
const dates = files.map((f) => f.slice(0, 10));
const D = dates.length;
const di = new Map(dates.map((x, k) => [x, k]));
const F = () => new Float32Array(N * D).fill(NaN);
const O = F(), H = F(), L = F(), C = F(), VA = F(), RO = F();
files.forEach((f, d) => {
  for (const [code, o, h, l, c, , va] of JSON.parse(fs.readFileSync(path.join(pdir, f), 'utf8'))) {
    const i = ci.get(code);
    if (i === undefined || c == null || o == null) continue;
    const k = i * D + d;
    O[k] = o; H[k] = h; L[k] = l; C[k] = c; VA[k] = va;
  }
});
if (fs.existsSync(path.join(DATA, 'raw'))) {
  for (const f of fs.readdirSync(path.join(DATA, 'raw'))) {
    const d = di.get(f.slice(0, 10));
    if (d == null) continue;
    for (const [code, o] of JSON.parse(fs.readFileSync(path.join(DATA, 'raw', f), 'utf8'))) {
      const i = ci.get(code);
      if (i != null && o > 0) RO[i * D + d] = o;
    }
  }
}
const at = (A, i, d) => A[i * D + d];
const sma = (A, i, d, n) => { if (d < n - 1) return NaN; let s = 0; for (let k = d - n + 1; k <= d; k++) { const v = A[i * D + k]; if (Number.isNaN(v)) return NaN; s += v; } return s / n; };
const elig = new Uint8Array(N * D);
for (let i = 0; i < N; i++) for (let d = 20; d < D; d++) elig[i * D + d] = at(C, i, d) >= MIN_PRICE && sma(VA, i, d, 20) >= MIN_TURNOVER ? 1 : 0;

// 市場全体（流動性条件を満たす銘柄の等金額平均）：日次（前日終値→終値）と寄り付き（前日終値→始値）
const MKT = new Float64Array(D), MKTI = new Float64Array(D).fill(1), MGAP = new Float64Array(D).fill(NaN);
for (let d = 1; d < D; d++) {
  let s = 0, n = 0, g = 0, gn = 0;
  for (let i = 0; i < N; i++) {
    if (!elig[i * D + d - 1]) continue;
    const pc = at(C, i, d - 1);
    const r = at(C, i, d) / pc - 1, gp = at(O, i, d) / pc - 1;
    if (Number.isFinite(r) && Math.abs(r) < 0.5) { s += r; n++; }
    if (Number.isFinite(gp) && Math.abs(gp) < 0.5) { g += gp; gn++; }
  }
  MKT[d] = n ? s / n : 0; MKTI[d] = MKTI[d - 1] * (1 + MKT[d]); MGAP[d] = gn ? g / gn : NaN;
}
const mktMA = (d, n) => { if (d < n - 1) return NaN; let s = 0; for (let k = d - n + 1; k <= d; k++) s += MKTI[k]; return s / n; };
const MK = { r: (j) => MKT[j], idx: (j) => MKTI[j], ma: mktMA };

// ---------- 前夜の米国株（SPY、Stooqの日足。取れなければ使わない） ----------
const US = new Map(); // 米国の日付 → 前日終値→終値
try {
  const res = await fetch('https://stooq.com/q/d/l/?s=spy.us&i=d', { signal: AbortSignal.timeout(30000) });
  const t = await res.text();
  const rows = t.trim().split('\n').slice(1).map((l) => l.split(',')).filter((r) => r.length >= 5 && +r[4] > 0);
  for (let k = 1; k < rows.length; k++) US.set(rows[k][0], +rows[k][4] / +rows[k - 1][4] - 1);
  status.spyDays = US.size;
} catch (e) { status.spyError = e.name; }
// Stooq が取れない時（2026-11 は Actions から取れていない）は FRED の S&P500（指数の終値、キー不要）で代わりにする（2026-11-22〜）
if (US.size < 100) {
  try {
    const res = await fetch('https://fred.stlouisfed.org/graph/fredgraph.csv?id=SP500', { headers: { 'User-Agent': 'kabunavi-research' }, signal: AbortSignal.timeout(30000) });
    const rows = (await res.text()).trim().split('\n').slice(1).map((l) => l.split(',')).filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r[0]) && +r[1] > 0);
    for (let k = 1; k < rows.length; k++) US.set(rows[k][0], +rows[k][1] / +rows[k - 1][1] - 1);
    status.spyDays = US.size; status.spySource = 'FRED SP500';
  } catch (e) { status.spyError2 = e.name; }
}
const usDates = [...US.keys()].sort();
function usBefore(jpDate) { // 日本の取引日 jpDate の朝までに終わっている米国の取引日（jpDate より前の最後の日）
  let lo = 0, hi = usDates.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (usDates[m] < jpDate) lo = m + 1; else hi = m; }
  return lo > 0 ? US.get(usDates[lo - 1]) : null;
}

// ---------- イベント ----------
const rows = [];
const fdir = path.join(DATA, 'fins');
if (fs.existsSync(fdir)) for (const f of fs.readdirSync(fdir).sort()) for (const r of JSON.parse(fs.readFileSync(path.join(fdir, f), 'utf8'))) rows.push(r);
const evs = detectEvents(rows);
const sameDisc = new Map(); // code|dd → kinds
for (const ev of evs) { const k = ev.c + '|' + ev.dd; if (!sameDisc.has(k)) sameDisc.set(k, new Set()); sameDisc.get(k).add(ev.kind); }
function signalDayFor(dd) { let lo = 0, hi = D; while (lo < hi) { const m = (lo + hi) >> 1; if (dates[m] > dd) hi = m; else lo = m + 1; } return lo < D ? lo - 1 : null; }

// ---------- 売り方（買う日 e の始値で買う） ----------
function outcomes(i, e, atr) {
  const o = at(O, i, e);
  if (!(o > 0)) return null;
  const entry = o * (1 + SLIP);
  const sell = (px) => (px * (1 - SLIP)) / entry - 1;
  const out = {};
  const c0 = at(C, i, e);
  if (c0 > 0) out.dt = { ret: sell(c0), days: 1 };
  const closeAfter = (n) => { const k = e + n - 1; return k < D && at(C, i, k) > 0 ? { ret: sell(at(C, i, k)), days: n } : null; };
  out.h5 = closeAfter(5); out.h10 = closeAfter(10);
  // マイナスで引けたら持ち越し、買値以上で引けた最初の日に売る（最長10日）
  if (c0 > 0 && e + 10 < D) {
    let px = c0, held = 0;
    if (sell(c0) < 0) for (let j = 1; j <= 10; j++) { const cj = at(C, i, e + j); if (!(cj > 0)) continue; px = cj; held = j; if (sell(cj) >= 0) break; }
    out.hl10 = { ret: sell(px), days: held + 1 };
  }
  // 値動きの荒さに合わせた損切り・利確（損切り 1.5×1日の値幅、利確 3×1日の値幅、最長10日。同じ日に両方なら損切りを優先）
  if (atr > 0 && e + 9 < D) {
    const sp = entry * (1 - 1.5 * atr), tp = entry * (1 + 3 * atr);
    for (let k = e; k <= e + 9; k++) {
      const ko = at(O, i, k), kh = at(H, i, k), kl = at(L, i, k), kc = at(C, i, k);
      if (!(kc > 0)) continue;
      if (k > e && ko <= sp) { out.atr = { ret: sell(ko), days: k - e + 1 }; break; }
      if (kl <= sp) { out.atr = { ret: sell(sp), days: k - e + 1 }; break; }
      if (k > e && ko >= tp) { out.atr = { ret: sell(ko), days: k - e + 1 }; break; }
      if (kh >= tp) { out.atr = { ret: sell(tp), days: k - e + 1 }; break; }
      if (k === e + 9) out.atr = { ret: sell(kc), days: 10 };
    }
  }
  return out;
}
const EXITS = { dt: 'その日の引けで売る', h5: '5日目の引けで売る', h10: '10日目の引けで売る', hl10: 'マイナスなら最長10日持ち越し（買値に戻った日に売る）', atr: '荒さに合わせた損切り・利確（最長10日）' };

// ---------- 特徴を作る ----------
const T = [];
const seen = new Set();
const countByDay = {};
for (const ev of evs) {
  if (ev.kind !== 'div_up' && ev.kind !== 'earn_up') continue;
  const i = ci.get(ev.c);
  const d = signalDayFor(ev.dd);
  if (i === undefined || d == null || d < 30 || d >= D - 1) continue;
  const key = ev.kind + '|' + i + '|' + d;
  if (seen.has(key) || !elig[i * D + d]) continue;
  seen.add(key);
  countByDay[ev.kind + '|' + d] = (countByDay[ev.kind + '|' + d] ?? 0) + 1;
  const e = d + 1;
  const q = (j) => (j >= 0 && at(C, i, j) > 0 ? { o: at(O, i, j), h: at(H, i, j), l: at(L, i, j), c: at(C, i, j), va: at(VA, i, j) } : null);
  const f = proFeatures(ev, d, q, (j) => (at(RO, i, j) > 0 ? at(RO, i, j) : NaN), MK, { sameKinds: sameDisc.get(ev.c + '|' + ev.dd) ?? new Set(), crowd: 1, isTradingDay: dates[d] === ev.dd });
  f.us1 = usBefore(dates[e]) ?? NaN;            // 前夜の米国株
  f.gap = at(O, i, e) / at(C, i, d) - 1;        // 寄り付きの上げ下げ（買う瞬間に分かる）
  f.mgap = MGAP[e];                             // 市場全体の寄り付き（買う瞬間に分かる）
  const out = outcomes(i, e, f.atr);
  if (!out) continue;
  T.push({ kind: ev.kind, i, d, e, half: d < Math.floor(D * 0.6) ? 'train' : 'test', year: dates[e].slice(0, 4), score: ev.score, f, out });
}
for (const t of T) t.f.crowd = Math.log2(countByDay[t.kind + '|' + t.d] ?? 1);

// ---------- 増配の「理由」で分ける（2026-11-21 オーナー「増配デイトレでも、理由があれば精度が上がるでしょ」） ----------
// 決算の数字から分かる理由だけ（記念配当・自社株買いとの同時発表は J-Quants の数字に無いので分けられない）。公開は集計値だけ（reports-out/divreason-jp.json）
try {
  const byCode = new Map();
  for (const r of rows) { if (!byCode.has(r.c)) byCode.set(r.c, []); byCode.get(r.c).push(r); }
  for (const a of byCode.values()) a.sort((x, y) => (x.dd + (x.dt ?? '')).localeCompare(y.dd + (y.dt ?? '')));
  const isRes = (r) => /FinancialStatements/.test(r.ty ?? '');
  const evByKey = new Map(evs.filter((e) => e.kind === 'div_up').map((e) => [e.c + '|' + e.dd, e]));
  // 業種（33業種）の20日の勢い
  const sec = new Map(master.map((m) => [m.Code, m.S33Nm ?? m.Sector33CodeName ?? m.S33 ?? null]));
  const secIdx = new Map(); codes.forEach((c, i) => { const s0 = sec.get(c); if (!s0) return; if (!secIdx.has(s0)) secIdx.set(s0, []); secIdx.get(s0).push(i); });
  const secRet = (s0, d) => { const ix = secIdx.get(s0); if (!ix || d < 20) return NaN; let s1 = 0, n = 0; for (const i of ix) { const a = at(C, i, d - 20), b = at(C, i, d); if (a > 0 && b > 0) { const r = b / a - 1; if (Math.abs(r) < 1) { s1 += r; n++; } } } return n >= 5 ? s1 / n - (MKTI[d] / MKTI[d - 20] - 1) : NaN; };
  const reasonsOf = (t) => {
    const code = codes[t.i]; const list = byCode.get(code) ?? []; const dd = dates[t.d];
    // 発表の日（シグナルの日以前で一番新しい div_up の開示）
    const same = list.filter((r) => r.dd <= dd && r.dd >= dates[Math.max(0, t.d - 3)]);
    const res = same.find(isRes); const R = {};
    R.timing = res ? '決算と同時' : '配当予想だけの修正（期中）';
    if (res) {
      const prevY = list.filter((r) => isRes(r) && r.pt === res.pt && r.dd < res.dd && r.dd >= dates[Math.max(0, t.d - 300)] && r.dd <= dates[Math.max(0, t.d - 200)]).at(-1);
      const g = prevY && prevY.op > 0 && res.op != null ? res.op / prevY.op - 1 : NaN;
      R.profit = !Number.isFinite(g) ? null : g >= 0.1 ? '実際の利益が前年より+10%以上' : g >= -0.05 ? '実際の利益は前年並み' : '実際の利益が前年より減った';
      const fg = res.pt === 'FY' ? (res.op > 0 && res.nfop != null ? res.nfop / res.op - 1 : NaN) : NaN;
      if (Number.isFinite(fg)) R.outlook = fg >= 0.05 ? '来期は増益の予想' : fg > -0.05 ? '来期は横ばいの予想' : '来期は減益の予想';
      if ((Number.isFinite(g) && g < -0.05) || (Number.isFinite(fg) && fg <= -0.05)) R.policy = '減益なのに増配（株主還元の方針）';
      else if (Number.isFinite(g) || Number.isFinite(fg)) R.policy = '利益が伴う増配';
    }
    R.earn = t.f.withOther ? '上方修正と同時' : '上方修正なし';
    // 去年も増配していたか（本決算の年間配当の実績を2期比べる）
    const fy = list.filter((r) => isRes(r) && r.pt === 'FY' && r.div > 0 && r.dd < dd);
    if (fy.length >= 2) { const a = fy.at(-1).div, b = fy.at(-2).div; R.streak = a > b * 1.001 ? '去年も増配' : a < b * 0.999 ? '去年は減配' : '去年は据え置き'; }
    const sr = secRet(sec.get(code), t.d);
    if (Number.isFinite(sr)) R.sector = sr >= 0.03 ? '業種が強い（20日で市場+3%以上）' : sr <= -0.03 ? '業種が弱い（20日で市場-3%以下）' : '業種はふつう';
    return R;
  };
  const DR = {}; const COMBO = {}; let n = 0;
  const addR = (o, k, h, t) => { const g = (o[k] ??= {}); for (const ex of ['dt', 'h5', 'hl10']) { const v = t.out[ex]?.ret; if (v == null) continue; ((g[ex] ??= { train: [], test: [] })[h]).push(v); } };
  for (const t of T) {
    if (t.kind !== 'div_up') continue; n++;
    const R = reasonsOf(t); t.reasons = R;
    Object.assign(t.f, divReasonFeatures(byCode.get(codes[t.i]) ?? [], dates[t.d], dates[Math.max(0, t.d - 3)], dates[Math.max(0, t.d - 300)], dates[Math.max(0, t.d - 200)], secRet(sec.get(codes[t.i]), t.d), t.f.withOther));
    t.f.secRel = secRet(sec.get(codes[t.i]), t.d); // 業種の20日の動き − 市場全体（失敗の地図で使う）
    addR(DR, '全体', t.half, t);
    for (const [kk, v] of Object.entries(R)) if (v) addR((DR[kk] ??= {}), v, t.half, t) ;
    // 組み合わせ：利益の伴い方 × 上方修正 × 業種
    if (R.policy) addR(COMBO, R.policy + '・' + R.earn, t.half, t);
    if (R.profit && R.sector) addR(COMBO, R.profit + '・' + R.sector, t.half, t);
    if (R.policy && R.streak) addR(COMBO, R.policy + '・' + R.streak, t.half, t);
    addR(COMBO, R.policy === '減益なのに増配（株主還元の方針）' ? '除外：減益なのに増配' : '減益なのに増配を除いた全部', t.half, t);
    if (R.policy === '利益が伴う増配' && R.streak === '去年も増配' && R.earn === '上方修正と同時') addR(COMBO, '利益が伴う・去年も増配・上方修正と同時', t.half, t);
  }
  const sumX = (w) => { if (!w) return null; const f2 = (a) => { if (!a.length) return { n: 0 }; const z = a.slice().sort((x, y) => x - y); return { n: a.length, avg: Math.round(a.reduce((x, y) => x + y, 0) / a.length * 10000) / 10000, med: Math.round(z[a.length >> 1] * 10000) / 10000, win: Math.round(a.filter((x) => x > 0).length / a.length * 1000) / 1000 }; }; return { train: f2(w.train), test: f2(w.test) }; };
  const fin = (o) => Object.fromEntries(Object.entries(o).map(([k, g]) => [k, g.dt || g.h5 ? Object.fromEntries(Object.entries(g).map(([ex, w]) => [ex, sumX(w)])) : fin(g)]));
  fs.writeFileSync(path.join(OUT, 'divreason-jp.json'), JSON.stringify({ generatedAt: new Date().toISOString(), events: n, split: dates[Math.floor(D * 0.6)],
    note: '増配の理由（決算の数字から分かるもの）ごとの成績。dt＝寄りで買ってその日の引け、h5＝5日目の引け、hl10＝マイナスなら最長10日持ち越し。記念配当・自社株買いとの同時発表は数字に無いので分けていない',
    byReason: fin(DR), combos: fin(COMBO) }, null, 1));
  status.divReasonEvents = n;
} catch (e) { status.divReasonError = String(e.message).slice(0, 120); }
status.events = { div_up: T.filter((t) => t.kind === 'div_up').length, earn_up: T.filter((t) => t.kind === 'earn_up').length };
const split = Math.floor(D * 0.6);
// 日本株の場中（1時間足・5分足）の検証用に、増配の「買う日」の一覧を出す（銘柄・日付・その日の引けで売った損益率・点数だけ。値段は出さない）
try {
  const list = T.filter((t) => t.kind === 'div_up' && dates[t.e] >= '2023-11-01').map((t) => ({ c: codes[t.i].slice(0, 4), e: dates[t.e], dt: t.out.dt ? Math.round(t.out.dt.ret * 10000) / 10000 : null, gap: Number.isFinite(t.f.gap) ? Math.round(t.f.gap * 10000) / 10000 : null, yield: Number.isFinite(t.f.yield) ? Math.round(t.f.yield * 10000) / 10000 : null, ...Object.fromEntries(['mgap', 'atr', 'liq', 'size'].map((k) => [k, Number.isFinite(t.f[k]) ? Math.round(t.f[k] * 10000) / 10000 : null])) }));
  fs.writeFileSync(path.join(OUT, 'jp-events.json'), JSON.stringify({ generatedAt: new Date().toISOString(), note: '増配の翌営業日（寄りで買う日）。dt＝その日の引けで売った損益率（J-Quants の日足、滑り込み）', list }));
} catch (e) { status.eventsWriteError = e.message; }
// 少ない資金（100株単位）で買える安い株だけだとどうか（2026-11-27、オーナー「日本株で安いやつの検証は？」）。買う日の調整前の始値（data/raw）で分ける。公開は集計値だけ
try {
  const rawOpen = new Map();
  for (const t of T) { const d = dates[t.e]; if (!rawOpen.has(d)) { const f = path.join(DATA, 'raw', `${d}.json`); rawOpen.set(d, fs.existsSync(f) ? new Map(JSON.parse(fs.readFileSync(f, 'utf8')).map(([c, o]) => [c, o])) : null); } }
  const BK = [['100株で3万円以下（300円以下）', 0, 300], ['300〜1000円', 300, 1000], ['1000円以上', 1000, Infinity]];
  const G = {}; let found = 0, missing = 0;
  for (const t of T) {
    const m = rawOpen.get(dates[t.e]); const o = m?.get(codes[t.i]); if (!(o > 0)) { missing++; continue; } found++;
    const b = BK.find(([, lo, hi]) => o >= lo && o < hi)[0];
    for (const ex of ['dt', 'h5', 'hl10']) { const v = t.out[ex]?.ret; if (v == null) continue; (((G[t.kind] ??= {})[b] ??= {})[ex] ??= { train: [], test: [] })[t.half].push(v); }
  }
  const fin = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v.train ? { train: summ0(v.train), test: summ0(v.test) } : fin(v)]));
  function summ0(a) { if (!a.length) return { n: 0 }; const s = a.slice().sort((x, y) => x - y); const avg = a.reduce((x, y) => x + y, 0) / a.length; return { n: a.length, avg: Math.round(avg * 10000) / 10000, med: Math.round(s[a.length >> 1] * 10000) / 10000, win: Math.round((a.filter((x) => x > 0).length / a.length) * 1000) / 1000 }; }
  fs.writeFileSync(path.join(OUT, 'lowprice-jp.json'), JSON.stringify({ generatedAt: new Date().toISOString(), note: '増配（div_up）・上方修正（earn_up）の買う日の調整前の始値で分けた1回あたりの損益率。dt＝その日の引け、h5＝5日目の引け、hl10＝マイナスなら最長10日持ち越し。滑り込み。売買代金の条件は今のルールと同じ', found, missing, groups: fin(G) }, null, 1));
  status.lowprice = { found, missing };
} catch (e) { status.lowpriceError = String(e.message).slice(0, 120); }

// ---------- 集計の道具 ----------
const r4 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10000) / 10000);
function summ(a) {
  if (!a.length) return { n: 0 };
  const s = a.slice().sort((x, y) => x - y);
  return { n: a.length, avg: r4(a.reduce((x, y) => x + y, 0) / a.length), med: r4(s[a.length >> 1]), win: r4(a.filter((x) => x > 0).length / a.length), p10: r4(s[Math.floor(a.length * 0.1)]), p90: r4(s[Math.floor(a.length * 0.9)]) };
}
const NUMF = ['rProfit', 'rStreak', 'rNotBadPolicy', 'rNotOutlookDown', 'rSectorOk', 'rBest', 'size', 'withOther', 'withDown', 'nextYear', 'yield', 'react0', 'run5', 'run20', 'ma25', 'vol20', 'atr', 'liq', 'crowd', 'mkt1', 'mkt5', 'mktTrend', 'us1', 'gap', 'mgap'];
const OPENF = new Set(['gap', 'mgap']); // 寄り付きの瞬間に分かる特徴
const REASONF = new Set(['rProfit', 'rStreak', 'rNotBadPolicy', 'rNotOutlookDown', 'rSectorOk', 'rBest']); // 増配の理由（点数には混ぜず、除外・上乗せとして別に比べる）
const FNAME = {
  rProfit: '利益が伴う増配', rStreak: '去年も増配', rNotBadPolicy: '減益なのに増配、ではない', rNotOutlookDown: '来期減益の予想、ではない', rSectorOk: '業種が弱っていない', rBest: '利益が伴う・去年も増配・上方修正と同時',
  size: '引き上げ幅', withOther: '増配と上方修正が同時', withDown: '同時に下方修正', nextYear: '本決算での来期予想', yield: '配当利回り（引き上げ後）',
  react0: '発表日の値動き', run5: '発表前5日の上昇', run20: '発表前20日の上昇', ma25: '25日線との差', vol20: '値動きの荒さ（日々の上下）', atr: '1日の値幅の平均',
  liq: '売買代金', crowd: '同じ日の同じ材料の件数', mkt1: '前日の市場全体', mkt5: '市場全体の5日の動き', mktTrend: '市場全体と25日平均の差', us1: '前夜の米国株（SPY）',
  gap: 'その株の寄り付き（買う瞬間）', mgap: '市場全体の寄り付き（買う瞬間）', timing: '発表の時刻',
};
// 1つの特徴で分けた成績（区切りは前半のデータの5分位で決め、後半にも同じ区切りを使う）
function buckets(sub, fname, exit) {
  const tr = sub.filter((t) => t.half === 'train');
  if (fname === 'timing') {
    const g = {};
    for (const t of sub) { const r = t.out[exit]?.ret; if (r == null) continue; ((g[t.f.timing] ??= { train: [], test: [] })[t.half]).push(r); }
    return Object.fromEntries(Object.entries(g).map(([k, v]) => [k, { train: summ(v.train), test: summ(v.test) }]));
  }
  const vals = tr.map((t) => t.f[fname]).filter(Number.isFinite).sort((a, b) => a - b);
  if (vals.length < 50) return null;
  const uniq = [...new Set(vals)];
  const cuts = uniq.length <= 2 ? [uniq[0]] : [0.2, 0.4, 0.6, 0.8].map((q) => vals[Math.floor(vals.length * q)]).filter((v, k, a) => a.indexOf(v) === k);
  const label = (v) => { let b = 0; while (b < cuts.length && v > cuts[b]) b++; return b; };
  const g = {};
  for (const t of sub) {
    const v = t.f[fname], r = t.out[exit]?.ret;
    if (!Number.isFinite(v) || r == null) continue;
    const b = label(v);
    ((g[b] ??= { train: [], test: [], lo: Infinity, hi: -Infinity })[t.half]).push(r);
    if (t.half === 'train') { g[b].lo = Math.min(g[b].lo, v); g[b].hi = Math.max(g[b].hi, v); }
  }
  return Object.fromEntries(Object.keys(g).sort().map((b) => [b, { range: [r4(g[b].lo), r4(g[b].hi)], train: summ(g[b].train), test: summ(g[b].test) }]));
}

// ---------- 予測モデル（リッジ回帰。前半だけで作る） ----------
function design(t, cols, stats) {
  const x = [1];
  for (const c of cols) {
    if (c.startsWith('timing=')) { x.push(t.f.timing === c.slice(7) ? 1 : 0); continue; }
    const v = t.f[c];
    x.push(Number.isFinite(v) ? Math.max(-4, Math.min(4, (v - stats[c].m) / (stats[c].s || 1))) : 0);
  }
  return x;
}
function ridge(X, y, lam) {
  const p = X[0].length;
  const A = Array.from({ length: p }, () => new Float64Array(p)), b = new Float64Array(p);
  for (let r = 0; r < X.length; r++) { const x = X[r]; for (let a = 0; a < p; a++) { b[a] += x[a] * y[r]; for (let c = 0; c < p; c++) A[a][c] += x[a] * x[c]; } }
  for (let a = 1; a < p; a++) A[a][a] += lam * X.length;
  // ガウスの消去法
  const M = A.map((row, k) => [...row, b[k]]);
  for (let col = 0; col < p; col++) {
    let piv = col; for (let r = col + 1; r < p; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    [M[col], M[piv]] = [M[piv], M[col]];
    const dv = M[col][col] || 1e-12;
    for (let c = col; c <= p; c++) M[col][c] /= dv;
    for (let r = 0; r < p; r++) if (r !== col) { const f = M[r][col]; if (f) for (let c = col; c <= p; c++) M[r][c] -= f * M[col][c]; }
  }
  return M.map((row) => row[p]);
}
function fitModel(sub, exit, useOpen) {
  const tr = sub.filter((t) => t.half === 'train' && t.out[exit]);
  const cols = NUMF.filter((c) => (useOpen || !OPENF.has(c)) && tr.some((t) => Number.isFinite(t.f[c])));
  const stats = {};
  for (const c of cols) { const v = tr.map((t) => t.f[c]).filter(Number.isFinite); const m = v.reduce((a, b) => a + b, 0) / v.length; stats[c] = { m, s: Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length) }; }
  const allCols = [...cols, 'timing=intraday', 'timing=holiday'];
  const X = tr.map((t) => design(t, allCols, stats));
  const y = tr.map((t) => Math.max(-0.2, Math.min(0.2, t.out[exit].ret))); // 極端な1件に引っぱられないよう±20%で切る
  const w = ridge(X, y, 0.05);
  const pred = (t) => design(t, allCols, stats).reduce((a, v, k) => a + v * w[k], 0);
  const trScores = tr.map(pred).sort((a, b) => a - b);
  const q = (p) => trScores[Math.floor(trScores.length * p)];
  const cuts = [q(0.2), q(0.4), q(0.6), q(0.8)];
  // 効き方（係数）：大きい順。+ は「高いほど成績が良い」
  const coef = allCols.map((c, k) => ({ f: c.startsWith('timing=') ? (c === 'timing=intraday' ? '場中の発表（引け後と比べて）' : '休日の発表（引け後と比べて）') : FNAME[c], w: r4(w[k + 1] * 100) })).sort((a, b) => Math.abs(b.w) - Math.abs(a.w));
  return { pred, cuts, coef };
}
function quintiles(sub, exit, m) {
  const g = { train: [[], [], [], [], []], test: [[], [], [], [], []] };
  for (const t of sub) { const r = t.out[exit]?.ret; if (r == null) continue; const s = m.pred(t); let b = 0; while (b < 4 && s > m.cuts[b]) b++; g[t.half][b].push(r); }
  return { train: g.train.map(summ), test: g.test.map(summ) };
}

// ---------- 資金のシミュレーション ----------
// 1) 100万円・最大10銘柄・各10%（端株可）。2) 30万円・100株単位・最大2/3銘柄（ウィブルの日本株の条件）
function byDayOf(sub, exit, pick) {
  const m = new Map();
  for (const t of sub) {
    const o = t.out[exit]; if (!o) continue;
    const s = pick(t); if (s == null) continue;
    if (!m.has(t.d)) m.set(t.d, []);
    m.get(t.d).push({ i: t.i, ret: o.ret, days: o.days, score: s });
  }
  for (const a of m.values()) a.sort((x, y) => y.score - x.score);
  return m;
}
function sim(byDay, fromD, toD, { capital = 1_000_000, maxN = 10, lot = false } = {}) {
  let cash = capital, peak = capital, maxDD = 0, trades = 0, noMoney = 0;
  const pos = [];
  for (let d = fromD; d <= toD; d++) {
    for (let k = pos.length - 1; k >= 0; k--) if (pos[k].exitD <= d) { cash += pos[k].size * (1 + pos[k].ret); pos.splice(k, 1); }
    const eq = cash + pos.reduce((a, p) => a + p.size, 0);
    for (const s of byDay.get(d - 1) ?? []) {
      if (pos.length >= maxN) break;
      if (pos.some((p) => p.i === s.i)) continue;
      let size;
      if (lot) {
        const px = at(RO, s.i, d) > 0 ? at(RO, s.i, d) : at(O, s.i, d);
        const unit = px * 100 * (1 + SLIP);
        const lots = Math.floor(Math.min(cash, eq / maxN) / unit);
        if (lots < 1) { noMoney++; continue; }
        size = lots * unit;
      } else {
        size = Math.min(cash, eq / maxN);
        if (size < eq / maxN / 2) break;
      }
      cash -= size;
      pos.push({ i: s.i, exitD: d + s.days, ret: s.ret, size, entryPx: at(O, s.i, d) * (1 + SLIP) });
      trades++;
    }
    const m = cash + pos.reduce((a, p) => { const c = at(C, p.i, d); return a + (c > 0 ? p.size * (c * (1 - SLIP)) / p.entryPx : p.size); }, 0);
    peak = Math.max(peak, m); maxDD = Math.max(maxDD, 1 - m / peak);
  }
  for (const p of pos) cash += p.size * (1 + p.ret);
  return { returnPct: Math.round((cash / capital - 1) * 1000) / 10, maxDDPct: Math.round(maxDD * 1000) / 10, trades, noMoney };
}

// ---------- 実行 ----------
const result = { ok: true, generatedAt: new Date().toISOString(), status, periods: { train: [dates[30], dates[split - 1]], test: [dates[split], dates[D - 1]] }, exits: EXITS, features: FNAME, kinds: {} };
for (const kind of ['div_up', 'earn_up']) {
  const sub = T.filter((t) => t.kind === kind);
  const K = (result.kinds[kind] = { name: kind === 'div_up' ? '配当予想の引き上げ' : '業績予想の上方修正', n: { train: sub.filter((t) => t.half === 'train').length, test: sub.filter((t) => t.half === 'test').length }, exits: {} });
  for (const exit of Object.keys(EXITS)) {
    const base = { train: summ(sub.filter((t) => t.half === 'train' && t.out[exit]).map((t) => t.out[exit].ret)), test: summ(sub.filter((t) => t.half === 'test' && t.out[exit]).map((t) => t.out[exit].ret)) };
    const avgDays = { train: null, test: null };
    for (const h of ['train', 'test']) { const a = sub.filter((t) => t.half === h && t.out[exit]); avgDays[h] = a.length ? Math.round((a.reduce((x, t) => x + t.out[exit].days, 0) / a.length) * 100) / 100 : null; }
    const X = (K.exits[exit] = { name: EXITS[exit], base, avgDays, byFeature: {}, models: {} });
    for (const f of [...NUMF, 'timing']) { const b = buckets(sub, f, exit); if (b) X.byFeature[f] = b; }
    for (const useOpen of [false, true]) {
      const m = fitModel(sub, exit, useOpen);
      const key = useOpen ? 'atOpen' : 'preOpen';
      const top = (t) => { const s = m.pred(t); return s > m.cuts[2] ? s : null; }; // 前半の上位40%に入る点数だけ買う
      const top20 = (t) => { const s = m.pred(t); return s > m.cuts[3] ? s : null; };
      const all = (t) => t.score;
      const sims = {};
      for (const [nm, pick] of [['all', all], ['top40', top], ['top20', top20]]) {
        const bd = byDayOf(sub, exit, pick);
        sims[nm] = {
          fund10: { train: sim(bd, 31, split - 1), test: sim(bd, split, D - 1) },
          lot30x2: { train: sim(bd, 31, split - 1, { capital: 300000, maxN: 2, lot: true }), test: sim(bd, split, D - 1, { capital: 300000, maxN: 2, lot: true }) },
          lot30x3: { train: sim(bd, 31, split - 1, { capital: 300000, maxN: 3, lot: true }), test: sim(bd, split, D - 1, { capital: 300000, maxN: 3, lot: true }) },
        };
      }
      X.models[key] = { name: useOpen ? '寄り付きの情報も使う（買う瞬間に判断）' : '前の夜までの情報だけ', coef: m.coef.slice(0, 12), quintiles: quintiles(sub, exit, m), sims };
    }
  }
}
// ---------- 前半だけで選んだ「効く特徴」の点数（説明できる形のルール） ----------
// 選び方（前半だけ、後半は見ない）：特徴ごとに前半の5分位で、良い側の1/5（上位または下位）の平均が全体より一定以上（その日に売る=+0.2%、ほか=+0.5%）、
// かつ中央値も全体以上なら「効く」。発表の時刻・同時の上方修正など 0/1 の特徴は、良い側の平均が全体より上なら「効く」。
// 点数 = 効く特徴のうち、その銘柄が良い側に入っている数。寄り付きの特徴は使わない（前の夜までに分かることだけ）
result.scored = {};
for (const [kind, exit] of [['div_up', 'dt'], ['div_up', 'h5'], ['div_up', 'hl10'], ['div_up', 'h10'], ['earn_up', 'h5'], ['earn_up', 'h10']]) {
  const sub = T.filter((t) => t.kind === kind);
  const tr = sub.filter((t) => t.half === 'train' && t.out[exit]);
  const all = summ(tr.map((t) => t.out[exit].ret));
  const margin = exit === 'dt' ? 0.002 : 0.005;
  const chosen = [];
  for (const f of NUMF.filter((c) => !OPENF.has(c) && !REASONF.has(c))) {
    const v = tr.map((t) => t.f[f]).filter(Number.isFinite).sort((a, b) => a - b);
    if (v.length < tr.length * 0.3) continue;
    const uniq = new Set(v);
    if (uniq.size <= 2) { // 0/1 の特徴
      const one = summ(tr.filter((t) => t.f[f] === 1).map((t) => t.out[exit].ret));
      if (one.n >= 50 && one.avg > all.avg && one.med >= all.med) chosen.push({ f, side: 'is1' });
      continue;
    }
    const lo = v[Math.floor(v.length * 0.2)], hi = v[Math.floor(v.length * 0.8)];
    const top = summ(tr.filter((t) => t.f[f] >= hi).map((t) => t.out[exit].ret)), bot = summ(tr.filter((t) => t.f[f] <= lo).map((t) => t.out[exit].ret));
    if (top.avg - all.avg >= margin && top.med >= all.med) chosen.push({ f, side: 'high', cut: hi });
    else if (bot.avg - all.avg >= margin && bot.med >= all.med) chosen.push({ f, side: 'low', cut: lo });
  }
  const intra = summ(tr.filter((t) => t.f.timing === 'intraday').map((t) => t.out[exit].ret));
  const useIntra = intra.n >= 50 && intra.avg > all.avg && intra.med >= all.med;
  const rules = { chosen: chosen.map((c) => ({ key: c.f, side: c.side, cut: c.cut ?? null })), useIntra };
  const score = (t) => proScore(t.f, rules);
  const byScore = {};
  for (const h of ['train', 'test']) for (let k = 0; k <= 4; k++) (byScore[k] ??= {})[h] = summ(sub.filter((t) => t.half === h && t.out[exit] && Math.min(score(t), 4) === k).map((t) => t.out[exit].ret));
  const sims = {};
  for (const [nm, pick] of [['all', (t) => t.score], ['score1', (t) => (score(t) >= 1 ? score(t) * 10 + t.score : null)], ['score2', (t) => (score(t) >= 2 ? score(t) * 10 + t.score : null)], ['score3', (t) => (score(t) >= 3 ? score(t) * 10 + t.score : null)]]) {
    const bd = byDayOf(sub, exit, pick);
    sims[nm] = {
      fund10: { train: sim(bd, 31, split - 1), test: sim(bd, split, D - 1) },
      lot30x2: { train: sim(bd, 31, split - 1, { capital: 300000, maxN: 2, lot: true }), test: sim(bd, split, D - 1, { capital: 300000, maxN: 2, lot: true }) },
      lot30x3: { train: sim(bd, 31, split - 1, { capital: 300000, maxN: 3, lot: true }), test: sim(bd, split, D - 1, { capital: 300000, maxN: 3, lot: true }) },
    };
  }
  // 増配の理由を「除外」「上乗せ」として足した時（点数は今までのまま）。前半・後半とも今の点数だけより良い形だけ採用を考える
  if (kind === 'div_up') {
    const rs = {};
    for (const k of [1, 2]) {
      const base = (t) => score(t) >= k;
      const variants = {
        ['score' + k]: base,
        ['score' + k + '_除く減益増配']: (t) => base(t) && t.f.rNotBadPolicy === 1,
        ['score' + k + '_除く業種弱']: (t) => base(t) && t.f.rSectorOk === 1,
        ['score' + k + '_除く両方']: (t) => base(t) && t.f.rNotBadPolicy === 1 && t.f.rSectorOk === 1,
        ['score' + k + '_理由を上乗せ']: (t) => score(t) + (t.f.rBest === 1 ? 1 : 0) + (t.f.rStreak === 1 ? 1 : 0) - (t.f.rNotBadPolicy === 0 ? 1 : 0) >= k,
      };
      for (const [nm, ok] of Object.entries(variants)) {
        const bd = byDayOf(sub, exit, (t) => (ok(t) ? score(t) * 10 + t.score : null));
        rs[nm] = { lot30x2: { train: sim(bd, 31, split - 1, { capital: 300000, maxN: 2, lot: true }), test: sim(bd, split, D - 1, { capital: 300000, maxN: 2, lot: true }) },
                   lot30x3: { train: sim(bd, 31, split - 1, { capital: 300000, maxN: 3, lot: true }), test: sim(bd, split, D - 1, { capital: 300000, maxN: 3, lot: true }) },
                   perTrade: { train: summ(sub.filter((t) => t.half === 'train' && t.out[exit] && ok(t)).map((t) => t.out[exit].ret)), test: summ(sub.filter((t) => t.half === 'test' && t.out[exit] && ok(t)).map((t) => t.out[exit].ret)) } };
      }
    }
    result.reasonSims = result.reasonSims ?? {}; result.reasonSims[kind + '|' + exit] = rs;
  }
  result.scored[kind + '|' + exit] = {
    chosen: [...chosen.map((c) => ({ f: FNAME[c.f], side: c.side === 'is1' ? 'あると良い' : c.side === 'high' ? '高いほど良い' : '低いほど良い', cut: r4(c.cut) })), ...(useIntra ? [{ f: '場中の発表', side: 'あると良い' }] : [])],
    rules, byScore, sims,
  };
}
// ---------- デイトレの途中で売る（2026-11-18 オーナーの指摘「引けでしか売らないの？途中で売り抜けないのが嫌」） ----------
// 日足の高値・安値で、場中に「利益確定の指値（+X%）」と「損切り（-Y%）」を置いた場合を近似する。
// 同じ日に両方に届いた日は、どちらが先か分からないので「損切りが先」とする（悪い方に倒す）。損切りは逆指値が無いので、届いた値段からさらに0.5%悪く売れたとする
// 利益確定の指値は、買ったあとすぐ出しておける（ウィブルの日本株は指値あり）。どれにも届かなければ引けで売る
{
  const sub = T.filter((t) => t.kind === 'div_up');
  const tps = [null, 0.01, 0.02, 0.03, 0.05, 0.08], sls = [null, 0.02, 0.03, 0.05];
  const rules = {};
  for (const tp of tps) for (const sl of sls) {
    const key = `tp${tp ? tp * 100 : '-'}_sl${sl ? sl * 100 : '-'}`;
    const per = { train: [], test: [] }, hitTp = { train: 0, test: 0 }, hitSl = { train: 0, test: 0 };
    const bd = new Map();
    for (const t of sub) {
      const i = t.i, e = t.e, o = at(O, i, e), h = at(H, i, e), l = at(L, i, e), c = at(C, i, e);
      if (!(o > 0 && h > 0 && l > 0 && c > 0)) continue;
      const entry = o * (1 + SLIP);
      let px = c * (1 - SLIP), how = 'close';
      if (sl && l <= o * (1 - sl)) { px = o * (1 - sl) * (1 - 0.005); how = 'sl'; }
      else if (tp && h >= o * (1 + tp)) { px = o * (1 + tp); how = 'tp'; }
      const r = px / entry - 1;
      per[t.half].push(r);
      if (how === 'tp') hitTp[t.half]++; if (how === 'sl') hitSl[t.half]++;
      if (!bd.has(t.d)) bd.set(t.d, []);
      bd.get(t.d).push({ i, ret: r, days: 1, score: t.score });
    }
    for (const a of bd.values()) a.sort((x, y) => y.score - x.score);
    rules[key] = {
      tp, sl,
      train: { ...summ(per.train), tpRate: r4(hitTp.train / (per.train.length || 1)), slRate: r4(hitSl.train / (per.train.length || 1)) },
      test: { ...summ(per.test), tpRate: r4(hitTp.test / (per.test.length || 1)), slRate: r4(hitSl.test / (per.test.length || 1)) },
      lot30x3: { train: sim(bd, 31, split - 1, { capital: 300000, maxN: 3, lot: true }), test: sim(bd, split, D - 1, { capital: 300000, maxN: 3, lot: true }) },
    };
  }
  result.dtIntraday = { note: '増配デイトレ（寄りで買う）。tp=利益確定の指値、sl=損切り。日足の高値・安値で近似、同じ日に両方なら損切りが先、損切りは0.5%余分に不利', rules };
}
// 年ごとの成績（増配・その日に売る／マイナスなら持ち越し）：偏りの確認
result.byYear = {};
for (const exit of ['dt', 'hl10', 'h5']) {
  const g = {};
  for (const t of T.filter((t) => t.kind === 'div_up')) { const r = t.out[exit]?.ret; if (r != null) (g[t.year] ??= []).push(r); }
  result.byYear[exit] = Object.fromEntries(Object.entries(g).map(([y, a]) => [y, summ(a)]));
}
// ---------- デイトレのルールを詰める（2026-12-11、オーナー「デイトレのルールを詰めて」） ----------
// 増配デイトレ（寄りで買って引けで売る）を 30万円・100株単位で回す時の「入る場面」「順番」「お金の割り振り」「手じまい」を前半（学習）・後半（テスト）で比べる。
//   見送り：前半だけで、5分位の悪い側（平均が全体より0.2%以上低く、中央値も全体以下）を選ぶ。寄りの前に分かるもの（A）と、寄り付きを見てから決めるもの（B＝A＋寄り付きの上げ下げ・市場全体の寄り付き）
//   順番：同じ日に候補が多い時、何を先に買うか（引き上げ幅＝今・配当利回り・前半で選んだ点数・安い順）
//   割り振り：fixed＝1銘柄の上限を資金÷銘柄数（今）、flex＝上限を超えても現金で100株買えるなら買う、even＝その日の候補数で資金を分ける（足りなければ100株だけ）
//   手じまい：その日の引け（今）・マイナスなら最長N日持ち越し（N=2,3,5,10）
// 公開は集計値だけ（reports-out/dtrules-jp.json）。個別銘柄の値段は出さない
try {
  const DT = T.filter((t) => t.kind === 'div_up' && t.out.dt);
  const rulesDt = result.scored['div_up|dt']?.rules ?? null;
  const unitOf = (i, e) => { const px = at(RO, i, e) > 0 ? at(RO, i, e) : at(O, i, e); return px > 0 ? px * 100 * (1 + SLIP) : NaN; };
  // マイナスなら最長N日持ち越し（買値以上で引けた最初の日に売る）
  const carry = (t, n) => {
    const { i, e } = t; const o = at(O, i, e), c0 = at(C, i, e);
    if (!(o > 0 && c0 > 0)) return null;
    const entry = o * (1 + SLIP), sell = (px) => (px * (1 - SLIP)) / entry - 1;
    if (n === 0 || sell(c0) >= 0) return { ret: sell(c0), days: 1 };
    if (e + n >= D) return null;
    let px = c0, held = 0;
    for (let j = 1; j <= n; j++) { const cj = at(C, i, e + j); if (!(cj > 0)) continue; px = cj; held = j; if (sell(cj) >= 0) break; }
    return { ret: sell(px), days: held + 1 };
  };
  for (const t of DT) { t.unit = unitOf(t.i, t.e); t.cr = {}; for (const n of [0, 2, 3, 5, 10]) t.cr[n] = carry(t, n); }

  // 1) 見送りのルールを前半だけで選ぶ
  const trDT = DT.filter((t) => t.half === 'train');
  const baseTr = summ(trDT.map((t) => t.out.dt.ret));
  const CAND = ['yield', 'size', 'react0', 'run5', 'run20', 'ma25', 'vol20', 'atr', 'liq', 'crowd', 'mkt1', 'mkt5', 'mktTrend', 'us1', 'gap', 'mgap'];
  const exclChosen = [];
  const exclAll = {};
  for (const f of CAND) {
    const v = trDT.map((t) => t.f[f]).filter(Number.isFinite).sort((a, b) => a - b);
    if (v.length < trDT.length * 0.5) continue;
    const lo = v[Math.floor(v.length * 0.2)], hi = v[Math.floor(v.length * 0.8)];
    const bot = summ(trDT.filter((t) => t.f[f] <= lo).map((t) => t.out.dt.ret));
    const top = summ(trDT.filter((t) => t.f[f] >= hi).map((t) => t.out.dt.ret));
    exclAll[f] = { lowCut: r4(lo), low: bot, highCut: r4(hi), high: top };
    const bad = (s) => s.n >= 100 && s.avg <= baseTr.avg - 0.002 && s.med <= baseTr.med;
    if (bad(bot) && (!bad(top) || bot.avg <= top.avg)) exclChosen.push({ key: f, side: 'low', cut: lo, open: OPENF.has(f) });
    else if (bad(top)) exclChosen.push({ key: f, side: 'high', cut: hi, open: OPENF.has(f) });
  }
  const hitEx = (t, c) => { const v = t.f[c.key]; return Number.isFinite(v) && (c.side === 'low' ? v <= c.cut : v >= c.cut); };
  const FILTERS = {
    none: () => true,
    exA: (t) => !exclChosen.some((c) => !c.open && hitEx(t, c)),
    exB: (t) => !exclChosen.some((c) => hitEx(t, c)),
  };
  // それぞれの見送りを1つだけ使った時（後半でも効くかの確認用）
  const single = {};
  for (const c of exclChosen) {
    const keep = (t) => !hitEx(t, c);
    single[c.key + '_' + c.side] = { name: FNAME[c.key] + (c.side === 'low' ? 'が低い時は見送る' : 'が高い時は見送る'), cut: r4(c.cut), atOpen: c.open,
      skipped: { train: summ(DT.filter((t) => t.half === 'train' && !keep(t)).map((t) => t.out.dt.ret)), test: summ(DT.filter((t) => t.half === 'test' && !keep(t)).map((t) => t.out.dt.ret)) },
      kept: { train: summ(DT.filter((t) => t.half === 'train' && keep(t)).map((t) => t.out.dt.ret)), test: summ(DT.filter((t) => t.half === 'test' && keep(t)).map((t) => t.out.dt.ret)) } };
  }
  const perTrade = {};
  for (const [fk, ok] of Object.entries(FILTERS)) for (const n of [0, 2, 3, 5, 10]) {
    perTrade[fk + '|hl' + n] = Object.fromEntries(['train', 'test'].map((h) => { const a = DT.filter((t) => t.half === h && ok(t) && t.cr[n]); return [h, { ...summ(a.map((t) => t.cr[n].ret)), days: a.length ? r4(a.reduce((x, t) => x + t.cr[n].days, 0) / a.length) : null }]; }));
  }

  // 2) 順番
  const PRI = {
    size: (t) => t.score,
    yield: (t) => (Number.isFinite(t.f.yield) ? t.f.yield : -1),
    pro: (t) => proScore(t.f, rulesDt) * 10 + t.score,
    cheap: (t) => (Number.isFinite(t.unit) ? -t.unit : -Infinity),
  };
  // 3) お金の割り振りを変えられるシミュレーション（100株単位）
  function simX(byDay, fromD, toD, { capital = 300000, maxN = 3, mode = 'fixed' } = {}) {
    let cash = capital, peak = capital, maxDD = 0, trades = 0, noMoney = 0, candDays = 0, usedSum = 0;
    const pos = [], prof = [], yr = {};
    for (let d = fromD; d <= toD; d++) {
      for (let k = pos.length - 1; k >= 0; k--) if (pos[k].exitD <= d) { const p = pos[k].size * pos[k].ret; cash += pos[k].size + p; prof.push(p); const y = dates[Math.min(pos[k].exitD, D - 1)].slice(0, 4); yr[y] = (yr[y] ?? 0) + p; pos.splice(k, 1); }
      const eq = cash + pos.reduce((a, p) => a + p.size, 0);
      const list = (byDay.get(d - 1) ?? []).filter((s) => !pos.some((p) => p.i === s.i));
      if (list.length && pos.length < maxN) {
        candDays++;
        const nToday = Math.min(maxN - pos.length, list.length);
        const cap = mode === 'even' ? cash / nToday : eq / maxN;
        let used = 0;
        for (const s of list) {
          if (pos.length >= maxN) break;
          const unit = s.unit;
          if (!(unit > 0)) continue;
          let lots = Math.floor(Math.min(cash, cap) / unit);
          if (lots < 1 && mode !== 'fixed' && unit <= cash) lots = 1;
          if (lots < 1) { noMoney++; continue; }
          const size = lots * unit;
          cash -= size; used += size;
          pos.push({ i: s.i, exitD: d + s.days, ret: s.ret, size, entryPx: at(O, s.i, d) * (1 + SLIP) });
          trades++;
        }
        usedSum += used / eq;
      }
      const m = cash + pos.reduce((a, p) => { const c = at(C, p.i, d); return a + (c > 0 ? p.size * (c * (1 - SLIP)) / p.entryPx : p.size); }, 0);
      peak = Math.max(peak, m); maxDD = Math.max(maxDD, 1 - m / peak);
    }
    for (const p of pos) { const x = p.size * p.ret; cash += p.size + x; prof.push(x); }
    const tot = prof.reduce((a, b) => a + b, 0);
    const top10 = prof.slice().sort((a, b) => b - a).slice(0, 10).reduce((a, b) => a + b, 0);
    return { returnPct: Math.round((cash / capital - 1) * 1000) / 10, maxDDPct: Math.round(maxDD * 1000) / 10, trades, noMoney,
      usedPct: candDays ? Math.round((usedSum / candDays) * 1000) / 10 : null,
      exTop10Pct: Math.round(((tot - top10) / capital) * 1000) / 10, // 一番もうかった10回を除いた損益（元手に対する%、複利なし）
      byYearPct: Object.fromEntries(Object.entries(yr).sort().map(([y, v]) => [y, Math.round((v / capital) * 1000) / 10])) };
  }
  const byDayX = (ok, pri, n) => {
    const m = new Map();
    for (const t of DT) { if (!ok(t)) continue; const o = t.cr[n]; if (!o) continue; if (!m.has(t.d)) m.set(t.d, []); m.get(t.d).push({ i: t.i, ret: o.ret, days: o.days, unit: t.unit, p: pri(t) }); }
    for (const a of m.values()) a.sort((x, y) => y.p - x.p);
    return m;
  };
  const sims = {};
  const run = (fk, pk, n, mode, maxN) => {
    const key = `${fk}|${pk}|hl${n}|${mode}${maxN}`;
    if (sims[key]) return sims[key];
    const bd = byDayX(FILTERS[fk], PRI[pk], n);
    return (sims[key] = { train: simX(bd, 31, split - 1, { maxN, mode }), test: simX(bd, split, D - 1, { maxN, mode }) });
  };
  for (const fk of Object.keys(FILTERS)) for (const pk of Object.keys(PRI)) for (const mode of ['fixed', 'flex', 'even']) for (const maxN of [1, 2, 3]) run(fk, pk, 0, mode, maxN);
  for (const fk of Object.keys(FILTERS)) for (const n of [2, 3, 5, 10]) for (const mode of ['fixed', 'flex']) for (const maxN of [2, 3]) run(fk, 'size', n, mode, maxN);
  // 比較対象：今の本番想定（見送りなし・引き上げ幅の順・1銘柄の上限は資金÷3・その日の引け）と、試験中の2銘柄
  const BASE = 'none|size|hl0|fixed3', BASE2 = 'none|size|hl0|fixed2';
  const beats = (k, b) => sims[k].train.returnPct > sims[b].train.returnPct && sims[k].test.returnPct > sims[b].test.returnPct;
  const both = Object.keys(sims).filter((k) => k !== BASE && beats(k, BASE) && beats(k, BASE2));
  // 前半だけで選ぶ（最大の減りが25%以内の中で前半の成績が一番）→ 後半はその結果を見るだけ
  const okDD = Object.keys(sims).filter((k) => sims[k].train.maxDDPct <= 25);
  const pickTrain = okDD.sort((a, b) => sims[b].train.returnPct - sims[a].train.returnPct)[0];
  // 資金はいくらあれば足りるか（2026-12-11 オーナー「いくらあればいけるの？」）：100株の必要額（調整前の始値×100）の分布と、資金ごとの成績
  const CAPS = [300000, 500000, 700000, 1000000, 1500000, 2000000, 3000000];
  const qs = (a) => { const z = a.filter((x) => x > 0).sort((x, y) => x - y); const q = (p) => Math.round(z[Math.min(z.length - 1, Math.floor(z.length * p))]); return z.length ? { n: z.length, p25: q(0.25), p50: q(0.5), p75: q(0.75), p90: q(0.9), p95: q(0.95) } : { n: 0 }; };
  const recentFrom = Math.max(0, D - 245); // 直近およそ1年
  const groups = { train: DT.filter((t) => t.half === 'train'), test: DT.filter((t) => t.half === 'test'), last1y: DT.filter((t) => t.e >= recentFrom) };
  const capital = { lotCost: Object.fromEntries(Object.entries(groups).map(([k, a]) => [k, qs(a.map((t) => t.unit))])), affordable: {}, sims: {} };
  for (const cap of CAPS) for (const maxN of [1, 2, 3]) {
    capital.affordable[cap + '|' + maxN] = Object.fromEntries(Object.entries(groups).map(([k, a]) => [k, a.length ? Math.round((a.filter((t) => t.unit <= cap / maxN).length / a.length) * 1000) / 10 : null]));
    for (const pk of ['size', 'yield']) {
      const bd = byDayX(FILTERS.none, PRI[pk], 0);
      const one = (f, t) => { const r = simX(bd, f, t, { capital: cap, maxN, mode: 'fixed' }); r.skipPct = r.trades + r.noMoney ? Math.round((r.noMoney / (r.trades + r.noMoney)) * 1000) / 10 : null; delete r.byYearPct; return r; };
      capital.sims[`${pk}|${cap}|${maxN}`] = { train: one(31, split - 1), test: one(split, D - 1), last1y: one(recentFrom, D - 1) };
    }
  }
  // 2026-12-14 負けやすい場面1〜4を見送った時、限られた資金（100株単位）で回すとどうなるか。区切りは前半の5分位（failmap と同じ）
  const skip4 = {};
  try {
    const qc = (fk, q, f = (t) => t.f[fk]) => { const v = trDT.map(f).filter(Number.isFinite).sort((a, b) => a - b); return v[Math.floor(v.length * q)]; };
    const gvr = (t) => (Number.isFinite(t.f.react0) ? t.f.gap - t.f.react0 : NaN);
    const cY = qc('yield', 0.2), cA = qc('atr', 0.8), cG = qc('gap', 0.2), cV = qc('gvr', 0.8, gvr);
    const CC = { c1: (t) => t.f.yield <= cY, c2: (t) => t.f.atr > cA, c3: (t) => t.f.gap <= cG, c4: (t) => gvr(t) > cV };
    const COMBO = { none: [], c1: ['c1'], c2: ['c2'], c3: ['c3'], c13: ['c1', 'c3'], c134: ['c1', 'c3', 'c4'], c1234: ['c1', 'c2', 'c3', 'c4'] };
    const KIND = { dt: (t) => t.cr[0], s5: (t) => (t.out.h5 && Number.isFinite(t.out.h5.ret) ? { ret: t.out.h5.ret, days: 5 } : null), s5gap: (t) => (t.f.gap > 0 && t.out.h5 && Number.isFinite(t.out.h5.ret) ? { ret: t.out.h5.ret, days: 5 } : null) };
    for (const [kk, getO] of Object.entries(KIND)) for (const [ck, cl] of Object.entries(COMBO)) for (const pk of ['size', 'yield']) {
      const m = new Map();
      for (const t of DT) { const o = getO(t); if (!o || cl.some((c) => CC[c](t))) continue; if (!m.has(t.d)) m.set(t.d, []); m.get(t.d).push({ i: t.i, ret: o.ret, days: o.days, unit: t.unit, p: PRI[pk](t) }); }
      for (const a of m.values()) a.sort((x, y) => y.p - x.p);
      for (const [cap, maxN] of [[300000, 2], [300000, 3], [1000000, 2], [1000000, 3]]) {
        const one = (f, to) => { const r = simX(m, f, to, { capital: cap, maxN, mode: 'fixed' }); delete r.byYearPct; return r; };
        skip4[`${kk}|${ck}|${pk}|${cap / 10000}万x${maxN}`] = { train: one(31, split - 1), test: one(split, D - 1), last1y: one(recentFrom, D - 1) };
      }
    }
  } catch (e) { status.skip4Error = String(e.stack ?? e.message).slice(0, 300); }
  fs.writeFileSync(path.join(OUT, 'dtrules-jp.json'), JSON.stringify({
    generatedAt: new Date().toISOString(), periods: result.periods, events: { train: trDT.length, test: DT.length - trDT.length },
    note: '増配デイトレの入る場面・順番・お金の割り振り・手じまい。キーは 見送り|順番|手じまい(hl0=その日の引け、hlN=マイナスなら最長N日持ち越し)|割り振り銘柄数。30万円・100株単位（調整前の始値）・滑り0.1%。exTop10Pct＝一番もうかった10回を除いた損益（元手比・複利なし）',
    exclusionRule: '前半の5分位で、悪い側の平均が全体より0.2%以上低く中央値も全体以下なら見送る（前半だけで決める）', baseTrain: baseTr,
    exclChosen: exclChosen.map((c) => ({ f: FNAME[c.key], key: c.key, side: c.side, cut: r4(c.cut), atOpen: c.open })), exclAll, single, perTrade,
    base: BASE, base2: BASE2, beatsBothHalves: both, pickedByTrain: pickTrain, capital, sims, skip4,
  }, null, 1));
  status.dtrules = { events: DT.length, sims: Object.keys(sims).length, excl: exclChosen.length, beats: both.length };
} catch (e) { status.dtrulesError = String(e.stack ?? e.message).slice(0, 300); }
// ---------- 途中で売る条件（2026-12-11〜、オーナー「何日か持つ必要があるけど、絶対に途中で売った方がいい場合があるはず。11/20以降の暴落でマイナスをくらった」） ----------
// 5日保有のスイング（増配・増配＋朝高・上方修正＋上向き・上方修正＋上向き＋朝高）で、途中で売る条件を前半・後半で比べる。
// 判断は「その日の引けまで」か「次の朝の寄り前まで（前夜の米国株・VIX）」に分かる情報だけ。売るのは次の朝の寄り（厳しめ）。参考に「引けで売る」も出す。
// 公開は集計値と、直近（2026-11-01〜）の取引の損益率だけ（値段は出さない）。reports-out/earlyexit-jp.json
try {
  const VIX = new Map();
  try {
    const res = await fetch('https://fred.stlouisfed.org/graph/fredgraph.csv?id=VIXCLS', { headers: { 'User-Agent': 'kabunavi-research' }, signal: AbortSignal.timeout(30000) });
    for (const l of (await res.text()).trim().split('\n').slice(1)) { const [dt, v] = l.split(','); if (/^\d{4}-\d{2}-\d{2}$/.test(dt) && +v > 0) VIX.set(dt, +v); }
  } catch (e) { status.vixError = e.name; }
  const vixDates = [...VIX.keys()].sort();
  const vixBefore = (jpDate, back = 0) => { let lo = 0, hi = vixDates.length; while (lo < hi) { const m = (lo + hi) >> 1; if (vixDates[m] < jpDate) lo = m + 1; else hi = m; } const k = lo - 1 - back; return k >= 0 ? VIX.get(vixDates[k]) : NaN; };
  const HOLD = 5;
  const GROUPS = {
    div: { name: '増配（5日）', f: (t) => t.kind === 'div_up' },
    div_gap: { name: '増配＋朝高（5日）', f: (t) => t.kind === 'div_up' && t.f.gap > 0 },
    earn: { name: '上方修正＋上向き（5日）', f: (t) => t.kind === 'earn_up' && t.f.ma25 > 0 },
    earn_gap: { name: '上方修正＋上向き＋朝高（5日）', f: (t) => t.kind === 'earn_up' && t.f.ma25 > 0 && t.f.gap > 0 },
  };
  // 取引ごとの道のり（買った日 e の始値で買い、e+4 の引けで売るのが今のルール）
  const P = [];
  let dropped = 0;
  for (const t of T) {
    const { i, e } = t;
    if (e + HOLD >= D) { dropped++; continue; }
    let ok = at(O, i, e) > 0;
    for (let k = e; k <= e + HOLD; k++) if (!(at(C, i, k) > 0 && at(O, i, k) > 0)) ok = false;
    if (!ok) { dropped++; continue; }
    P.push(t);
  }
  const mcum = (e, k) => MKTI[k] / MKTI[e - 1] - 1;
  const crossedBelow25 = (e, k) => MKTI[k] < mktMA(k, 25) && MKTI[e - 1] >= mktMA(e - 1, 25);
  // 条件：(t, k, s) → 売るか。s = { entry, maxC }。pre=true は次の朝の寄り前に分かる情報（前夜の米国株・VIX）
  const RULES = {
    none: { name: '今のルール（5日目の引けまで持つ）', f: () => false },
    stop3: { name: '買値から-3%で引けたら売る', f: (t, k, s) => at(C, t.i, k) / s.entry - 1 <= -0.03 },
    stop5: { name: '買値から-5%で引けたら売る', f: (t, k, s) => at(C, t.i, k) / s.entry - 1 <= -0.05 },
    stop7: { name: '買値から-7%で引けたら売る', f: (t, k, s) => at(C, t.i, k) / s.entry - 1 <= -0.07 },
    stop10: { name: '買値から-10%で引けたら売る', f: (t, k, s) => at(C, t.i, k) / s.entry - 1 <= -0.1 },
    trail5: { name: '持ってからの最高値（引け）から-5%で売る', f: (t, k, s) => at(C, t.i, k) / s.maxC - 1 <= -0.05 },
    trail8: { name: '持ってからの最高値（引け）から-8%で売る', f: (t, k, s) => at(C, t.i, k) / s.maxC - 1 <= -0.08 },
    mkt1_15: { name: '市場全体がその日-1.5%以下', f: (t, k) => MKT[k] <= -0.015 },
    mkt1_2: { name: '市場全体がその日-2%以下', f: (t, k) => MKT[k] <= -0.02 },
    mkt1_3: { name: '市場全体がその日-3%以下', f: (t, k) => MKT[k] <= -0.03 },
    mktcum2: { name: '買ってから市場全体が-2%以下', f: (t, k) => mcum(t.e, k) <= -0.02 },
    mktcum3: { name: '買ってから市場全体が-3%以下', f: (t, k) => mcum(t.e, k) <= -0.03 },
    mktcum5: { name: '買ってから市場全体が-5%以下', f: (t, k) => mcum(t.e, k) <= -0.05 },
    mkt25: { name: '市場全体が25日平均を下に割った', f: (t, k) => crossedBelow25(t.e, k) },
    rel5: { name: '市場全体より5%以上弱い', f: (t, k, s) => at(C, t.i, k) / s.entry - 1 - mcum(t.e, k) <= -0.05 },
    rel8: { name: '市場全体より8%以上弱い', f: (t, k, s) => at(C, t.i, k) / s.entry - 1 - mcum(t.e, k) <= -0.08 },
    us15: { name: '前夜の米国株（S&P500）が-1.5%以下', pre: true, f: (t, k) => usBefore(dates[k + 1]) <= -0.015 },
    us2: { name: '前夜の米国株（S&P500）が-2%以下', pre: true, f: (t, k) => usBefore(dates[k + 1]) <= -0.02 },
    us3: { name: '前夜の米国株（S&P500）が-3%以下', pre: true, f: (t, k) => usBefore(dates[k + 1]) <= -0.03 },
    vix25: { name: 'VIXが25以上になった（買った時は25未満）', pre: true, f: (t, k) => vixBefore(dates[k + 1]) >= 25 && vixBefore(dates[t.e]) < 25 },
    vixjump: { name: 'VIXが1日で+20%以上', pre: true, f: (t, k) => vixBefore(dates[k + 1]) / vixBefore(dates[k + 1], 1) - 1 >= 0.2 },
    stop5mkt: { name: '買値から-5%かつ市場全体もその日マイナス', f: (t, k, s) => at(C, t.i, k) / s.entry - 1 <= -0.05 && MKT[k] < 0 },
    mktOrUs: { name: '買ってから市場全体-3%以下か前夜の米国株-2%以下', pre: true, f: (t, k) => mcum(t.e, k) <= -0.03 || usBefore(dates[k + 1]) <= -0.02 },
  };
  // 1取引の結果。mode: 'open'＝条件が出たら次の朝の寄りで売る、'close'＝その日の引けで売る（引け直前に判断できる前提、甘め）
  function run(t, rk, mode) {
    const r = RULES[rk];
    const entry = at(O, t.i, t.e) * (1 + SLIP);
    const sell = (px) => (px * (1 - SLIP)) / entry - 1;
    const s = { entry, maxC: entry };
    for (let k = t.e; k < t.e + HOLD - 1; k++) {
      s.maxC = Math.max(s.maxC, at(C, t.i, k));
      if (r.f(t, k, s)) return { ret: r.pre || mode === 'open' ? sell(at(O, t.i, k + 1)) : sell(at(C, t.i, k)), hit: k - t.e + 1 };
    }
    return { ret: sell(at(C, t.i, t.e + HOLD - 1)), hit: 0 };
  }
  const med = (a) => { if (!a.length) return NaN; const b = a.slice().sort((x, y) => x - y); const m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
  const p2 = (x) => (Number.isFinite(x) ? Math.round(x * 10000) / 100 : null);
  const stat = (base, rr) => {
    const n = rr.length; if (!n) return { n: 0 };
    const hits = rr.map((r, j) => (r.hit ? r.ret - base[j].ret : null)).filter((x) => x != null);
    const avg = rr.reduce((s, r) => s + r.ret, 0) / n, bavg = base.reduce((s, r) => s + r.ret, 0) / n;
    return { n, avgPct: p2(avg), medPct: p2(med(rr.map((r) => r.ret))), winPct: p2(rr.filter((r) => r.ret > 0).length / n), worstPct: p2(Math.min(...rr.map((r) => r.ret))), diffPct: p2(avg - bavg), hitPct: p2(hits.length / n), hitDiffAvgPct: p2(hits.length ? hits.reduce((s, x) => s + x, 0) / hits.length : NaN), hitHelpedPct: p2(hits.length ? hits.filter((x) => x > 0).length / hits.length : NaN) };
  };
  const out = { groups: {}, beatsBothHalves: [], pickedByTrain: {} };
  const recentFrom = dates.findIndex((x) => x >= '2026-11-01');
  for (const [gk, g] of Object.entries(GROUPS)) {
    const A = P.filter(g.f);
    const res = {};
    for (const mode of ['open', 'close']) for (const rk of Object.keys(RULES)) {
      if (mode === 'close' && (rk === 'none' || RULES[rk].pre)) continue;
      const key = rk + '|' + mode;
      const R = A.map((t) => ({ t, r: run(t, rk, mode), b: run(t, 'none', mode) }));
      const part = (flt) => { const S = R.filter(flt); return stat(S.map((x) => x.b), S.map((x) => x.r)); };
      const byYear = {};
      for (const y of [...new Set(A.map((t) => t.year))].sort()) byYear[y] = part((x) => x.t.year === y).diffPct;
      res[key] = { train: part((x) => x.t.half === 'train'), test: part((x) => x.t.half === 'test'), recent: recentFrom >= 0 ? part((x) => x.t.e >= recentFrom) : null, byYearDiffPct: byYear };
    }
    out.groups[gk] = { name: g.name, n: A.length, results: res };
    for (const [key, v] of Object.entries(res)) if (!key.startsWith('none') && v.train.diffPct >= 0.1 && v.test.diffPct >= 0.1) out.beatsBothHalves.push({ group: gk, key, train: v.train.diffPct, test: v.test.diffPct, testAvg: v.test.avgPct, testMed: v.test.medPct, hitPct: v.test.hitPct, years: v.byYearDiffPct });
    const pick = Object.entries(res).filter(([k]) => k.endsWith('|open')).sort((a, b) => b[1].train.avgPct - a[1].train.avgPct)[0];
    out.pickedByTrain[gk] = { key: pick[0], train: pick[1].train, test: pick[1].test, baseTest: res['none|open'].test };
    // 直近の取引（2026-11-01〜に買った分）：今のルールと主な条件での損益率、毎日の引けの損益率
    if (recentFrom >= 0) out.groups[gk].recentTrades = A.filter((t) => t.e >= recentFrom).map((t) => {
      const entry = at(O, t.i, t.e) * (1 + SLIP);
      return { code: codes[t.i], entry: dates[t.e], pathPct: Array.from({ length: HOLD }, (_, j) => p2((at(C, t.i, t.e + j) * (1 - SLIP)) / entry - 1)), rules: Object.fromEntries(['none', 'stop5', 'stop7', 'mkt1_2', 'mktcum3', 'us2', 'vix25', 'mktOrUs'].map((rk) => [rk, p2(run(t, rk, 'open').ret)])) };
    });
  }
  out.beatsBothHalves.sort((a, b) => Math.min(b.train, b.test) - Math.min(a.train, a.test));
  // 11/10〜11/27 の市場の様子（市場全体の1日の動き・前夜の米国株・VIX）
  const mk = [];
  for (let d = 0; d < D; d++) if (dates[d] >= '2026-11-10' && dates[d] <= '2026-11-27') mk.push({ date: dates[d], mktPct: p2(MKT[d]), usNightPct: p2(usBefore(dates[d])), vixBefore: vixBefore(dates[d]) || null });
  fs.writeFileSync(path.join(OUT, 'earlyexit-jp.json'), JSON.stringify({
    generatedAt: new Date().toISOString(), periods: result.periods, trades: P.length, dropped, vixDays: VIX.size, spyDays: US.size,
    note: '5日保有のスイングで途中で売る条件。条件は引けまで（または前夜の米国株・VIXは寄り前まで）に分かる情報だけ。|open＝次の朝の寄りで売る、|close＝その日の引けで売る（甘め）。diffPct＝今のルールとの1回あたりの差。hitPct＝条件が出た割合、hitDiffAvgPct＝出た取引だけの平均の差、hitHelpedPct＝出た取引のうち得した割合。滑り0.1%。',
    rules: Object.fromEntries(Object.entries(RULES).map(([k, v]) => [k, v.name])), market: mk, ...out,
  }, null, 1));
  status.earlyexit = { trades: P.length, beats: out.beatsBothHalves.length };
} catch (e) { status.earlyexitError = String(e.stack ?? e.message).slice(0, 300); }
// ---------- 失敗の地図（2026-12-14〜、オーナー「ルールはそのままで解像度を上げて。これはこうで、その結果こうなるから、この買い方をする。成功を増やすより失敗を無くしたい」） ----------
// 今のルール（増配デイトレ・増配5日・増配＋朝高5日・上方修正＋上向き5日）の負けを、買う時点で分かる条件で分ける。
// 区切りは前半の5分位、後半にも同じ区切り。前半・後半の両方で「負けが多く・大負けが多く・平均も悪い」場面だけを「危ない場面」とする。
// 負けの中身も分ける：寄り→高値・安値・引け（その日の値動きの形）、市場全体のせいか・その株だけか、何日目に下げたか。
// 公開は集計値だけ（reports-out/failmap-jp.json）。個別銘柄の値段は出さない
try {
  const VX = new Map();
  try {
    const res = await fetch('https://fred.stlouisfed.org/graph/fredgraph.csv?id=VIXCLS', { headers: { 'User-Agent': 'kabunavi-research' }, signal: AbortSignal.timeout(30000) });
    for (const l of (await res.text()).trim().split('\n').slice(1)) { const [dt, v] = l.split(','); if (/^\d{4}-\d{2}-\d{2}$/.test(dt) && +v > 0) VX.set(dt, +v); }
  } catch (e) { status.failmapVixError = e.name; }
  const vxd = [...VX.keys()].sort();
  const vixAt = (jp) => { let lo = 0, hi = vxd.length; while (lo < hi) { const m = (lo + hi) >> 1; if (vxd[m] < jp) lo = m + 1; else hi = m; } return lo > 0 ? VX.get(vxd[lo - 1]) : NaN; };
  const p2 = (x) => (Number.isFinite(x) ? Math.round(x * 10000) / 100 : null);
  const avgOf = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);
  const medOf = (a) => { if (!a.length) return NaN; const b = a.slice().sort((x, y) => x - y); const m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
  const WD = ['日', '月', '火', '水', '木', '金', '土'];
  // 買う日の追加の特徴（その日の朝までに分かるもの）
  for (const t of T) {
    const raw = at(RO, t.i, t.e) > 0 ? at(RO, t.i, t.e) : at(O, t.i, t.e);
    t.f.price = raw > 0 ? Math.log10(raw) : NaN;              // 株価の水準（調整前の始値）
    t.f.vix = vixAt(dates[t.e]);                              // 前夜のVIX
    t.f.wday = WD[new Date(dates[t.e] + 'T00:00:00Z').getUTCDay()];
    t.f.month = dates[t.e].slice(5, 7);
    t.f.gapVsReact = Number.isFinite(t.f.react0) ? t.f.gap - t.f.react0 : NaN; // 寄りの上げ − 発表日の上げ
  }
  const NAMES = { ...FNAME, price: '株価の水準（1株の値段、log10）', vix: '前夜のVIX（恐怖指数）', wday: '買う日の曜日', month: '買う月', gapVsReact: '寄りの上げ − 発表日の上げ', secRel: '業種の20日の動き − 市場全体',
    withOther: '上方修正と同時（1）', withDown: '同時に下方修正（1）', nextYear: '本決算での来期予想（1）', rProfit: '利益が伴う増配（1）', rStreak: '去年も増配（1）', rNotBadPolicy: '減益なのに増配ではない（1）', rNotOutlookDown: '来期減益の予想ではない（1）', rSectorOk: '業種が弱っていない（1）' };
  const NUM = ['yield', 'size', 'react0', 'run5', 'run20', 'ma25', 'vol20', 'atr', 'liq', 'crowd', 'mkt1', 'mkt5', 'mktTrend', 'us1', 'gap', 'mgap', 'price', 'vix', 'gapVsReact', 'secRel'];
  const CAT = ['timing', 'wday', 'month', 'withOther', 'withDown', 'nextYear', 'rProfit', 'rStreak', 'rNotBadPolicy', 'rNotOutlookDown', 'rSectorOk'];
  const STR = {
    dt: { name: '増配デイトレ（寄りで買って引けで売る）', f: (t) => t.kind === 'div_up', ex: 'dt', big: -0.03, days: 1 },
    s5div: { name: '増配・5日保有', f: (t) => t.kind === 'div_up', ex: 'h5', big: -0.07, days: 5 },
    s5divgap: { name: '増配＋朝高・5日保有', f: (t) => t.kind === 'div_up' && t.f.gap > 0, ex: 'h5', big: -0.07, days: 5 },
    s5earn: { name: '上方修正＋上向き・5日保有', f: (t) => t.kind === 'earn_up' && t.f.ma25 > 0, ex: 'h5', big: -0.07, days: 5 },
  };
  const stats = (A, ex, big) => {
    const r = A.map((t) => t.out[ex].ret);
    if (!r.length) return { n: 0 };
    return { n: r.length, lossPct: p2(r.filter((x) => x < 0).length / r.length), bigLossPct: p2(r.filter((x) => x <= big).length / r.length), avgPct: p2(avgOf(r)), medPct: p2(medOf(r)), sumPct: p2(r.reduce((s, x) => s + x, 0)) };
  };
  // その日の値動きの形（買った日の 寄り→高値／安値／引け）と、持っている間の市場全体の動き
  const shape = (A, days) => {
    if (!A.length) return null;
    const hi = [], lo = [], cl = [], mk = [], ex = [], d1 = [], rest = [];
    for (const t of A) {
      const o = at(O, t.i, t.e); if (!(o > 0)) continue;
      hi.push(at(H, t.i, t.e) / o - 1); lo.push(at(L, t.i, t.e) / o - 1); cl.push(at(C, t.i, t.e) / o - 1);
      const k = t.e + days - 1; if (k >= D) continue;
      const m = MKTI[k] / MKTI[t.e - 1] - 1; // 前日の引け→売る日の引けの市場全体
      const own = at(C, t.i, k) / o - 1;
      mk.push(m); ex.push(own - m);
      if (days > 1 && at(C, t.i, k) > 0) { d1.push(at(C, t.i, t.e) / o - 1); rest.push(at(C, t.i, k) / at(C, t.i, t.e) - 1); }
    }
    return { openToHighPct: p2(avgOf(hi)), openToLowPct: p2(avgOf(lo)), openToClosePct: p2(avgOf(cl)), mktDuringPct: p2(avgOf(mk)), vsMktPct: p2(avgOf(ex)), mktDownShare: p2(mk.filter((x) => x <= -0.02).length / Math.max(1, mk.length)),
      ...(days > 1 ? { day1Pct: p2(avgOf(d1)), day2toEndPct: p2(avgOf(rest)) } : {}) };
  };
  const out = { strategies: {} };
  for (const [sk, st] of Object.entries(STR)) {
    const A = T.filter((t) => st.f(t) && t.out[st.ex] && Number.isFinite(t.out[st.ex].ret));
    const tr = A.filter((t) => t.half === 'train'), te = A.filter((t) => t.half === 'test');
    const base = { train: stats(tr, st.ex, st.big), test: stats(te, st.ex, st.big) };
    // 負けた取引・大負けの中身
    const losers = { train: shape(tr.filter((t) => t.out[st.ex].ret <= st.big), st.days), test: shape(te.filter((t) => t.out[st.ex].ret <= st.big), st.days) };
    const winners = { train: shape(tr.filter((t) => t.out[st.ex].ret > 0), st.days), test: shape(te.filter((t) => t.out[st.ex].ret > 0), st.days) };
    const feats = {}, danger = [];
    const add = (fk, label, flt, lo, hi) => {
      const a = tr.filter(flt), b = te.filter(flt);
      if (a.length < 40 || b.length < 20) return;
      const v = { label, lo: lo ?? null, hi: hi ?? null, train: stats(a, st.ex, st.big), test: stats(b, st.ex, st.big), shapeTrain: shape(a, st.days), shapeTest: shape(b, st.days) };
      (feats[fk] ??= []).push(v);
      const worse = (h) => v[h].lossPct >= base[h].lossPct + 5 && v[h].bigLossPct >= base[h].bigLossPct * 1.3 && v[h].avgPct <= base[h].avgPct - (st.days === 1 ? 0.2 : 0.4);
      if (worse('train') && worse('test')) danger.push({ f: fk, name: NAMES[fk] ?? fk, label, lo: v.lo, hi: v.hi, flt, train: v.train, test: v.test, shapeTest: v.shapeTest });
    };
    for (const fk of NUM) {
      const vals = tr.map((t) => t.f[fk]).filter(Number.isFinite).sort((x, y) => x - y);
      if (vals.length < 200) continue;
      const cuts = [0.2, 0.4, 0.6, 0.8].map((q) => vals[Math.floor(vals.length * q)]).filter((v, k, a) => a.indexOf(v) === k);
      const bin = (x) => { let b = 0; while (b < cuts.length && x > cuts[b]) b++; return b; };
      for (let b = 0; b <= cuts.length; b++) {
        const lo = b === 0 ? vals[0] : cuts[b - 1], hi = b === cuts.length ? vals.at(-1) : cuts[b];
        add(fk, `第${b + 1}区分（${b === 0 ? '一番低い' : b === cuts.length ? '一番高い' : '中'}）`, (t) => Number.isFinite(t.f[fk]) && bin(t.f[fk]) === b, Math.round(lo * 10000) / 10000, Math.round(hi * 10000) / 10000);
      }
    }
    for (const fk of CAT) for (const v of [...new Set(tr.map((t) => t.f[fk]).filter((x) => x != null))].sort()) add(fk, String(v), (t) => t.f[fk] === v);
    danger.sort((x, y) => (y.test.bigLossPct - base.test.bigLossPct) + (y.train.bigLossPct - base.train.bigLossPct) - (x.test.bigLossPct - base.test.bigLossPct) - (x.train.bigLossPct - base.train.bigLossPct));
    // 危ない場面を重ねたら（2つ以上に当てはまる）、どれか1つでも当てはまったら見送る、の成績
    const hitN = (t) => danger.reduce((s, d) => s + (d.flt(t) ? 1 : 0), 0);
    const skipAny = { train: stats(tr.filter((t) => hitN(t) === 0), st.ex, st.big), test: stats(te.filter((t) => hitN(t) === 0), st.ex, st.big), skippedTrain: stats(tr.filter((t) => hitN(t) > 0), st.ex, st.big), skippedTest: stats(te.filter((t) => hitN(t) > 0), st.ex, st.big) };
    const byHits = {};
    for (const h of [0, 1, 2, 3]) byHits[h === 3 ? '3以上' : String(h)] = { train: stats(tr.filter((t) => (h === 3 ? hitN(t) >= 3 : hitN(t) === h)), st.ex, st.big), test: stats(te.filter((t) => (h === 3 ? hitN(t) >= 3 : hitN(t) === h)), st.ex, st.big) };
    // 危ない場面どうしの組み合わせ（両方に当てはまる時）
    const pairs = [];
    for (let a = 0; a < danger.length; a++) for (let b = a + 1; b < danger.length; b++) {
      if (danger[a].f === danger[b].f) continue;
      const f2 = (t) => danger[a].flt(t) && danger[b].flt(t);
      const x = tr.filter(f2), y = te.filter(f2);
      if (x.length < 20 || y.length < 10) continue;
      pairs.push({ a: danger[a].name + '：' + danger[a].label, b: danger[b].name + '：' + danger[b].label, train: stats(x, st.ex, st.big), test: stats(y, st.ex, st.big) });
    }
    pairs.sort((x, y) => Math.min(y.train.bigLossPct, y.test.bigLossPct) - Math.min(x.train.bigLossPct, x.test.bigLossPct));
    // 2026-12-14 オーナーの依頼：負けやすい場面1〜4（利回り低い・値動き荒い・寄りが弱い・寄りが上げ過ぎ）を見送ったら。区切りは前半の5分位
    const qcut = (fk, q) => { const v = tr.map((t) => t.f[fk]).filter(Number.isFinite).sort((x, y) => x - y); return v.length >= 200 ? v[Math.floor(v.length * q)] : NaN; };
    const cYield = qcut('yield', 0.2), cAtr = qcut('atr', 0.8), cGap = qcut('gap', 0.2), cGvr = qcut('gapVsReact', 0.8);
    const C4 = {
      c1: { name: '1 利回りが低い', f: (t) => t.f.yield <= cYield },
      c2: { name: '2 値動きが荒い', f: (t) => t.f.atr > cAtr },
      c3: { name: '3 寄りが弱い', f: (t) => t.f.gap <= cGap },
      c4: { name: '4 寄りが発表日より上げ過ぎ', f: (t) => t.f.gapVsReact > cGvr },
    };
    const combos = [['c1'], ['c2'], ['c3'], ['c4'], ['c1', 'c3'], ['c1', 'c3', 'c4'], ['c1', 'c2', 'c3', 'c4']];
    const skipSim = { cuts: { yieldMaxPct: p2(cYield), atrMinPct: p2(cAtr), gapMaxPct: p2(cGap), gapVsReactMinPct: p2(cGvr) }, base, rows: [] };
    for (const cb of combos) {
      const hit = (t) => cb.some((k) => C4[k].f(t));
      const row = { skip: cb.map((k) => C4[k].name).join('・'), kept: { train: stats(tr.filter((t) => !hit(t)), st.ex, st.big), test: stats(te.filter((t) => !hit(t)), st.ex, st.big) },
        skipped: { train: stats(tr.filter(hit), st.ex, st.big), test: stats(te.filter(hit), st.ex, st.big) } };
      // 見送った取引のうち、勝っていた取引の数（失う勝ち）と大負けの数（避けた大負け）
      for (const h of ['train', 'test']) {
        const S = (h === 'train' ? tr : te).filter(hit).map((t) => t.out[st.ex].ret);
        row.skipped[h].wins = S.filter((x) => x > 0).length; row.skipped[h].bigLosses = S.filter((x) => x <= st.big).length;
        row.skipped[h].winSumPct = p2(S.filter((x) => x > 0).reduce((a, x) => a + x, 0)); row.skipped[h].lossSumPct = p2(S.filter((x) => x < 0).reduce((a, x) => a + x, 0));
      }
      // 年ごと（見送り後と基準）
      row.byYear = {};
      for (const y of [...new Set(A.map((t) => t.year))].sort()) { const Y = A.filter((t) => t.year === y); row.byYear[y] = { base: stats(Y, st.ex, st.big), kept: stats(Y.filter((t) => !hit(t)), st.ex, st.big) }; }
      skipSim.rows.push(row);
    }
    out.strategies[sk] = { name: st.name, bigLossLine: p2(st.big), base, losers, winners, danger: danger.map(({ flt, ...d }) => d), skipAny, byHits, pairs: pairs.slice(0, 15), features: feats, skipSim };
  }
  fs.writeFileSync(path.join(OUT, 'failmap-jp.json'), JSON.stringify({ generatedAt: new Date().toISOString(), periods: result.periods, vixDays: VX.size,
    note: '今のルールの負けを、買う時点で分かる条件で分けた。区切りは前半の5分位。危ない場面＝前半・後半とも、負けの割合が全体+5ポイント以上・大負け（デイトレ-3%以下、5日-7%以下）の割合が全体の1.3倍以上・平均が全体より低い（デイトレ0.2%、5日0.4%）。shape：寄り→高値・安値・引けの平均、mktDuringPct＝持っている間の市場全体、vsMktPct＝市場全体との差、mktDownShare＝持っている間に市場全体が-2%以下だった割合、day1Pct＝買った日の寄り→引け、day2toEndPct＝買った日の引け→売る日の引け。滑り0.1%込みの損益。',
    names: NAMES, ...out }, null, 1));
  status.failmap = Object.fromEntries(Object.entries(out.strategies).map(([k, v]) => [k, v.danger.length]));
} catch (e) { status.failmapError = String(e.stack ?? e.message).slice(0, 300); }
// ---------- スイングの見直し（2026-12-18〜、オーナー「スイングを見直して」「情報戦だと思う」） ----------
// 11/13〜16に買ったスイングが市場全体の急落と重なって全敗した。買う前に分かる情報（日本の市場全体の流れ・米国株・VIX・米金利・為替・
// このやり方の直近の成績）で「買う／見送る」を決めたら、過去5年でどうだったかを前半・後半で確かめる。売り方は今のルール（5日目の引け）のまま。
// 公開は集計値・市場全体の数字・直近の取引の損益率だけ（個別銘柄の値段は出さない）。reports-out/swingrules-jp.json
try {
  const fred = async (id) => {
    const m = new Map();
    try {
      const res = await fetch(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}`, { headers: { 'User-Agent': 'kabunavi-research' }, signal: AbortSignal.timeout(30000) });
      for (const l of (await res.text()).trim().split('\n').slice(1)) { const [dt, v] = l.split(','); if (/^\d{4}-\d{2}-\d{2}$/.test(dt) && v !== '' && v !== '.' && Number.isFinite(+v)) m.set(dt, +v); /* 休場日は空欄（0 にしない） */ }
    } catch (e) { status['swingFred_' + id] = e.name; }
    return m;
  };
  const S = { vix: await fred('VIXCLS'), y10: await fred('DGS10'), jpy: await fred('DEXJPUS'), ndx: await fred('NASDAQCOM') };
  const keysOf = Object.fromEntries(Object.entries(S).map(([k, m]) => [k, [...m.keys()].sort()]));
  // jpDate の朝までに分かる値（jpDate より前の最後の日）。back＝そこから何営業日前
  const before = (k, jpDate, back = 0) => { const ks = keysOf[k]; let lo = 0, hi = ks.length; while (lo < hi) { const m = (lo + hi) >> 1; if (ks[m] < jpDate) lo = m + 1; else hi = m; } const j = lo - 1 - back; return j >= 0 ? S[k].get(ks[j]) : NaN; };
  // 米国株（S&P500）の指数：日々の上げ下げを積み上げる
  const usIdx = new Map(); { let v = 1; for (const dt of usDates) { v *= 1 + US.get(dt); usIdx.set(dt, v); } }
  const usAt = (jpDate, back = 0) => { let lo = 0, hi = usDates.length; while (lo < hi) { const m = (lo + hi) >> 1; if (usDates[m] < jpDate) lo = m + 1; else hi = m; } const j = lo - 1 - back; return j >= 0 ? usIdx.get(usDates[j]) : NaN; };
  const usMA = (jpDate, n) => { let s = 0; for (let b = 0; b < n; b++) { const v = usAt(jpDate, b); if (!Number.isFinite(v)) return NaN; s += v; } return s / n; };
  const HOLD = 5;
  const GROUPS = {
    div: { name: '増配（5日）', f: (t) => t.kind === 'div_up' },
    div_gap: { name: '増配＋朝高（5日）', f: (t) => t.kind === 'div_up' && t.f.gap > 0 },
    earn: { name: '上方修正＋上向き（5日）', f: (t) => t.kind === 'earn_up' && t.f.ma25 > 0 },
    earn_gap: { name: '上方修正＋上向き＋朝高（5日）', f: (t) => t.kind === 'earn_up' && t.f.ma25 > 0 && t.f.gap > 0 },
  };
  // 買う日の朝までに分かる情報（市場全体はシグナル日 d の引けまで、米国・VIX・金利・為替は前夜まで）
  const ctx = (d, e) => {
    const jd = dates[e];
    const vix = before('vix', jd), vix5 = before('vix', jd, 5);
    const y10 = before('y10', jd), y10m1 = before('y10', jd, 21), y10m3 = before('y10', jd, 63);
    const jpy = before('jpy', jd), jpy20 = before('jpy', jd, 20);
    const ndx = before('ndx', jd), ndx5 = before('ndx', jd, 5);
    const us = usAt(jd), us5 = usAt(jd, 5);
    let usDown = 0; for (let b = 0; b < 10; b++) { const a = usAt(jd, b), p = usAt(jd, b + 1); if (a < p) usDown++; else break; }
    return {
      mkt1: MKT[d], mkt5: MKTI[d] / MKTI[d - 5] - 1, mkt20: MKTI[d] / MKTI[d - 20] - 1, mktTrend: MKTI[d] / mktMA(d, 25) - 1,
      vix, vixChg5: vix / vix5 - 1, y10, y10Chg1m: y10 - y10m1, y10Chg3m: y10 - y10m3, jpy20: jpy / jpy20 - 1,
      ndx5: ndx / ndx5 - 1, us5: us / us5 - 1, us200: us / usMA(jd, 200) - 1, usDown,
    };
  };
  // 取引（5日目の引けまで持てたもの）
  const P = [];
  for (const t of T) {
    if (!t.out.h5 || t.e + HOLD - 1 >= D) continue;
    t.cx = ctx(t.d, t.e);
    t.mktHold = MKTI[t.e + HOLD - 1] / MKTI[t.e - 1] - 1; // 持っている間の市場全体（前日の引け→売る日の引け）
    P.push(t);
  }
  // このやり方の直近の成績（シグナル日 d の引けまでに売り終わった取引の損益率の平均）
  const recentOf = new Map();
  for (const [gk, g] of Object.entries(GROUPS)) {
    const A = P.filter(g.f).slice().sort((a, b) => a.e - b.e);
    const doneBy = A.map((t) => ({ x: t.e + HOLD - 1, r: t.out.h5.ret })).sort((a, b) => a.x - b.x);
    let j = 0; const done = [];
    for (const t of A.slice().sort((a, b) => a.d - b.d)) {
      while (j < doneBy.length && doneBy[j].x <= t.d) done.push(doneBy[j++].r);
      const last = (n) => (done.length >= n ? done.slice(-n).reduce((s, x) => s + x, 0) / n : NaN);
      recentOf.set(gk + '|' + t.i + '|' + t.e, { r10: last(10), r20: last(20), r50: last(50) });
    }
  }
  // 2026-12-27〜 仮想売買の試験中 swing_earn_stopc 用：最新の日までに売り終わった取引の直近20件の平均（paper.mjs が次の回に読む）
  {
    const groups = {};
    for (const [gk, g] of Object.entries(GROUPS)) {
      const rs = P.filter(g.f).map((t) => ({ x: t.e + HOLD - 1, r: t.out.h5.ret })).filter((t) => t.x <= D - 1 && Number.isFinite(t.r)).sort((a, b) => a.x - b.x).map((t) => t.r);
      groups[gk] = { n: rs.length, r20: rs.length >= 20 ? rs.slice(-20).reduce((s, x) => s + x, 0) / 20 : null };
    }
    fs.mkdirSync(path.join(DATA, 'paper'), { recursive: true });
    fs.writeFileSync(path.join(DATA, 'paper', 'recent-swing.json'), JSON.stringify({ asOf: dates[D - 1], groups }));
  }
  // 買う条件（true＝買う）。今のルールは all
  const F = {
    all: { name: '今のルール（全部買う）', f: () => true },
    dip1: { name: '日本の市場全体が直前5日で-1%以下の時だけ買う', f: (c) => c.mkt5 <= -0.01 },
    dip0: { name: '日本の市場全体が直前5日でマイナスの時だけ買う', f: (c) => c.mkt5 < 0 },
    dip2: { name: '日本の市場全体が直前5日で-2%以下の時だけ買う', f: (c) => c.mkt5 <= -0.02 },
    noHot5: { name: '日本の市場全体が直前5日で+1.5%以上なら見送る', f: (c) => c.mkt5 < 0.015 },
    noHot25: { name: '日本の市場全体が25日平均より+2%以上上なら見送る（過熱）', f: (c) => c.mktTrend < 0.02 },
    noHot20: { name: '日本の市場全体が直前20日で+5%以上なら見送る', f: (c) => c.mkt20 < 0.05 },
    above25: { name: '日本の市場全体が25日平均より上の時だけ買う（2026-11 不採用の確認）', f: (c) => c.mktTrend > 0 },
    noDrop1: { name: '前日に日本の市場全体が-1.5%以下なら見送る（不採用の確認）', f: (c) => c.mkt1 > -0.015 },
    vix25: { name: 'VIXが25以上なら見送る', f: (c) => !(c.vix >= 25) },
    vixUp: { name: 'VIXが5日で+20%以上上がっていたら見送る', f: (c) => !(c.vixChg5 >= 0.2) },
    us5: { name: '米国株（S&P500）が直前5日で-2%以下なら見送る', f: (c) => !(c.us5 <= -0.02) },
    usDown3: { name: '米国株が3日以上続落中なら見送る', f: (c) => !(c.usDown >= 3) },
    us200: { name: '米国株が200日平均より下なら見送る', f: (c) => !(c.us200 < 0) },
    ndx5: { name: 'ナスダックが直前5日で-3%以下なら見送る', f: (c) => !(c.ndx5 <= -0.03) },
    y10m1: { name: '米10年金利が1か月で+0.25%以上上がっていたら見送る', f: (c) => !(c.y10Chg1m >= 0.25) },
    y10m3: { name: '米10年金利が3か月で+0.5%以上上がっていたら見送る', f: (c) => !(c.y10Chg3m >= 0.5) },
    yen3: { name: '円が20日で3%以上高くなっていたら見送る', f: (c) => !(c.jpy20 <= -0.03) },
    usRisk: { name: '米国の不安（VIX5日+20%以上・S&P500の5日-2%以下・米10年金利1か月+0.25%以上のどれか）なら見送る', f: (c) => !(c.vixChg5 >= 0.2 || c.us5 <= -0.02 || c.y10Chg1m >= 0.25) },
    rec10: { name: 'このやり方の直近10件の平均がマイナスなら見送る', f: (c, rc) => !(rc.r10 < 0) },
    rec20: { name: 'このやり方の直近20件の平均がマイナスなら見送る', f: (c, rc) => !(rc.r20 < 0) },
    dip1orRec: { name: '市場全体が直前5日で-1%以下、または直近20件の平均がプラスの時だけ買う', f: (c, rc) => c.mkt5 <= -0.01 || rc.r20 >= 0 },
  };
  const p2 = (x) => (Number.isFinite(x) ? Math.round(x * 10000) / 100 : null);
  const avgOf = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);
  const medOf = (a) => { if (!a.length) return NaN; const b = a.slice().sort((x, y) => x - y); const m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
  const st = (A) => {
    const r = A.map((t) => t.out.h5.ret); if (!r.length) return { n: 0 };
    const s = r.slice().sort((a, b) => b - a); const top = Math.max(1, Math.round(r.length * 0.05));
    return { n: r.length, avgPct: p2(avgOf(r)), medPct: p2(medOf(r)), winPct: p2(r.filter((x) => x > 0).length / r.length), bigLossPct: p2(r.filter((x) => x <= -0.07).length / r.length),
      avgNoTop5Pct: p2(avgOf(s.slice(top))), mktHoldPct: p2(avgOf(A.map((t) => t.mktHold))), vsMktPct: p2(avgOf(A.map((t) => t.out.h5.ret - t.mktHold))) };
  };
  const simOf = (A, fromD, toD) => {
    const m = new Map();
    for (const t of A) { if (!m.has(t.d)) m.set(t.d, []); m.get(t.d).push({ i: t.i, ret: t.out.h5.ret, days: HOLD, score: t.score ?? 0 }); }
    for (const a of m.values()) a.sort((x, y) => y.score - x.score);
    return sim(m, fromD, toD, { capital: 1_000_000, maxN: 10 });
  };
  const recentFrom = dates.findIndex((x) => x >= '2026-11-01');
  const out = { groups: {}, beatsBothHalves: [] };
  for (const [gk, g] of Object.entries(GROUPS)) {
    const A = P.filter(g.f);
    const res = {};
    for (const [fk, fl] of Object.entries(F)) {
      const keep = (t) => fl.f(t.cx, recentOf.get(gk + '|' + t.i + '|' + t.e) ?? {});
      const K = A.filter(keep), Sk = A.filter((t) => !keep(t));
      const byYear = {};
      for (const y of [...new Set(A.map((t) => t.year))].sort()) { const Y = K.filter((t) => t.year === y); byYear[y] = { n: Y.length, avgPct: p2(avgOf(Y.map((t) => t.out.h5.ret))) }; }
      res[fk] = {
        train: st(K.filter((t) => t.half === 'train')), test: st(K.filter((t) => t.half === 'test')),
        skippedTrain: st(Sk.filter((t) => t.half === 'train')), skippedTest: st(Sk.filter((t) => t.half === 'test')),
        simTrain: simOf(K, 30, split - 1), simTest: simOf(K, split, D - 1), byYear,
        recent: recentFrom >= 0 ? st(K.filter((t) => t.e >= recentFrom)) : null,
      };
    }
    out.groups[gk] = { name: g.name, results: res };
    const b = res.all;
    for (const [fk, v] of Object.entries(res)) {
      if (fk === 'all' || !v.test.n || !v.train.n) continue;
      const dTr = v.train.avgPct - b.train.avgPct, dTe = v.test.avgPct - b.test.avgPct;
      if (dTr >= 0.1 && dTe >= 0.1 && v.test.n >= 100) out.beatsBothHalves.push({ group: gk, filter: fk, name: F[fk].name, diffTrainPct: p2(dTr / 100), diffTestPct: p2(dTe / 100), keptTest: v.test.n, allTest: b.test.n,
        simTrain: v.simTrain.returnPct, simTest: v.simTest.returnPct, baseSimTrain: b.simTrain.returnPct, baseSimTest: b.simTest.returnPct, ddTest: v.simTest.maxDDPct, baseDdTest: b.simTest.maxDDPct });
    }
    // 直近（2026-11-01〜に買った分）：どの条件なら見送っていたか
    if (recentFrom >= 0) out.groups[gk].recentTrades = A.filter((t) => t.e >= recentFrom).map((t) => ({ code: codes[t.i].slice(0, 4), entry: dates[t.e], retPct: p2(t.out.h5.ret), mktHoldPct: p2(t.mktHold),
      skippedBy: Object.keys(F).filter((fk) => fk !== 'all' && !F[fk].f(t.cx, recentOf.get(gk + '|' + t.i + '|' + t.e) ?? {})) }));
  }
  out.beatsBothHalves.sort((a, b) => Math.min(b.diffTrainPct, b.diffTestPct) - Math.min(a.diffTrainPct, a.diffTestPct));
  // ---- 金額の配分（2026-12-18〜、オーナー「それも検証して」）：dip1 の日だけ1銘柄に入れる金額を増やして、空くお金を減らす形 ----
  // 1銘柄の割合 frac・最大銘柄数 maxN。全部買う日にも小さく買う形（今は10%、dip の日は20%）も比べる。
  // 失敗を無くす方針なので、最大の減り・1回の取引で資産の何%を失ったか・同じ時期に持つ銘柄の偏り・大勝ちを除いた時も出す。
  {
    const SIZING = [
      { key: 'all_10x10', name: '今のルール：全部買う・1銘柄10%・10銘柄まで', filter: 'all', frac: () => 0.1, maxN: 10 },
      { key: 'dip_10x10', name: '下げた後だけ・1銘柄10%・10銘柄まで（いま試験中の形）', filter: 'dip1', frac: () => 0.1, maxN: 10 },
      { key: 'dip_15x6', name: '下げた後だけ・1銘柄15%・6銘柄まで', filter: 'dip1', frac: () => 0.15, maxN: 6 },
      { key: 'dip_20x5', name: '下げた後だけ・1銘柄20%・5銘柄まで', filter: 'dip1', frac: () => 0.2, maxN: 5 },
      { key: 'dip_25x4', name: '下げた後だけ・1銘柄25%・4銘柄まで', filter: 'dip1', frac: () => 0.25, maxN: 4 },
      { key: 'dip_33x3', name: '下げた後だけ・1銘柄33%・3銘柄まで', filter: 'dip1', frac: () => 1 / 3, maxN: 3 },
      { key: 'dip_50x2', name: '下げた後だけ・1銘柄50%・2銘柄まで', filter: 'dip1', frac: () => 0.5, maxN: 2 },
      { key: 'mix_5_20', name: '全部買うが、ふだんは1銘柄5%・下げた後は20%（10銘柄まで）', filter: 'all', frac: (t) => (t.cx.mkt5 <= -0.01 ? 0.2 : 0.05), maxN: 10 },
      { key: 'mix_10_20', name: '全部買うが、ふだんは1銘柄10%・下げた後は20%（10銘柄まで）', filter: 'all', frac: (t) => (t.cx.mkt5 <= -0.01 ? 0.2 : 0.1), maxN: 10 },
    ];
    // 資金の動き。zero＝返す損益率を0にする取引（大勝ちを除いた時の確認用）
    const simW = (A, fromD, toD, sz, zero) => {
      const byDay = new Map();
      for (const t of A) { if (t.d + 1 < fromD || t.d + 1 > toD) continue; if (!byDay.has(t.d)) byDay.set(t.d, []); byDay.get(t.d).push(t); }
      for (const a of byDay.values()) a.sort((x, y) => (y.score ?? 0) - (x.score ?? 0));
      let cash = 1_000_000, peak = cash, maxDD = 0, idleSum = 0, days = 0, worstTrade = 0, maxSame = 0;
      const pos = [], taken = [];
      const yearStart = {}; const yearEnd = {};
      for (let d = fromD; d <= toD; d++) {
        for (let k = pos.length - 1; k >= 0; k--) if (pos[k].exitD <= d) { cash += pos[k].size * (1 + pos[k].ret); pos.splice(k, 1); }
        const eq = cash + pos.reduce((a, p) => a + p.size, 0);
        for (const t of byDay.get(d - 1) ?? []) {
          if (pos.length >= sz.maxN) break;
          if (pos.some((p) => p.i === t.i)) continue;
          const size = Math.min(cash, eq * sz.frac(t));
          if (size < eq * sz.frac(t) * 0.5) break;
          const ret = zero?.has(t) ? 0 : t.out.h5.ret;
          cash -= size;
          pos.push({ i: t.i, exitD: d + HOLD, ret, size, entryPx: at(O, t.i, d) * (1 + SLIP) });
          taken.push({ t, pnlEq: (size * ret) / eq, pnl: size * ret });
          worstTrade = Math.min(worstTrade, (size * ret) / eq);
        }
        const inv = pos.reduce((a, p) => { const c = at(C, p.i, d); return a + (c > 0 ? p.size * (c * (1 - SLIP)) / p.entryPx : p.size); }, 0);
        const m = cash + inv;
        // 同じ日に買った銘柄が資産に占める割合の最大（同じ時期にまとめて持つ偏り）
        const byEntry = {}; for (const p of pos) byEntry[p.exitD] = (byEntry[p.exitD] ?? 0) + p.size; for (const v of Object.values(byEntry)) maxSame = Math.max(maxSame, v / m);
        peak = Math.max(peak, m); maxDD = Math.max(maxDD, 1 - m / peak);
        idleSum += cash / m; days++;
        const y = dates[d].slice(0, 4); yearStart[y] ??= m; yearEnd[y] = m;
      }
      for (const p of pos) cash += p.size * (1 + p.ret);
      const pnls = taken.map((x) => x.pnl).sort((a, b) => b - a), tot = pnls.reduce((a, b) => a + b, 0);
      return { returnPct: p2(cash / 1_000_000 - 1), maxDDPct: p2(maxDD), trades: taken.length, idlePct: p2(idleSum / Math.max(1, days)), worstTradeEqPct: p2(worstTrade),
        top5SharePct: tot > 0 ? p2(pnls.slice(0, 5).reduce((a, b) => a + b, 0) / tot) : null, maxSameEntryPct: p2(maxSame),
        byYearPct: Object.fromEntries(Object.keys(yearStart).map((y) => [y, p2(yearEnd[y] / yearStart[y] - 1)])), taken };
    };
    const sizing = {};
    for (const gk of ['div', 'div_gap', 'earn']) {
      const A = P.filter(GROUPS[gk].f);
      const keepOf = (fk) => (t) => F[fk].f(t.cx, recentOf.get(gk + '|' + t.i + '|' + t.e) ?? {});
      const G = (sizing[gk] = {});
      for (const sz of SIZING) {
        const K = A.filter(keepOf(sz.filter));
        const row = { name: sz.name };
        for (const [h, fromD, toD] of [['train', 30, split - 1], ['test', split, D - 1]]) {
          const r = simW(K, fromD, toD, sz);
          // 大勝ちを除いた時：その期間に実際に買った取引のうち、損益率の上位5%を0にしてやり直す
          const top = r.taken.map((x) => x.t).sort((a, b) => b.out.h5.ret - a.out.h5.ret).slice(0, Math.max(1, Math.round(r.taken.length * 0.05)));
          const r2 = simW(K, fromD, toD, sz, new Set(top));
          const { taken, ...rest } = r;
          row[h] = { ...rest, noTopReturnPct: r2.returnPct, noTopMaxDDPct: r2.maxDDPct };
        }
        // 直近（2026-11-01〜）
        if (recentFrom >= 0) { const { taken, ...rest } = simW(K, recentFrom, D - 1, sz); row.recent = rest; }
        G[sz.key] = row;
      }
    }
    out.sizing = sizing;
  }
  // ---- 売り方（2026-12-18〜、オーナー「勝ちを大きく、負けを小さく」）：損切りの位置と、勝っている時は5日で切らずに伸ばす形 ----
  // 判断は引けの値段で、売るのは次の朝の寄り（損切り・伸ばした後の手じまいとも）。平均の勝ち・平均の負け・その比（勝ち÷負け）を出す。
  {
    const EX = {
      h5: { name: '今のルール：5日目の引けで売る' },
      stop5: { name: '買値から-5%で引けたら次の朝に売る（それ以外は5日目）', stop: 0.05 },
      stop7: { name: '買値から-7%で引けたら次の朝に売る', stop: 0.07 },
      stop10: { name: '買値から-10%で引けたら次の朝に売る', stop: 0.1 },
      h10: { name: '10日目の引けで売る', max: 10, plain: true },
      run10: { name: '5日目にプラスなら持ち続け、最高値（引け）から-5%で売る（最長10日）', run: 0, trail: 0.05, max: 10 },
      run20: { name: '5日目にプラスなら持ち続け、最高値（引け）から-5%で売る（最長20日）', run: 0, trail: 0.05, max: 20 },
      run20t8: { name: '5日目にプラスなら持ち続け、最高値（引け）から-8%で売る（最長20日）', run: 0, trail: 0.08, max: 20 },
      run20p5: { name: '5日目に+5%以上なら持ち続け、最高値から-5%で売る（最長20日）', run: 0.05, trail: 0.05, max: 20 },
      stop7run20: { name: '-7%で損切り＋5日目にプラスなら最高値から-5%で売る（最長20日）', stop: 0.07, run: 0, trail: 0.05, max: 20 },
      // 2026-12-20 週次研究：損切りを「この形が最近効いていない時だけ」使う（直近の成績は買う前に分かる＝シグナル日の引けまでに売り終わった取引）
      stop7_r20neg: { name: '直近20件の平均がマイナスの時だけ-7%で損切り（それ以外は5日目）', stop: 0.07, when: (rc) => rc.r20 < 0 },
      stop7_r50neg: { name: '直近50件の平均がマイナスの時だけ-7%で損切り（それ以外は5日目）', stop: 0.07, when: (rc) => rc.r50 < 0 },
      stop5_r20neg: { name: '直近20件の平均がマイナスの時だけ-5%で損切り（それ以外は5日目）', stop: 0.05, when: (rc) => rc.r20 < 0 },
      stop7_r20pos: { name: '（比べる用）直近20件の平均がプラスの時だけ-7%で損切り', stop: 0.07, when: (rc) => rc.r20 >= 0 },
    };
    const exitOf = (t, ex) => {
      const { i, e } = t; const entry = at(O, i, e) * (1 + SLIP); const sell = (px) => (px * (1 - SLIP)) / entry - 1;
      const max = ex.max ?? HOLD; if (e + max >= D) return null;
      for (let k = e; k < e + max; k++) if (!(at(C, i, k) > 0 && at(O, i, k + 1) > 0)) return null;
      let hi = 0;
      for (let k = e; k < e + max; k++) {
        const c = at(C, i, k); hi = Math.max(hi, c); const day = k - e + 1;
        if (ex.plain) { if (day === max) return { ret: sell(c), days: day }; continue; }
        if (ex.stop && day < max && c / entry - 1 <= -ex.stop) return { ret: sell(at(O, i, k + 1)), days: day + 1 };
        if (day === HOLD) { if (!(ex.run != null && sell(c) > ex.run)) return { ret: sell(c), days: day }; }
        if (day > HOLD) { if (c / hi - 1 <= -ex.trail) return { ret: sell(at(O, i, k + 1)), days: day + 1 }; if (day === max) return { ret: sell(c), days: day }; }
        if (day === max) return { ret: sell(c), days: day };
      }
      return null;
    };
    const wl = (rs) => {
      if (!rs.length) return { n: 0 };
      const w = rs.filter((x) => x > 0), l = rs.filter((x) => x <= 0);
      const aw = avgOf(w), al = avgOf(l);
      return { n: rs.length, avgPct: p2(avgOf(rs)), winPct: p2(w.length / rs.length), avgWinPct: p2(aw), avgLossPct: p2(al), payoff: Number.isFinite(aw / -al) ? Math.round((aw / -al) * 100) / 100 : null,
        bigLossPct: p2(rs.filter((x) => x <= -0.07).length / rs.length), worstPct: p2(Math.min(...rs)) };
    };
    const exits = {};
    for (const gk of ['div', 'div_gap', 'earn']) {
      const A0 = P.filter(GROUPS[gk].f);
      for (const fk of ['all', 'dip1']) {
        const A = A0.filter((t) => F[fk].f(t.cx, recentOf.get(gk + '|' + t.i + '|' + t.e) ?? {}));
        const G = ((exits[gk] ??= {})[fk] = {});
        for (const [xk, ex] of Object.entries(EX)) {
          const R = A.map((t) => ({ t, x: exitOf(t, ex.when && !ex.when(recentOf.get(gk + '|' + t.i + '|' + t.e) ?? {}) ? EX.h5 : ex) })).filter((r) => r.x);
          const row = { name: ex.name };
          for (const h of ['train', 'test']) {
            const S = R.filter((r) => r.t.half === h);
            const rs = S.map((r) => r.x.ret), srt = rs.slice().sort((x, y) => y - x), cut = Math.ceil(srt.length * 0.05);
            const mk = S.map((r) => MKTI[r.t.e + r.x.days - 1] / MKTI[r.t.e - 1] - 1);
            row[h] = { ...wl(rs), avgDays: Math.round(avgOf(S.map((r) => r.x.days)) * 10) / 10,
              medPct: p2(medOf(rs)), noTop5Pct: p2(avgOf(srt.slice(cut))), mktPct: p2(avgOf(mk)), vsMktPct: p2(avgOf(rs) - avgOf(mk)),
              perDayPct: Math.round((avgOf(rs) / avgOf(S.map((r) => r.x.days))) * 100000) / 1000 };
          }
          // 資金：1銘柄10%・10銘柄まで、と 20%・5銘柄まで
          for (const [sk, frac, maxN] of [['sim10x10', 0.1, 10], ['sim20x5', 0.2, 5]]) {
            for (const [h, fromD, toD] of [['train', 30, split - 1], ['test', split, D - 1]]) {
              const m = new Map();
              for (const r of R) { if (r.t.d + 1 < fromD || r.t.d + 1 > toD) continue; if (!m.has(r.t.d)) m.set(r.t.d, []); m.get(r.t.d).push({ i: r.t.i, ret: r.x.ret, days: r.x.days, score: r.t.score ?? 0 }); }
              for (const a of m.values()) a.sort((x, y) => y.score - x.score);
              const s = sim(m, fromD, toD, { capital: 1_000_000, maxN });
              row[sk + '_' + h] = { returnPct: s.returnPct, maxDDPct: s.maxDDPct, trades: s.trades };
            }
          }
          if (recentFrom >= 0) row.recent = wl(R.filter((r) => r.t.e >= recentFrom).map((r) => r.x.ret));
          { const by = {}; for (const r of R) (by[dates[r.t.e].slice(0, 4)] ??= []).push(r.x.ret); row.byYearPct = Object.fromEntries(Object.entries(by).map(([y, a]) => [y, p2(avgOf(a))])); }
          G[xk] = row;
        }
      }
    }
    out.exits = exits;
  }
  // 市場の様子（2026-10-27〜12-05）：買う日の朝までに分かった数字
  const market = [];
  for (let e = 30; e < D; e++) if (dates[e] >= '2026-10-27' && dates[e] <= '2026-12-05') { const c = ctx(e - 1, e); market.push({ buyDate: dates[e], ...Object.fromEntries(Object.entries(c).map(([k, v]) => [k, ['vix', 'y10', 'usDown'].includes(k) ? (Number.isFinite(v) ? Math.round(v * 100) / 100 : null) : p2(v)])), mktTodayPct: p2(MKT[e]) }); }
  fs.writeFileSync(path.join(OUT, 'swingrules-jp.json'), JSON.stringify({ generatedAt: new Date().toISOString(), periods: result.periods, trades: P.length,
    sources: Object.fromEntries(Object.entries(S).map(([k, m]) => [k, m.size])), spyDays: US.size, spySource: status.spySource ?? 'Stooq',
    note: '5日保有のスイングで「買う／見送る」の条件。条件は買う日の朝までに分かる情報だけ（日本の市場全体はシグナル日の引けまで、米国・VIX・米10年金利・円ドルは前夜まで）。avgNoTop5Pct＝上位5%の大勝ちを除いた平均、mktHoldPct＝持っている間の市場全体、vsMktPct＝市場全体との差。sim＝100万円・最大10銘柄・各10%（端株可）。滑り0.1%。',
    filters: Object.fromEntries(Object.entries(F).map(([k, v]) => [k, v.name])), market, ...out }, null, 1));
  status.swingrules = { trades: P.length, beats: out.beatsBothHalves.length };
} catch (e) { status.swingrulesError = String(e.stack ?? e.message).slice(0, 300); }
// 仮想売買（scripts/paper.mjs）が使う「効く特徴」の選び方を保存する（前半だけで選んだもの）
try {
  fs.mkdirSync(path.join(DATA, 'paper'), { recursive: true });
  fs.writeFileSync(path.join(DATA, 'paper', 'pro-choice.json'), JSON.stringify({ chosenAt: new Date().toISOString(), trainTo: dates[split - 1], rules: Object.fromEntries(Object.entries(result.scored).map(([k, v]) => [k, v.rules])) }));
} catch (e) { status.choiceWriteError = e.message; }
status.finishedAt = new Date().toISOString();
writeOut(result);
console.log(`pro-jp ok: events div_up=${status.events.div_up} earn_up=${status.events.earn_up} spyDays=${status.spyDays ?? 0}`);
