// 米国株（S&P500構成銘柄）の材料イベント検証。出力は集計値のみ
// 決算発表（SEC 8-K 2.02）の時刻：米東部9:30より前なら当日の始値、それ以降なら翌営業日の始値で買う
// EPS・売上はその四半期の10-Q/10-Kの値（発表時のプレスリリースと同じ数字という前提）
import fs from 'node:fs';
import path from 'node:path';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith('--') ? [...a, [v.slice(2), arr[i + 1]]] : a), [])
);
const DATA = args.data ?? 'data-us';
const OUT = args.out ?? 'reports-out';
const SLIP = 0.001;
fs.mkdirSync(OUT, { recursive: true });
let seed = 777;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);

const spyF = path.join(DATA, 'prices', 'SPY.json');
const uniF = path.join(DATA, 'universe.json');
if (!fs.existsSync(spyF) || !fs.existsSync(uniF)) {
  fs.writeFileSync(path.join(OUT, 'us-backtest.json'), JSON.stringify({ ok: false, reason: 'データ不足' }, null, 2));
  console.log('us: no data');
  process.exit(0);
}
const spy = JSON.parse(fs.readFileSync(spyF, 'utf8'));
const dates = spy.map((r) => r[0]);
const D = dates.length;
const di = new Map(dates.map((d, k) => [d, k]));
const universe = JSON.parse(fs.readFileSync(uniF, 'utf8')).list;

// 価格を共通の日付に並べる
const S = [];
for (const u of universe) {
  const f = path.join(DATA, 'prices', `${u.t}.json`);
  if (!fs.existsSync(f)) continue;
  const rows = JSON.parse(fs.readFileSync(f, 'utf8'));
  if (rows.length < 200) continue;
  const O = new Float64Array(D).fill(NaN), H = O.slice(), L = O.slice(), C = O.slice(), V = O.slice(), DV = new Float64Array(D).fill(0), RC = O.slice();
  for (const [d, o, h, l, c, v, div, , rawC] of rows) {
    const k = di.get(d);
    if (k === undefined) continue;
    O[k] = o; H[k] = h; L[k] = l; C[k] = c; V[k] = v; DV[k] = div || 0; RC[k] = rawC;
  }
  const secF = path.join(DATA, 'sec', `${u.t}.json`);
  const sec = fs.existsSync(secF) ? JSON.parse(fs.readFileSync(secF, 'utf8')) : { earnings: [], eps: [], rev: [] };
  const avF = path.join(DATA, 'av', `${u.t}.json`);
  const av = fs.existsSync(avF) ? JSON.parse(fs.readFileSync(avF, 'utf8')) : null;
  S.push({ ...u, O, H, L, C, V, DV, RC, sec, av });
}
const N = S.length;
const sma = (A, k, n) => { if (k < n - 1) return NaN; let s = 0; for (let j = k - n + 1; j <= k; j++) s += A[j]; return s / n; };
const firstIdxOnOrAfter = (d) => { let lo = 0, hi = D; while (lo < hi) { const m = (lo + hi) >> 1; if (dates[m] >= d) hi = m; else lo = m + 1; } return lo < D ? lo : null; };

// ---------- イベント ----------
// entry = 買う日のインデックス（その日の始値）。sig = その前の営業日（シグナル日）
const EV = { react5: [], react10: [], react5_eps: [], reactneg5: [], eps_up: [], eps_up_rev: [], eps_down: [], earn_all: [], div_up: [], av_all: [], sup5: [], sup10: [], sup5_rev: [], miss5: [] };
function yoy(series, end) {
  // 同じ四半期の1年前（end の 330〜400日前）
  const cur = series.find((x) => x.end === end);
  if (!cur) return null;
  const t = Date.parse(end);
  const prev = series.find((x) => { const g = (t - Date.parse(x.end)) / 864e5; return g >= 330 && g <= 400; });
  if (!prev) return null;
  return { cur: cur.val, prev: prev.val };
}
for (let i = 0; i < N; i++) {
  const s = S[i];
  for (const acc of s.sec.earnings) {
    const day = acc.slice(0, 10), hm = acc.slice(11, 16);
    let entry = firstIdxOnOrAfter(day);
    if (entry == null) continue;
    if (dates[entry] === day && hm >= '09:30') entry++; // 取引時間中・引け後の発表は翌営業日
    if (entry >= D || entry < 30) continue;
    const sig = entry - 1;
    // この発表に対応する四半期：発表日の前120日以内に終わった最新の四半期
    const t = Date.parse(day);
    const q = s.sec.eps.filter((x) => { const g = (t - Date.parse(x.end)) / 864e5; return g >= 0 && g <= 120; }).at(-1);
    EV.earn_all.push({ i, sig, entry, score: rand() });
    // 決算への市場の反応（2026-11-14〜）：発表後はじめての取引日の値動き（前日終値→その日の終値）。
    // 予想データがなくても「市場がサプライズと受け取ったか」が分かる。反応の翌営業日の始値で買う
    const re = s.C[entry] / s.C[entry - 1] - 1;
    const rx = { i, sig: entry, entry: entry + 1, score: re };
    let epsG = null;
    if (q) { const e0 = yoy(s.sec.eps, q.end); if (e0 && e0.prev > 0) epsG = e0.cur / e0.prev - 1; }
    if (entry + 1 < D && Number.isFinite(re)) {
      if (re >= 0.05) EV.react5.push(rx);
      if (re >= 0.1) EV.react10.push(rx);
      if (re >= 0.05 && epsG != null && epsG >= 0.2) EV.react5_eps.push(rx);
      if (re <= -0.05) EV.reactneg5.push({ ...rx, score: -re });
    }
    if (!q) continue;
    const e = yoy(s.sec.eps, q.end);
    if (!e || !(e.prev > 0)) continue;
    const g = e.cur / e.prev - 1;
    const r = yoy(s.sec.rev, q.end);
    const rg = r && r.prev > 0 ? r.cur / r.prev - 1 : null;
    if (g >= 0.2) EV.eps_up.push({ i, sig, entry, score: g });
    if (g >= 0.2 && rg != null && rg >= 0.1) EV.eps_up_rev.push({ i, sig, entry, score: g });
    if (g <= -0.2) EV.eps_down.push({ i, sig, entry, score: -g });
  }
  // Alpha Vantage：アナリスト予想に対するサプライズ。pre-market は当日始値、それ以外（post-market）は翌営業日始値
  // 売上の伸びは SEC の値（同じ四半期）を使う
  for (const q of s.av ?? []) {
    if (!q.rd || q.rd < '2021-01-01' || q.spp == null || !Number.isFinite(q.spp) || !(q.est != null)) continue;
    let entry = firstIdxOnOrAfter(q.rd);
    if (entry == null) continue;
    if (dates[entry] === q.rd && q.time !== 'pre-market') entry++;
    if (entry >= D || entry < 30) continue;
    const ev = { i, sig: entry - 1, entry, score: q.spp / 100 };
    EV.av_all.push({ ...ev, score: rand() });
    const r = q.fde ? yoy(s.sec.rev, s.sec.rev.find((x) => Math.abs(Date.parse(x.end) - Date.parse(q.fde)) / 864e5 <= 10)?.end) : null;
    const rg = r && r.prev > 0 ? r.cur / r.prev - 1 : null;
    if (q.spp >= 5) EV.sup5.push(ev);
    if (q.spp >= 10) EV.sup10.push(ev);
    if (q.spp >= 5 && rg != null && rg >= 0.1) EV.sup5_rev.push(ev);
    if (q.spp <= -5) EV.miss5.push({ ...ev, score: -ev.score });
  }
  // 増配：権利落ち日の配当額が前回より+5%以上（発表はもっと前なので、遅れて気づく形）
  let prevDiv = null;
  for (let k = 1; k < D - 1; k++) {
    if (!(s.DV[k] > 0)) continue;
    if (prevDiv != null && s.DV[k] / prevDiv - 1 >= 0.05 && s.DV[k] / prevDiv < 3) EV.div_up.push({ i, sig: k, entry: k + 1, score: s.DV[k] / prevDiv - 1 });
    prevDiv = s.DV[k];
  }
}
const trend = (e) => S[e.i].C[e.sig] > sma(S[e.i].C, e.sig, 50);
const gapUp = (e) => S[e.i].O[e.entry] > S[e.i].C[e.sig];
const STRATS = {
  earn_all: { name: '比較用：決算発表すべて', ev: () => EV.earn_all },
  react5: { name: '決算の翌日に+5%以上上がった→次の朝に買う', ev: () => EV.react5 },
  react10: { name: '決算の翌日に+10%以上上がった→次の朝に買う', ev: () => EV.react10 },
  react5_eps: { name: '決算で+5%以上上がり＋EPSが前年比+20%以上', ev: () => EV.react5_eps },
  react5_trend: { name: '決算で+5%以上上がり＋株価が50日線より上', ev: () => EV.react5.filter(trend) },
  reactneg5: { name: '参考：決算の翌日に-5%以上下がった→買う（反発狙い）', ev: () => EV.reactneg5 },
  eps_up: { name: 'EPSが前年同期比+20%以上', ev: () => EV.eps_up },
  eps_up_trend: { name: 'EPS+20%以上＋株価が50日線より上', ev: () => EV.eps_up.filter(trend) },
  eps_up_rev: { name: 'EPS+20%以上＋売上+10%以上', ev: () => EV.eps_up_rev },
  eps_up_rev_gap: { name: 'EPS+20%・売上+10%＋朝高く始まった時だけ', ev: () => EV.eps_up_rev.filter(gapUp) },
  eps_up_gap: { name: 'EPS+20%以上＋朝高く始まった時だけ', ev: () => EV.eps_up.filter(gapUp) },
  eps_down: { name: '参考：EPSが前年同期比-20%以下', ev: () => EV.eps_down },
  div_up: { name: '増配（権利落ち日に確認）', ev: () => EV.div_up },
  av_all: { name: '比較用：予想データのある決算すべて', ev: () => EV.av_all },
  sup5: { name: 'EPSが予想を+5%以上上回った', ev: () => EV.sup5 },
  sup10: { name: 'EPSが予想を+10%以上上回った', ev: () => EV.sup10 },
  sup5_rev: { name: '予想を+5%以上上回り＋売上+10%以上', ev: () => EV.sup5_rev },
  sup5_gap: { name: '予想を+5%以上上回り＋朝高く始まった時だけ', ev: () => EV.sup5.filter(gapUp) },
  sup5_trend: { name: '予想を+5%以上上回り＋株価が50日線より上', ev: () => EV.sup5.filter(trend) },
  miss5: { name: '参考：EPSが予想を5%以上下回った', ev: () => EV.miss5 },
};
const EXITS = { dt: { name: 'デイトレ（寄りで買って引けで売る）', hold: 1 }, hold5: { name: '5日保有', hold: 5 }, hold10: { name: '10日保有', hold: 10 }, hold20: { name: '20日保有', hold: 20 } };
function trade(e, ex) {
  const s = S[e.i];
  const o = s.O[e.entry];
  const x = e.entry + ex.hold - 1;
  if (!(o > 0) || x >= D || Number.isNaN(s.C[x])) return null;
  return { ret: (s.C[x] * (1 - SLIP)) / (o * (1 + SLIP)) - 1, exitIdx: x };
}
const split = Math.floor(D * 0.6);
function summarize(rets) {
  const n = rets.length;
  if (!n) return { n: 0 };
  const w = rets.filter((r) => r > 0);
  const gw = w.reduce((a, b) => a + b, 0), gl = -rets.filter((r) => r <= 0).reduce((a, b) => a + b, 0);
  const r4 = (x) => Math.round(x * 10000) / 10000;
  return { n, winRate: r4(w.length / n), avgRet: r4(rets.reduce((a, b) => a + b, 0) / n), profitFactor: gl > 0 ? Math.round((gw / gl) * 100) / 100 : null };
}
// 資金：最大10銘柄・各10%
const spyMA200 = spy.map((_, k) => { if (k < 199) return NaN; let t = 0; for (let j = k - 199; j <= k; j++) t += spy[j][4]; return t / 200; });
function portfolio(byEntry, from, to, idleSpy = false) {
  let cash = 1_000_000, peak = cash, maxDD = 0, trades = 0;
  const pos = [];
  const yearly = {}; let yName = null, yStart = cash;
  for (let d = from; d <= to; d++) {
    // 空いている資金をS&P500（SPY）に置いておく場合：その日のSPYの値動きぶん増減（売買は端株・手数料0の前提）
    // idleSpy === 'trend'：前日のSPYが200日平均より上の時だけSPYに置き、下なら現金（下げ相場を避ける）
    if (idleSpy && d > from && spy[d][4] > 0 && spy[d - 1][4] > 0 && (idleSpy !== 'trend' || spy[d - 1][4] > spyMA200[d - 1])) cash *= spy[d][4] / spy[d - 1][4];
    const eqNow = () => cash + pos.reduce((a, p) => a + p.size * (S[p.i].C[d] > 0 ? S[p.i].C[d] / p.px : 1), 0);
    for (const c of byEntry.get(d) ?? []) {
      if (pos.length >= 10) break;
      if (pos.some((p) => p.i === c.i)) continue;
      const eq = cash + pos.reduce((a, p) => a + p.size, 0);
      const size = Math.min(cash, eq * 0.1);
      if (size < eq * 0.05) break;
      cash -= size; trades++;
      pos.push({ i: c.i, size, exitIdx: c.exitIdx, ret: c.ret, px: S[c.i].O[d] * (1 + SLIP) });
    }
    for (let k = pos.length - 1; k >= 0; k--) if (pos[k].exitIdx <= d) { cash += pos[k].size * (1 + pos[k].ret); pos.splice(k, 1); }
    const m = eqNow();
    const yn = dates[d].slice(0, 4);
    if (yn !== yName) { if (yName) yearly[yName] = Math.round((prevM / yStart - 1) * 1000) / 10; yName = yn; yStart = d === from ? 1_000_000 : prevM; }
    var prevM = m;
    peak = Math.max(peak, m); maxDD = Math.max(maxDD, 1 - m / peak);
  }
  for (const p of pos) cash += p.size * (1 + p.ret);
  if (yName) yearly[yName] = Math.round((cash / yStart - 1) * 1000) / 10;
  return { returnPct: Math.round((cash / 1e6 - 1) * 1000) / 10, maxDDPct: Math.round(maxDD * 1000) / 10, trades, yearly };
}
const results = {};
for (const [sk, st] of Object.entries(STRATS)) {
  results[sk] = { name: st.name, exits: {} };
  const evs = st.ev();
  for (const [ek, ex] of Object.entries(EXITS)) {
    const per = { train: [], test: [] };
    const byEntry = new Map();
    const seen = new Set();
    for (const e of evs) {
      const key = e.i * D + e.entry;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!(S[e.i].RC[e.sig] >= 5)) continue;
      const t = trade(e, ex);
      if (!t) continue;
      per[e.entry < split ? 'train' : 'test'].push(t.ret);
      if (!byEntry.has(e.entry)) byEntry.set(e.entry, []);
      byEntry.get(e.entry).push({ i: e.i, score: e.score, ...t });
    }
    for (const a of byEntry.values()) a.sort((x, y) => y.score - x.score);
    results[sk].exits[ek] = {
      name: ex.name, train: summarize(per.train), test: summarize(per.test),
      portfolioTrain: portfolio(byEntry, 30, split - 1), portfolioTest: portfolio(byEntry, split, D - 1),
      idleSpyTrain: portfolio(byEntry, 30, split - 1, true), idleSpyTest: portfolio(byEntry, split, D - 1, true),
      idleTrendTrain: portfolio(byEntry, 30, split - 1, 'trend'), idleTrendTest: portfolio(byEntry, split, D - 1, 'trend'),
    };
  }
}
// 比較：S&P500（SPY）を買って持っていた場合、無作為に10銘柄を10日ごとに入れ替えた場合
const spyRet = (a, b) => Math.round((spy[b][4] / spy[a][4] - 1) * 1000) / 10;
const randomBase = (() => {
  const res = { train: [], test: [] };
  for (let r = 0; r < 100; r++) {
    for (const [pk, a, b] of [['train', 30, split - 1], ['test', split, D - 1]]) {
      const byEntry = new Map();
      for (let d = a; d <= b; d += 10) {
        const arr = [];
        for (let n = 0; n < 10; n++) {
          const i = Math.floor(rand() * N);
          const t = trade({ i, sig: d - 1, entry: d }, EXITS.hold10);
          if (t) arr.push({ i, score: 0, ...t });
        }
        byEntry.set(d, arr);
      }
      res[pk].push(portfolio(byEntry, a, b).returnPct);
    }
  }
  const st = (x) => { x.sort((p, q) => p - q); return { avg: Math.round((x.reduce((p, q) => p + q, 0) / x.length) * 10) / 10, p90: x[90] }; };
  return { name: '無作為に10銘柄を10日ごとに入れ替え×100回', train: st(res.train), test: st(res.test) };
})();
// ---------- 仮想売買で使う設定を自動で選ぶ（2026-11-14〜。オーナーの指示「最適解を導き出すのも株ナビの仕事」） ----------
// 候補：決算の反応のしきい値 × 保有日数 × 空き資金の置き方。
// 条件：前半・後半とも S&P500 を上回り、途中の最大の減りが両方30%以内。その中で「前半と後半の年率の低い方」が一番大きいもの（たまたま片方だけ良いものを選ばない）
const spyTr = spyRet(30, split - 1), spyTe = spyRet(split, D - 1);
const cagr = (p, a, b) => Math.round((Math.pow(1 + p.returnPct / 100, 252 / (b - a + 1)) - 1) * 1000) / 10;
const candidates = [];
for (const th of [0.05, 0.07, 0.1, 0.15]) {
  for (const hold of [5, 10, 20, 40]) {
    const byEntry = new Map(), seen = new Set();
    for (const e of EV.react5) {
      if (e.score < th) continue;
      const key = e.i * D + e.entry; if (seen.has(key)) continue; seen.add(key);
      if (!(S[e.i].RC[e.sig] >= 5)) continue;
      const t = trade(e, { hold }); if (!t) continue;
      if (!byEntry.has(e.entry)) byEntry.set(e.entry, []);
      byEntry.get(e.entry).push({ i: e.i, score: e.score, ...t });
    }
    for (const a of byEntry.values()) a.sort((x, y) => y.score - x.score);
    for (const idle of ['cash', 'trend', 'spy']) {
      const mode = idle === 'cash' ? false : idle === 'spy' ? true : 'trend';
      const tr = portfolio(byEntry, 30, split - 1, mode), te = portfolio(byEntry, split, D - 1, mode);
      const c = { react: th, hold, idle, trainPct: tr.returnPct, testPct: te.returnPct, trainCagr: cagr(tr, 30, split - 1), testCagr: cagr(te, split, D - 1), maxDD: Math.max(tr.maxDDPct, te.maxDDPct), trades: tr.trades + te.trades };
      c.ok = c.maxDD <= 30 && c.trainPct > spyTr && c.testPct > spyTe;
      c.score = Math.min(c.trainCagr, c.testCagr);
      candidates.push(c);
    }
  }
}
candidates.sort((a, b) => (b.ok - a.ok) || (b.score - a.score) || (a.maxDD - b.maxDD));
const choice = candidates[0]?.ok ? { ...candidates[0], chosenAt: new Date().toISOString(), rule: '前半・後半ともS&P500超え・最大の減り30%以内の中で、年率の低い方の半分が一番大きいもの' } : null;
if (choice) fs.writeFileSync(path.join(DATA, 'choice.json'), JSON.stringify(choice));

// ---------- 短期売買をいろいろな角度で（2026-11-14〜） ----------
// 日足で測れるもの：寄り→引け（デイトレ）、引け→翌朝の寄り（夜だけ持つ）。1日最大10銘柄×10%
function shortPort(byEntry, from, to) {
  let eq = 1_000_000, peak = eq, maxDD = 0, trades = 0;
  for (let d = from; d <= to; d++) {
    const arr = byEntry.get(d); if (!arr) continue;
    let ch = 0; for (const t of arr.slice(0, 10)) { ch += 0.1 * t.ret; trades++; }
    eq *= 1 + ch; peak = Math.max(peak, eq); maxDD = Math.max(maxDD, 1 - eq / peak);
  }
  return { returnPct: Math.round((eq / 1e6 - 1) * 1000) / 10, maxDDPct: Math.round(maxDD * 1000) / 10, trades };
}
const shortTerm = {};
function addShort(key, name, gen) {
  const per = { train: [], test: [] }, byEntry = new Map();
  for (const t of gen()) {
    if (!Number.isFinite(t.ret)) continue;
    per[t.d < split ? 'train' : 'test'].push(t.ret);
    if (!byEntry.has(t.d)) byEntry.set(t.d, []);
    byEntry.get(t.d).push(t);
  }
  for (const a of byEntry.values()) a.sort((x, y) => y.score - x.score);
  shortTerm[key] = { name, train: summarize(per.train), test: summarize(per.test), portfolioTrain: shortPort(byEntry, 30, split - 1), portfolioTest: shortPort(byEntry, split, D - 1) };
}
const oc = (s, k) => (s.C[k] * (1 - SLIP)) / (s.O[k] * (1 + SLIP)) - 1;           // 寄り→引け
const co = (s, k) => (s.O[k + 1] * (1 - SLIP)) / (s.C[k] * (1 + SLIP)) - 1;       // 引け→翌朝の寄り
const reactEvents = () => EV.react5.map((e) => ({ ...e, k: e.sig }));             // k = 反応日
addShort('react10_next_dt', '決算で+10%上がった翌日にデイトレ', () => EV.react10.filter((e) => e.entry < D).map((e) => ({ i: e.i, d: e.entry, score: e.score, ret: oc(S[e.i], e.entry) })));
addShort('react10_overnight', '決算で+10%上がった日の引けで買い、翌朝の寄りで売る（夜だけ持つ）', () => EV.react10.filter((e) => e.sig + 1 < D).map((e) => ({ i: e.i, d: e.sig, score: e.score, ret: co(S[e.i], e.sig) })));
addShort('react5_overnight', '決算で+5%上がった日の引けで買い、翌朝の寄りで売る', () => reactEvents().filter((e) => e.k + 1 < D).map((e) => ({ i: e.i, d: e.k, score: e.score, ret: co(S[e.i], e.k) })));
// 決算の当日、大きく安く始まった銘柄を寄りで買い引けで売る（行き過ぎの戻り狙い）
const reactDayGap = (cond) => () => {
  const o = [];
  for (const e of EV.earn_all) { const s = S[e.i], k = e.entry; if (!(k < D)) continue; const g = s.O[k] / s.C[k - 1] - 1; if (cond(g)) o.push({ i: e.i, d: k, score: Math.abs(g), ret: oc(s, k) }); }
  return o;
};
addShort('earn_gapdown5_dt', '決算の当日に-5%以上安く始まった銘柄をデイトレ（戻り狙い）', reactDayGap((g) => g <= -0.05));
addShort('earn_gapup5_dt', '決算の当日に+5%以上高く始まった銘柄をデイトレ（勢い狙い）', reactDayGap((g) => g >= 0.05));
addShort('earn_gapdown10_dt', '決算の当日に-10%以上安く始まった銘柄をデイトレ', reactDayGap((g) => g <= -0.1));
// 比較：何もない日も含めて、全銘柄を毎日 寄り→引け／引け→翌朝 で持った場合（無作為10銘柄）
addShort('all_dt', '比較：無作為に10銘柄をデイトレ', () => { const o = []; for (let d = 30; d < D; d++) for (let n = 0; n < 10; n++) { const i = Math.floor(rand() * N); o.push({ i, d, score: rand(), ret: oc(S[i], d) }); } return o; });
addShort('all_overnight', '比較：無作為に10銘柄を夜だけ持つ', () => { const o = []; for (let d = 30; d < D - 1; d++) for (let n = 0; n < 10; n++) { const i = Math.floor(rand() * N); o.push({ i, d, score: rand(), ret: co(S[i], d) }); } return o; });
// SPY自体の、昼（寄り→引け）と夜（引け→翌朝）の合計（滑りなし）
const spyIntraday = (() => { let a = 1, b = 1; for (let k = 30; k < D - 1; k++) { a *= spy[k][4] / spy[k][1]; b *= spy[k + 1][1] / spy[k][4]; } return { dayPct: Math.round((a - 1) * 1000) / 10, nightPct: Math.round((b - 1) * 1000) / 10 }; })();

// ---------- 途中で売る条件（2026-12-11〜、オーナー「何日か持つ必要があるけど、絶対に途中で売った方がいい場合があるはず」） ----------
// 今の設定（決算で+10%以上→次の朝に買い20日持つ、空いているお金はSPY）について、
// (1) 持っている株を途中で売る条件、(2) 空いているお金のSPYを現金にする条件 を前半・後半で比べる。
// 判断はその日の引けまでに分かる情報だけ（VIXは FRED の終値）。株は次の朝の寄りで売る。SPY⇔現金はその日の引けで切り替える（次の日の値動きから反映）。
const earlyExit = (() => {
  const out = {};
  try {
    return (async () => {
      const VIX = new Float64Array(D).fill(NaN);
      try {
        const res = await fetch('https://fred.stlouisfed.org/graph/fredgraph.csv?id=VIXCLS', { headers: { 'User-Agent': 'kabunavi-research' }, signal: AbortSignal.timeout(30000) });
        const m = new Map();
        for (const l of (await res.text()).trim().split('\n').slice(1)) { const [dt, v] = l.split(','); if (+v > 0) m.set(dt, +v); }
        let last = NaN; for (let k = 0; k < D; k++) { if (m.has(dates[k])) last = m.get(dates[k]); VIX[k] = last; }
        out.vixDays = m.size;
      } catch (e) { out.vixError = e.name; }
      const sc = (k) => spy[k][4];
      const sday = (k) => sc(k) / sc(k - 1) - 1;
      const hi252 = (k) => { let h = 0; for (let j = Math.max(0, k - 251); j <= k; j++) h = Math.max(h, sc(j)); return h; };
      const HOLD = out.hold = choice?.hold ?? 20, TH = out.react = choice?.react ?? 0.1;
      const SR = {
        none: { name: '今のルール（決めた日数まで持つ）', f: () => false },
        stop8: { name: '買値から-8%で引けたら売る', f: (s, e, k, st) => s.C[k] / st.entry - 1 <= -0.08 },
        stop12: { name: '買値から-12%で引けたら売る', f: (s, e, k, st) => s.C[k] / st.entry - 1 <= -0.12 },
        stop15: { name: '買値から-15%で引けたら売る', f: (s, e, k, st) => s.C[k] / st.entry - 1 <= -0.15 },
        trail10: { name: '持ってからの最高値（引け）から-10%で売る', f: (s, e, k, st) => s.C[k] / st.maxC - 1 <= -0.1 },
        trail15: { name: '持ってからの最高値（引け）から-15%で売る', f: (s, e, k, st) => s.C[k] / st.maxC - 1 <= -0.15 },
        spyDay2: { name: 'S&P500がその日-2%以下', f: (s, e, k) => sday(k) <= -0.02 },
        spyDay3: { name: 'S&P500がその日-3%以下', f: (s, e, k) => sday(k) <= -0.03 },
        spyCum5: { name: '買ってからS&P500が-5%以下', f: (s, e, k) => sc(k) / sc(e - 1) - 1 <= -0.05 },
        spy200: { name: 'S&P500が200日平均を下に割った', f: (s, e, k) => sc(k) < spyMA200[k] && sc(e - 1) >= spyMA200[e - 1] },
        vix25: { name: 'VIXが25以上になった（買った時は25未満）', f: (s, e, k) => VIX[k] >= 25 && VIX[e - 1] < 25 },
        vixJump: { name: 'VIXが1日で+20%以上', f: (s, e, k) => VIX[k] / VIX[k - 1] - 1 >= 0.2 },
        rel10: { name: 'S&P500より10%以上弱い', f: (s, e, k, st) => s.C[k] / st.entry - 1 - (sc(k) / sc(e - 1) - 1) <= -0.1 },
      };
      const IR = {
        spy: { name: 'いつもSPY（今の設定）', f: () => true },
        trend: { name: 'SPYが200日平均より上の時だけ', f: (d) => sc(d) > spyMA200[d] },
        vix25: { name: 'VIXが25未満の時だけ', f: (d) => !(VIX[d] >= 25) },
        ret20: { name: 'SPYの20日の動きが-5%より上の時だけ', f: (d) => sc(d) / sc(d - 20) - 1 > -0.05 },
        dd10: { name: 'SPYが1年の最高値から-10%以内の時だけ', f: (d) => sc(d) / hi252(d) - 1 > -0.1 },
        vixTrend: { name: 'VIX25未満かつ200日平均より上の時だけ', f: (d) => !(VIX[d] >= 25) && sc(d) > spyMA200[d] },
      };
      function tradeX(e, rk) {
        const s = S[e.i], o = s.O[e.entry];
        const x = e.entry + HOLD - 1;
        if (!(o > 0) || x >= D || Number.isNaN(s.C[x])) return null;
        const entry = o * (1 + SLIP), st = { entry, maxC: entry };
        for (let k = e.entry; k < x; k++) {
          if (!(s.C[k] > 0)) continue;
          st.maxC = Math.max(st.maxC, s.C[k]);
          if (SR[rk].f(s, e.entry, k, st) && s.O[k + 1] > 0) return { ret: (s.O[k + 1] * (1 - SLIP)) / entry - 1, exitIdx: k + 1, hit: true };
        }
        return { ret: (s.C[x] * (1 - SLIP)) / entry - 1, exitIdx: x, hit: false };
      }
      // portfolio() と同じ（最大10銘柄×10%）。空いているお金は idleF(前日) が真の日だけSPYの値動き
      function port(byEntry, from, to, idleF) {
        let cash = 1_000_000, peak = cash, maxDD = 0, trades = 0;
        const pos = [];
        for (let d = from; d <= to; d++) {
          if (d > from && idleF(d - 1)) cash *= sc(d) / sc(d - 1);
          for (const c of byEntry.get(d) ?? []) {
            if (pos.length >= 10) break;
            if (pos.some((p) => p.i === c.i)) continue;
            const eq = cash + pos.reduce((a, p) => a + p.size, 0);
            const size = Math.min(cash, eq * 0.1);
            if (size < eq * 0.05) break;
            cash -= size; trades++;
            pos.push({ i: c.i, size, exitIdx: c.exitIdx, ret: c.ret, px: S[c.i].O[d] * (1 + SLIP) });
          }
          for (let k = pos.length - 1; k >= 0; k--) if (pos[k].exitIdx <= d) { cash += pos[k].size * (1 + pos[k].ret); pos.splice(k, 1); }
          const m = cash + pos.reduce((a, p) => a + p.size * (S[p.i].C[d] > 0 ? S[p.i].C[d] / p.px : 1), 0);
          peak = Math.max(peak, m); maxDD = Math.max(maxDD, 1 - m / peak);
        }
        for (const p of pos) cash += p.size * (1 + p.ret);
        return { returnPct: Math.round((cash / 1e6 - 1) * 1000) / 10, maxDDPct: Math.round(maxDD * 1000) / 10, trades };
      }
      const r2 = (x) => Math.round(x * 10000) / 100;
      const evs = EV.react5.filter((e) => e.score >= TH && S[e.i].RC[e.sig] >= 5);
      const recentFrom = firstIdxOnOrAfter('2026-11-13');
      out.stock = {}; out.portfolio = {}; out.beatsBothHalves = [];
      const byRule = {};
      for (const rk of Object.keys(SR)) {
        const byEntry = new Map(), seen = new Set(), per = { train: [], test: [] };
        for (const e of evs) {
          const key = e.i * D + e.entry; if (seen.has(key)) continue; seen.add(key);
          const t = tradeX(e, rk), b = tradeX(e, 'none'); if (!t) continue;
          per[e.entry < split ? 'train' : 'test'].push({ r: t.ret, b: b.ret, hit: t.hit });
          if (!byEntry.has(e.entry)) byEntry.set(e.entry, []);
          byEntry.get(e.entry).push({ i: e.i, score: e.score, ...t });
        }
        for (const a of byEntry.values()) a.sort((x, y) => y.score - x.score);
        byRule[rk] = byEntry;
        const st = (a) => a.length ? { n: a.length, avgPct: r2(a.reduce((p, x) => p + x.r, 0) / a.length), diffPct: r2(a.reduce((p, x) => p + x.r - x.b, 0) / a.length), hitPct: r2(a.filter((x) => x.hit).length / a.length) } : { n: 0 };
        out.stock[rk] = { name: SR[rk].name, train: st(per.train), test: st(per.test) };
      }
      for (const rk of Object.keys(SR)) for (const ik of Object.keys(IR)) {
        const key = rk + '|' + ik;
        const v = { train: port(byRule[rk], 30, split - 1, IR[ik].f), test: port(byRule[rk], split, D - 1, IR[ik].f), recent: recentFrom != null && recentFrom < D ? port(byRule[rk], recentFrom, D - 1, IR[ik].f) : null };
        out.portfolio[key] = v;
      }
      const base = out.portfolio['none|spy'];
      for (const [key, v] of Object.entries(out.portfolio)) if (key !== 'none|spy' && v.train.returnPct > base.train.returnPct && v.test.returnPct > base.test.returnPct) out.beatsBothHalves.push({ key, train: v.train, test: v.test, recent: v.recent });
      out.beatsBothHalves.sort((a, b) => Math.min(b.train.returnPct - base.train.returnPct, b.test.returnPct - base.test.returnPct) - Math.min(a.train.returnPct - base.train.returnPct, a.test.returnPct - base.test.returnPct));
      out.rules = Object.fromEntries(Object.entries(SR).map(([k, v]) => [k, v.name]));
      out.idleRules = Object.fromEntries(Object.entries(IR).map(([k, v]) => [k, v.name]));
      out.spy = { trainPct: spyRet(30, split - 1), testPct: spyRet(split, D - 1), recentPct: recentFrom != null && recentFrom < D ? spyRet(recentFrom, D - 1) : null, recentFrom: recentFrom != null ? dates[recentFrom] : null, lastDate: dates[D - 1] };
      out.market = [];
      for (let k = Math.max(1, firstIdxOnOrAfter('2026-11-10') ?? D); k < D; k++) out.market.push({ date: dates[k], spyPct: r2(sday(k)), vix: VIX[k] || null, below200: sc(k) < spyMA200[k] });
      return out;
    })();
  } catch (e) { return { error: String(e.message).slice(0, 200) }; }
})();
const out = {
  ok: true,
  choice,
  candidates: candidates.slice(0, 15),
  shortTerm,
  spyIntraday,
  earlyExit: await earlyExit.catch((e) => ({ error: String(e.message).slice(0, 200) })),
  generatedAt: new Date().toISOString(),
  universe: N,
  days: D,
  periods: { train: [dates[30], dates[split - 1]], test: [dates[split], dates[D - 1]] },
  events: Object.fromEntries(Object.entries(EV).map(([k, v]) => [k, v.length])),
  secCoverage: { withEarnings: S.filter((s) => s.sec.earnings.length).length, withEps: S.filter((s) => s.sec.eps.length).length },
  avCoverage: S.filter((s) => s.av?.length).length, // 1日25社ずつ増える。そろうまでは一部の銘柄だけの結果

  spy: { trainPct: spyRet(30, split - 1), testPct: spyRet(split, D - 1) },
  randomBase,
  results,
};
fs.writeFileSync(path.join(OUT, 'us-backtest.json'), JSON.stringify(out, null, 2));
console.log(`us backtest ok: universe=${N} days=${D}`);
