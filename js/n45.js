// 「4・5番人気」タブ（N45）。前日の基準人気 4・5 位の馬を軸にできるレースを選ぶ画面。
// 外部から来た文字はすべて textContent で表示する（HTML として解釈させない）。どこにも送信しない。
// 検査の規則は pipeline/ninki45/export.py の validate_n45 と同じ（どちらかを変えたら両方を変える）。
// 2周目（keiba-n45/v2）：券種ごとに凍結した決め方で軸を決める（決め方は JSON の schemes から読む）。成績は 2026 年（検証）と 2025 年（選んだ年）を並べる。
import { N45_KEY } from './store.js';

export const N45_SCHEMA = 'keiba-n45/v2';
const OLD_SCHEMAS = ['keiba-n45/v1'];
export const N45_DISCLAIMER = '分析の補助で、購入を勧めたり的中を約束するものではありません。回収率は過去の集計で、100% を下回ることがあります。';
export const N45_OLD_MSG = '古い形式（keiba-n45/v1）の予想です。馬単の買い目が凍結した決め方と違う不具合があったため取り込めません。n45_predict で作り直してください。（E_OLD_SCHEMA $.schema）';
export const N45_OLD_REMOVED = '古い形式の 4・5番人気の予想を消しました。作り直して取り込んでください。';
const MAX_SIZE = 5000000;
const BETS = ['umaren', 'umatan', 'sanrenpuku', 'sanrentan'];
export const BET_JA = { umaren: '馬連', umatan: '馬単', sanrenpuku: '三連複', sanrentan: '三連単' };
const N_DIGITS = { umaren: 2, umatan: 2, sanrenpuku: 3, sanrentan: 3 };
export const CHUANA_JA = { low: '安い', mid: '中穴', high: '大穴', unknown: '不明' };
const RE_COMBO = /^\d{2}(-\d{2}){1,2}$/;
const RE_RID = /^\d{12}$/;
const RE_DATE = /^\d{4}-\d{2}-\d{2}$/;
const RE_RULE = /^q(50|70|85)-G[012]$/;
const GROUPS = ['main', 'partial', 'skip'];
export const PERIOD_NOTE = {
  selection_2025: '2025年（選んだ年）：648 通りの組み方から、この年にいちばん良かったものを選んだので、数字は良く見えやすい。',
  validation_2026: '2026年（検証）：組み方を固めたあとに 1 回だけ測った数字。',
  demo: '架空のデータ（デモの数字です）。',
};
const BASE_NOTE = '基準1＝同じ形を全レースの④⑤に機械的に、基準2＝同じレースで同じ点数を基準人気の上位から。';

export const n45 = { demo: null, file: null, useDemo: false, date: null, notice: '' };

// ---------------------------------------------------------------- 検査
class Bad extends Error { constructor(code, path) { super(code); this.code = code; this.path = path; } }
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isInt = (v) => Number.isInteger(v);
function need(c, code, path) { if (!c) throw new Bad(code, path); }
function prob(v, path, nullable = true) { if ((v === null || v === undefined) && nullable) return; need(isNum(v), 'E_FIELD', path); need(v >= 0 && v <= 1, 'E_PROB', path); }
function str(v, path, nullable = false, max = 200) { if ((v === null || v === undefined) && nullable) return; need(typeof v === 'string' && v.length <= max, 'E_FIELD', path); }
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const nul = (v) => v === null || v === undefined;

function axisFromChecks(ck) {
  const ok4 = ck[0].ok; const ok5 = ck[1].ok;
  if (ok4 && ok5) return ck[0].p_top3 >= ck[1].p_top3 ? 4 : 5;
  if (ok4) return 4;
  if (ok5) return 5;
  return null;
}

function checkBetAxis(b, q, sc, hs, raceAxisRank) {
  const ar = b.axis_rule;
  need(typeof ar === 'string' && RE_RULE.test(ar), 'E_FIELD', q + '.axis_rule');
  need(ar === sc.axis_rule, 'E_AXIS', q + '.axis_rule');
  const t = b.axis_tau;
  need(isNum(t) && t >= 0 && t <= 1, 'E_FIELD', q + '.axis_tau');
  need(t === sc.tau, 'E_AXIS', q + '.axis_tau');
  const ck = b.axis_checks;
  need(Array.isArray(ck) && ck.length === 2 && ck.every(isObj) && isInt(ck[0].rank) && isInt(ck[1].rank) && ck[0].rank === 4 && ck[1].rank === 5, 'E_FIELD', q + '.axis_checks');
  const G = ar.split('-')[1];
  ck.forEach((c, j) => {
    const qq = `${q}.axis_checks[${j}]`;
    prob(c.p_top3, qq + '.p_top3', false);
    need(['ok_p', 'ok_gate', 'ok'].every((k) => typeof c[k] === 'boolean'), 'E_FIELD', qq);
    need(c.ok_p === (c.p_top3 >= t) && c.ok === (c.ok_p && c.ok_gate) && (G !== 'G0' || c.ok_gate), 'E_AXIS', qq);
  });
  const rk = nul(b.axis_rank) ? null : b.axis_rank;
  need(rk === null || (isInt(rk) && (rk === 4 || rk === 5)), 'E_FIELD', q + '.axis_rank');
  need(rk === axisFromChecks(ck), 'E_AXIS', q + '.axis_rank');
  const um = b.axis_umaban;
  if (rk === null) {
    need(nul(um), 'E_AXIS', q + '.axis_umaban');
    need(b.buy === false && b.points.length === 0, 'E_AXIS', q + '.buy');
  } else {
    const hx = hs.find((h) => h.rank === rk);
    need(isInt(um) && um === hx.umaban, 'E_AXIS', q + '.axis_umaban');
    b.points.forEach((x, j) => need(x.combo.split('-').map(Number).includes(um), 'E_COMBO', `${q}.points[${j}].combo`));
    if (b.buy) need(b.points.some((x) => x.kept), 'E_FIELD', q + '.points');
  }
  need(typeof b.axis_differs === 'boolean', 'E_FIELD', q + '.axis_differs');
  need(b.axis_differs === (rk !== (nul(raceAxisRank) ? null : raceAxisRank)), 'E_AXIS', q + '.axis_differs');
}

function checkRace(r, p, o) {
  need(isObj(r), 'E_FIELD', p);
  need(typeof r.race_id === 'string' && RE_RID.test(r.race_id), 'E_FIELD', p + '.race_id');
  need(typeof r.date === 'string' && RE_DATE.test(r.date), 'E_FIELD', p + '.date');
  for (const k of ['venue', 'name', 'surface', 'post_time']) str(r[k], `${p}.${k}`);
  for (const k of ['race_no', 'distance_m', 'n_declared']) need(isInt(r[k]) && r[k] >= 0 && r[k] <= 5000, 'E_FIELD', `${p}.${k}`);
  need(r.status === 'ok' || r.status === 'none', 'E_FIELD', p + '.status');
  if (r.status === 'none') { str(r.reason_none, p + '.reason_none'); return; }
  const hs = r.horses;
  need(Array.isArray(hs) && hs.length >= 5 && hs.length <= 18, 'E_FIELD', p + '.horses');
  const ums = new Set();
  const ranks = [];
  hs.forEach((h, i) => {
    const q = `${p}.horses[${i}]`;
    need(isObj(h), 'E_FIELD', q);
    need(isInt(h.umaban) && h.umaban >= 1 && h.umaban <= 18, 'E_FIELD', q + '.umaban');
    need(!ums.has(h.umaban), 'E_FIELD', q + '.umaban');
    ums.add(h.umaban);
    need(isInt(h.rank) && h.rank >= 1 && h.rank <= 18, 'E_FIELD', q + '.rank');
    ranks.push(h.rank);
    str(h.name, q + '.name');
    str(h.role, q + '.role', false, 20);
    for (const k of ['p_top3', 'p_top2', 'p_win']) prob(h[k], `${q}.${k}`);
    need(h.kijun_odds === null || h.kijun_odds === undefined || (isNum(h.kijun_odds) && h.kijun_odds > 0), 'E_FIELD', q + '.kijun_odds');
    str(h.why_not_axis, q + '.why_not_axis', true);
    const af = h.axis_for;
    need(Array.isArray(af) && af.every((x) => typeof x === 'string' && BETS.includes(x)) && new Set(af).size === af.length, 'E_FIELD', q + '.axis_for');
  });
  need(ranks.filter((x) => x === 4).length === 1 && ranks.filter((x) => x === 5).length === 1, 'E_RANK', p + '.horses');
  const ax = r.axis;
  need(isObj(ax) && typeof ax.ok === 'boolean', 'E_FIELD', p + '.axis');
  if (ax.ok) {
    need(ax.rank === 4 || ax.rank === 5, 'E_AXIS', p + '.axis.rank');
    const hx = hs.find((h) => h.rank === ax.rank);
    need(ax.umaban === hx.umaban, 'E_AXIS', p + '.axis.umaban');
  } else {
    need((ax.rank === null || ax.rank === undefined) && (ax.umaban === null || ax.umaban === undefined), 'E_AXIS', p + '.axis.rank');
  }
  str(ax.reason_skip, p + '.axis.reason_skip', true, 300);
  const cs = r.conditions;
  need(Array.isArray(cs) && cs.length <= 40, 'E_FIELD', p + '.conditions');
  cs.forEach((c, i) => {
    const q = `${p}.conditions[${i}]`;
    need(isObj(c), 'E_FIELD', q);
    str(c.key, q + '.key', false, 40);
    str(c.label, q + '.label');
    need(c.value === null || c.value === undefined || isNum(c.value), 'E_FIELD', q + '.value');
    need(c.ok === null || c.ok === undefined || typeof c.ok === 'boolean', 'E_FIELD', q + '.ok');
    need(c.sign === null || c.sign === undefined || [-1, 0, 1].includes(c.sign), 'E_FIELD', q + '.sign');
    str(c.need, q + '.need', true, 40);
  });
  const bs = r.bets;
  need(isObj(bs) && Object.keys(bs).every((k) => BETS.includes(k)), 'E_FIELD', p + '.bets');
  for (const [bet, b] of Object.entries(bs)) {
    const q = `${p}.bets.${bet}`;
    need(isObj(b) && typeof b.buy === 'boolean', 'E_FIELD', q);
    str(b.shape, q + '.shape', false, 10);
    str(b.reason, q + '.reason', true);
    prob(b.P, q + '.P');
    need(b.EV === null || b.EV === undefined || (isNum(b.EV) && b.EV >= 0), 'E_FIELD', q + '.EV');
    need(Array.isArray(b.points) && b.points.length <= 20, 'E_FIELD', q + '.points');
    const seen = new Set();
    b.points.forEach((x, j) => {
      const qq = `${q}.points[${j}]`;
      need(isObj(x), 'E_FIELD', qq);
      need(typeof x.combo === 'string' && RE_COMBO.test(x.combo), 'E_COMBO', qq + '.combo');
      const u = x.combo.split('-').map(Number);
      need(u.length === N_DIGITS[bet] && new Set(u).size === u.length && u.every((t) => t >= 1 && t <= 18 && ums.has(t)), 'E_COMBO', qq + '.combo');
      if (bet === 'umaren' || bet === 'sanrenpuku') need(u.every((t, k) => k === 0 || u[k - 1] < t), 'E_COMBO', qq + '.combo');
      need(!seen.has(x.combo), 'E_COMBO', qq + '.combo');
      seen.add(x.combo);
      prob(x.p, qq + '.p');
      for (const k of ['odds_eve', 'est']) need(x[k] === null || x[k] === undefined || (isNum(x[k]) && x[k] > 0), 'E_FIELD', `${qq}.${k}`);
      need(Object.prototype.hasOwnProperty.call(CHUANA_JA, x.chuana), 'E_CHUANA', qq + '.chuana');
      need(typeof x.kept === 'boolean', 'E_FIELD', qq + '.kept');
    });
    const sc = o.schemes[bet];
    need(isObj(sc), 'E_FIELD', q);
    checkBetAxis(b, q, sc, hs, ax.rank);
  }
  // 主な券種の軸＝race.axis、group・axis_for は券種ごとの軸から計算し直して一致
  const want = BETS.filter((b) => isObj(o.schemes[b]));
  need(Object.keys(bs).length === want.length && want.every((b) => b in bs), 'E_FIELD', p + '.bets');
  const main = o.main_bet;
  const axr = (b) => (nul(b.axis_rank) ? null : b.axis_rank);
  need(axr(bs[main]) === (nul(ax.rank) ? null : ax.rank), 'E_AXIS', `${p}.bets.${main}.axis_rank`);
  need(GROUPS.includes(r.group), 'E_FIELD', p + '.group');
  const wg = ax.ok ? 'main' : (Object.values(bs).some((b) => axr(b) !== null) ? 'partial' : 'skip');
  need(r.group === wg, 'E_AXIS', p + '.group');
  hs.forEach((h, i) => {
    const w = Object.keys(bs).filter((b) => axr(bs[b]) === h.rank);
    need(h.axis_for.length === w.length && w.every((b) => h.axis_for.includes(b)), 'E_AXIS', `${p}.horses[${i}].axis_for`);
  });
}

function ciOk(ci, loMin, hiMax) {
  return ci === null || ci === undefined || (Array.isArray(ci) && ci.length === 2 && ci.every(isNum) && ci[0] <= ci[1] && loMin <= ci[0] && ci[1] <= hiMax);
}

function checkBase(s, q, needHits) {
  need(isObj(s), 'E_PERF', q);
  for (const k of ['n_races', 'stake', 'pay']) need(isInt(s[k]) && s[k] >= 0, 'E_PERF', `${q}.${k}`);
  const hr = s.hit_races;
  need((nul(hr) && !needHits) || (isInt(hr) && hr >= 0 && hr <= s.n_races), 'E_PERF', q + '.hit_races');
  need(s.stake % 100 === 0, 'E_PERF', q + '.stake');
  need(s.pay % 10 === 0, 'E_PERF', q + '.pay');
  const r = s.recovery;
  if (s.stake === 0) need(nul(r), 'E_PERF', q + '.recovery');
  else need(isNum(r) && r >= 0 && r <= 100 && Math.abs(r - s.pay / s.stake) <= 1e-6, 'E_PERF', q + '.recovery');
  need(nul(s.recovery_ex_max) || (isNum(s.recovery_ex_max) && s.recovery_ex_max >= 0), 'E_PERF', q + '.recovery_ex_max');
  need(ciOk(s.recovery_ci, 0, 100), 'E_PERF', q + '.recovery_ci');
}

function checkPeriod(x, q, kinds, schemes) {
  need(isObj(x), 'E_PERF', q);
  need(kinds.includes(x.kind), 'E_PERF', q + '.kind');
  for (const [k, n] of [['label', 40], ['period', 60]]) need(typeof x[k] === 'string' && x[k].length <= n, 'E_PERF', `${q}.${k}`);
  need(nul(x.run_at) || (typeof x.run_at === 'string' && x.run_at.length <= 40), 'E_PERF', q + '.run_at');
  const by = x.by_bet;
  need(isObj(by) && Object.keys(by).every((k) => BETS.includes(k)), 'E_PERF', q + '.by_bet');
  for (const [bet, s] of Object.entries(by)) {
    const qq = `${q}.by_bet.${bet}`;
    checkBase(s, qq, true);
    const sc = schemes[bet];
    need(isObj(sc) && s.candidate === sc.candidate, 'E_PERF', qq + '.candidate');
    need(nul(s.hit_rate) || (isNum(s.hit_rate) && s.hit_rate >= 0 && s.hit_rate <= 1), 'E_PERF', qq + '.hit_rate');
    need(ciOk(s.hit_ci, 0, 1), 'E_PERF', qq + '.hit_ci');
    need(isInt(s.max_pay) && s.max_pay >= 0, 'E_PERF', qq + '.max_pay');
    for (const bb of ['b1', 'b2']) checkBase(s[bb], `${qq}.${bb}`, false);
    for (const k of ['diff_b1', 'diff_b2']) need(nul(s[k]) || (isNum(s[k]) && s[k] >= -100 && s[k] <= 100), 'E_PERF', `${qq}.${k}`);
    for (const k of ['diff_ci_b1', 'diff_ci_b2']) need(ciOk(s[k], -100, 100), 'E_PERF', `${qq}.${k}`);
  }
}

function checkPerf(pf, schemes) {
  need(isObj(pf), 'E_PERF', '$.performance');
  need(typeof pf.frozen_sha256 === 'string' && pf.frozen_sha256.length <= 64, 'E_PERF', '$.performance.frozen_sha256');
  for (const [slot, kinds] of [['selection_2025', ['selection_2025', 'demo']], ['validation_2026', ['validation_2026', 'demo']]]) {
    const note = slot.split('_')[0] + '_note';
    const x = pf[slot]; const nt = pf[note];
    need(nul(nt) || (typeof nt === 'string' && nt.length <= 200), 'E_PERF', `$.performance.${note}`);
    need(nul(x) !== nul(nt), 'E_PERF', `$.performance.${slot}`);
    if (!nul(x)) checkPeriod(x, `$.performance.${slot}`, kinds, schemes);
  }
}

export function validateN45(o) {
  try {
    need(isObj(o), 'E_FIELD', '$');
    need(!OLD_SCHEMAS.includes(o.schema), 'E_OLD_SCHEMA', '$.schema');
    need(o.schema === N45_SCHEMA, 'E_SCHEMA', '$.schema');
    need(o.asof === 'eve', 'E_SCHEMA', '$.asof');
    need(typeof o.generated_at === 'string' && o.generated_at.length >= 10, 'E_FIELD', '$.generated_at');
    str(o.model_version, '$.model_version', false, 60);
    need(typeof o.demo === 'boolean', 'E_FIELD', '$.demo');
    str(o.disclaimer, '$.disclaimer', false, 400);
    need(BETS.includes(o.main_bet), 'E_FIELD', '$.main_bet');
    const ar = o.axis_rule;
    need(isObj(ar) && isNum(ar.tau) && ar.tau >= 0 && ar.tau <= 1 && ['G0', 'G1', 'G2'].includes(ar.gate)
      && typeof ar.name === 'string' && RE_RULE.test(ar.name), 'E_FIELD', '$.axis_rule');
    const ss = o.schemes;
    need(isObj(ss) && Object.keys(ss).every((k) => BETS.includes(k)), 'E_FIELD', '$.schemes');
    for (const [bet, sc] of Object.entries(ss)) {
      const q = `$.schemes.${bet}`;
      if (sc === null) continue;
      need(isObj(sc), 'E_FIELD', q);
      str(sc.candidate, q + '.candidate', false, 40);
      str(sc.shape, q + '.shape', false, 10);
      need(typeof sc.axis_rule === 'string' && RE_RULE.test(sc.axis_rule), 'E_FIELD', q + '.axis_rule');
      need(['M0', 'M1', 'M2'].includes(sc.chuana_mode), 'E_FIELD', q + '.chuana_mode');
      need(nul(sc.e) || isNum(sc.e), 'E_FIELD', q + '.e');
      need(isNum(sc.tau) && sc.tau >= 0 && sc.tau <= 1, 'E_FIELD', q + '.tau');
    }
    const mb = o.main_bet;
    need(isObj(ss[mb]) && ss[mb].axis_rule === ar.name && ss[mb].tau === ar.tau, 'E_AXIS', '$.schemes.' + mb);
    need(Array.isArray(o.races) && o.races.length <= 300, 'E_FIELD', '$.races');
    const ids = new Set();
    o.races.forEach((r, i) => {
      checkRace(r, `$.races[${i}]`, o);
      need(!ids.has(r.race_id), 'E_FIELD', `$.races[${i}].race_id`);
      ids.add(r.race_id);
    });
    if (!nul(o.performance)) checkPerf(o.performance, ss);
    return { ok: true, code: null, path: null };
  } catch (e) {
    if (e instanceof Bad) return { ok: false, code: e.code, path: e.path };
    return { ok: false, code: 'E_FIELD', path: '$' };
  }
}

export function validateN45Text(text) {
  if (typeof text !== 'string') return { ok: false, code: 'E_FIELD', path: '$' };
  if (new TextEncoder().encode(text).length > MAX_SIZE) return { ok: false, code: 'E_SIZE', path: '$' };
  let o;
  try { o = JSON.parse(text); } catch (e) { return { ok: false, code: 'E_PARSE', path: '$' }; }
  return validateN45(o);
}

// keiba-n45/ で始まるもの（古い v1 も）を 4・5番人気のファイルとして扱う（V2 の取り込みに回さない）
export function isN45Text(text) {
  try { const o = JSON.parse(text); return isObj(o) && typeof o.schema === 'string' && o.schema.startsWith('keiba-n45/'); } catch (e) { return false; }
}

// ---------------------------------------------------------------- 保存（端末の中だけ。最新の 1 件）
function ls() { try { return window.localStorage; } catch (e) { return null; } }

export function loadN45() {
  const s = ls();
  if (!s) return { file: null, removed: 0, old: 0 };
  let raw;
  try { raw = s.getItem(N45_KEY); } catch (e) { return { file: null, removed: 0, old: 0 }; }
  if (raw === null) return { file: null, removed: 0, old: 0 };
  let o = null;
  try { o = JSON.parse(raw); } catch (e) { o = null; }
  // 古い v1（馬単の買い目が誤っている）は消す
  if (isObj(o) && isObj(o.data) && OLD_SCHEMAS.includes(o.data.schema)) {
    try { s.removeItem(N45_KEY); } catch (e) { /* 何もしない */ }
    return { file: null, removed: 0, old: 1 };
  }
  // 保存の形 { imported_at, data } を項目ごとに確かめる（1 つでも違えば消して件数を返す）
  const good = isObj(o) && typeof o.imported_at === 'string' && o.imported_at.length <= 40 && isObj(o.data)
    && validateN45(o.data).ok && o.data.demo === false;
  if (!good) { try { s.removeItem(N45_KEY); } catch (e) { /* 何もしない */ } return { file: null, removed: 1, old: 0 }; }
  return { file: o, removed: 0, old: 0 };
}

export function saveN45(text) {
  const v = validateN45Text(text);
  if (!v.ok) return v;
  const data = JSON.parse(text);
  if (data.demo !== false) return { ok: false, code: 'E_FIELD', path: '$.demo' };   // デモは取り込まない
  const s = ls();
  if (!s) throw new Error('この端末ではデータを保存できません（プライベートモードなど）');
  const file = { imported_at: new Date().toISOString(), data };
  s.setItem(N45_KEY, JSON.stringify(file));
  return { ok: true, file };
}

export function clearN45() { const s = ls(); if (s) s.removeItem(N45_KEY); }

export async function loadN45Demo() {
  try {
    const res = await fetch('./data/demo-n45.json', { cache: 'no-cache' });
    const text = await res.text();
    const v = validateN45Text(text);
    if (!v.ok) { n45.notice = `4・5番人気のデモデータが検査に通りません（${v.code} ${v.path}）`; return; }
    n45.demo = JSON.parse(text);
  } catch (e) {
    n45.notice = '4・5番人気のデモデータを読み込めませんでした（通信なしで初めて開いた場合など）。';
  }
}

// ---------------------------------------------------------------- 文言（期待値 docs/ninki45_expected_values.json の round2 と照合）
export function pctN(x, d = 1) { return isNum(x) ? (x * 100).toFixed(d) + '%' : '—'; }
const fx = (x, d = 1) => (isNum(x) ? x.toFixed(d) : '—');
const signed = (x) => (x >= 0 ? '+' : '') + (x * 100).toFixed(1);

export function recoveryNote(r, ci) {
  if (!isNum(r)) return '—';
  if (r < 1) return '100% 未満';
  if (!Array.isArray(ci) || !isNum(ci[0]) || ci[0] < 1) return '100% 以上。ただし 95%区間に 100% 未満を含む（偶然の範囲）';
  return '100% 以上（95%区間も 100% 以上。過去の集計で、今後を約束しません）';
}

export function diffNote(ci, base) {
  if (!Array.isArray(ci) || !isNum(ci[0]) || !isNum(ci[1])) return `${base}との差：—`;
  const [lo, hi] = ci;
  const head = `${base}との差の95%区間 ${signed(lo)}〜${signed(hi)} ポイント：`;
  if (lo <= 0 && 0 <= hi) return head + '0 をまたぐので偶然の範囲';
  return head + (lo > 0 ? '0 より上' : '0 より下');
}

export function hitsNote(h, n, rex) {
  if (!isInt(h) || !isInt(n)) return '—';
  if (h < 10) return `当たりは ${h} 回だけ（${n} レース）。1 回の当たりで回収率が大きく動きます。最大の当たり 1 回を除くと ${pctN(rex)}。`;
  return `当たり ${h} 回（${n} レース）。最大の当たり 1 回を除くと ${pctN(rex)}。`;
}

export function ciText(ci) { return Array.isArray(ci) && isNum(ci[0]) && isNum(ci[1]) ? `${pctN(ci[0])}〜${pctN(ci[1])}` : '—'; }

export function ruleText(rule, tau) {
  const G = typeof rule === 'string' ? rule.split('-')[1] : '';
  const tail = { G0: '・条件なし', G1: '・状態の条件（休み明け・距離延長・斤量・降級なし）', G2: '・状態とレースの形の条件' }[G] || '';
  return `3着以内の確率 ${pctN(tau, 2)} 以上${tail}`;
}

export function condValueText(key, v) {
  if (!isNum(v)) return '—';
  if (key === 'p_top3') return pctN(v, 2);
  if (key === 'top3_share' || key === 'top3_share_info') return pctN(v, 1);
  if (key === 'n_declared') return `${v} 頭`;
  if (key === 'unstable') return `${v} 個`;
  return String(v);
}

export function condLine(c) {
  const vt = condValueText(c.key, c.value);
  if (!c.need) return vt;
  let s = `${vt}（条件 ${c.need}）`;
  if (c.ok === false && c.need.startsWith(vt)) s += '（わずかに届かない）';
  return s;
}

// ---------------------------------------------------------------- 表示の部品
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids.flat()) {
    if (c === null || c === undefined || c === false) continue;
    e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return e;
}

export function activeN45() {
  if (!n45.useDemo && n45.file) return { kind: 'file', data: n45.file.data };
  if (n45.demo) return { kind: 'demo', data: n45.demo };
  return null;
}

function headBar(d) {
  const box = el('div', { class: 'n45head' });
  box.append(el('p', { class: 'warnbox n45disc', role: 'note' }, N45_DISCLAIMER));
  if (!d) { box.append(el('div', { class: 'srcbar warn' }, 'データがありません。「取り込み」から yosou_n45_….json を入れてください。')); return box; }
  const D = d.data;
  box.append(el('div', { class: 'srcbar' + (d.kind === 'demo' ? ' demo' : '') },
    d.kind === 'demo' ? '表示中：デモ（架空のデータ。実在のレース・馬ではありません）'
      : `表示中：取り込んだ予想（作成 ${D.generated_at.replace('T', ' ').slice(0, 16)}）・この端末の中だけに保存`,
    el('br'), `前日（基準オッズ）時点の予想・モデル ${D.model_version}・主な券種 ${BET_JA[D.main_bet]}の軸の決め方：${ruleText(D.axis_rule.name, D.axis_rule.tau)}。`
      + otherRulesText(D)));
  return box;
}

// R2-L3：主な券種と違う決め方の券種を、JSON の schemes（凍結した組み方から作られる）から書く。固定の文にしない。
const RULE_SHORT = { G0: '条件なし', G1: '状態の条件あり', G2: '状態とレースの形の条件あり' };
export function otherRulesText(D) {
  const main = D.axis_rule || {};
  const groups = new Map();
  for (const b of BETS) {
    const s = D.schemes && D.schemes[b];
    if (!s || b === D.main_bet) continue;
    const sameRule = s.axis_rule === main.name;
    const sameTau = !isNum(s.tau) || !isNum(main.tau) || Math.abs(s.tau - main.tau) <= 1e-12;
    if (sameRule && sameTau) continue;
    const G = typeof s.axis_rule === 'string' ? s.axis_rule.split('-')[1] : '';
    let desc = RULE_SHORT[G] || s.axis_rule;
    if (!sameTau) desc += `・確率 ${pctN(s.tau, 2)} 以上`;
    if (!groups.has(desc)) groups.set(desc, []);
    groups.get(desc).push(BET_JA[b]);
  }
  const tail = '（券種ごとの決め方は各レースの券種の欄に）。';
  if (!groups.size) return 'どの券種も同じ決め方で軸を決めます' + tail;
  return [...groups].map(([desc, names]) => `${names.join('・')}は${desc}で軸を決めます`).join('。') + tail;
}

function horseOf(r, um) { return r.horses.find((h) => h.umaban === um) || null; }
function rankMark(k) { return '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱'[k - 1] || String(k); }
const axisBets = (r) => BETS.filter((b) => r.bets[b] && !nul(r.bets[b].axis_rank));
export const anyBuy = (r) => BETS.some((b) => r.bets && r.bets[b] && r.bets[b].buy === true);

function betTags(r, D) {
  return BETS.filter((b) => r.bets[b]).map((b) => {
    const x = r.bets[b];
    return el('span', { class: 'n45tag' + (x.buy ? ' buy' : ''), title: x.reason || '' },
      `${BET_JA[b]}${b === D.main_bet ? '★' : ''}：${x.buy ? '買い目あり' : '見送り'}${x.axis_differs && !nul(x.axis_rank) ? `（軸${rankMark(x.axis_rank)}）` : ''}`);
  });
}

function raceCard(r, D) {
  const partial = r.group === 'partial';
  let axisLine; let badge;
  if (partial) {
    const bs = axisBets(r);
    const b0 = r.bets[bs[0]];
    const h = horseOf(r, b0.axis_umaban);
    axisLine = `軸 ${b0.axis_umaban}番 ${h ? h.name : ''}（基準${b0.axis_rank}位・${bs.map((b) => BET_JA[b]).join('・')}のみ）　3着以内 ${pctN(h && h.p_top3)}`;
    badge = el('span', { class: 'badge lv-mid' }, `一部 ${rankMark(b0.axis_rank)}`);
  } else {
    const ax = horseOf(r, r.axis.umaban);
    axisLine = `軸 ${r.axis.umaban}番 ${ax ? ax.name : ''}（基準${r.axis.rank}位）　3着以内 ${pctN(ax && ax.p_top3)}`;
    badge = el('span', { class: 'badge lv-high' }, `軸 ${rankMark(r.axis.rank)}`);
  }
  return el('li', {}, el('a', { class: 'racecard n45card' + (partial ? ' n45partial' : ''), href: '#/n45/race/' + r.race_id },
    el('div', { class: 'rc-top' }, el('span', { class: 'rc-venue' }, `${r.venue}${r.race_no}R`), el('span', { class: 'rc-time' }, r.post_time), badge),
    el('div', { class: 'rc-name' }, r.name || '（レース名なし）'),
    el('div', { class: 'rc-sub' }, `${r.surface}${r.distance_m}m・${r.n_declared}頭`),
    el('div', { class: 'rc-hon' }, axisLine),
    el('div', { class: 'n45tags' }, betTags(r, D)),
    el('div', { class: 'rc-sub' }, `中穴の点 ${isInt(r.n_mid_points) ? r.n_mid_points : 0} 点（買い目ありの券種で）`)));
}

// ---------------------------------------------------------------- 一覧（中心の画面）
export function viewN45(root, rerender) {
  const d = activeN45();
  root.append(el('h2', {}, '4・5番人気を軸にできるレース'));
  if (n45.notice) root.append(el('div', { class: 'warnbox', role: 'alert' }, n45.notice));
  root.append(headBar(d));
  if (!d) return;
  const D = d.data;
  if (n45.file) {
    root.append(el('label', { class: 'toggle' },
      el('input', { type: 'checkbox', checked: n45.useDemo, onchange: (e) => { n45.useDemo = e.target.checked; rerender(); } }),
      ' デモ（架空データ）を表示する'));
  }
  const dates = [...new Set(D.races.map((r) => r.date))].sort();
  if (!dates.includes(n45.date)) n45.date = dates.length ? dates[dates.length - 1] : null;
  const day = D.races.filter((r) => r.date === n45.date).sort((a, b) => ((a.post_time || '') + a.race_id < (b.post_time || '') + b.race_id ? -1 : 1));
  if (!day.length) {   // N2：レースが無い予想でも undefined を出さない
    root.append(el('p', { class: 'empty' }, 'この予想にはレースがありません。'));
    root.append(perfBlock(D));
    return;
  }
  if (dates.length > 1) {
    root.append(el('div', { class: 'chips', 'aria-label': '日付' }, dates.map((dt) => el('button', {
      class: 'chip' + (dt === n45.date ? ' on' : ''), type: 'button', 'aria-pressed': dt === n45.date ? 'true' : 'false',
      onclick: () => { n45.date = dt; rerender(); } }, dt.slice(5).replace('-', '/')))));
  }
  const mainR = day.filter((r) => r.status === 'ok' && r.group === 'main');
  const partR = day.filter((r) => r.status === 'ok' && r.group === 'partial');
  const skipR = day.filter((r) => r.status === 'ok' && r.group === 'skip');
  const noneR = day.filter((r) => r.status === 'none');
  // R2-L2：一部の券種だけ軸ありのレースのうち、どの券種も買い目が無いものは同じ段の中でたたむ（段は 15-6(b) のとおり partial のまま）
  const partBuy = partR.filter(anyBuy);
  const partNoBuy = partR.filter((r) => !anyBuy(r));
  root.append(el('p', { class: 'muted' }, `${n45.date}：${day.length} レースのうち、軸にできる ${mainR.length}・一部の券種だけ軸あり ${partR.length}（うち買い目あり ${partBuy.length}）・見送り ${skipR.length}・対象外 ${noneR.length}。`
    + '軸は前日の基準人気 4位（④）か 5位（⑤）の馬です。'));
  if (!mainR.length) root.append(el('p', { class: 'empty' }, 'この日は主な券種で軸にできるレースがありません。'));
  root.append(el('ul', { class: 'racelist', id: 'n45list' }, mainR.map((r) => raceCard(r, D))));
  if (partR.length) {
    root.append(el('h3', { class: 'n45sub' }, `主な券種（${BET_JA[D.main_bet]}）は見送り・一部の券種だけ軸あり`));
    if (partBuy.length) root.append(el('ul', { class: 'racelist', id: 'n45partial' }, partBuy.map((r) => raceCard(r, D))));
    else root.append(el('p', { class: 'empty' }, 'この日は、一部の券種だけ軸ありのレースに買い目がありません。'));
    if (partNoBuy.length) {
      const det = el('details', { class: 'n45skip', id: 'n45partialNoBuy' },
        el('summary', {}, `軸はあるが、どの券種も買い目なし（${partNoBuy.length}）`));
      const ul = el('ul', { class: 'files' });
      for (const r of partNoBuy) {
        const bs = axisBets(r);
        ul.append(el('li', {}, el('a', { href: '#/n45/race/' + r.race_id }, `${r.venue}${r.race_no}R ${r.post_time}`),
          el('span', { class: 'small' }, `${bs.map((b) => BET_JA[b]).join('・')}は軸ありだが、買う条件（期待回収率など）に届かず見送り`)));
      }
      det.append(ul);
      root.append(det);
    }
  }
  if (skipR.length || noneR.length) {
    const det = el('details', { class: 'n45skip' }, el('summary', {}, `見送り・対象外のレース（${skipR.length + noneR.length}）`));
    const ul = el('ul', { class: 'files' });
    for (const r of skipR) ul.append(el('li', {}, el('a', { href: '#/n45/race/' + r.race_id }, `${r.venue}${r.race_no}R ${r.post_time}`), el('span', { class: 'small' }, '見送り：' + (r.axis.reason_skip || '軸にできない'))));
    for (const r of noneR) ul.append(el('li', {}, el('span', {}, `${r.venue}${r.race_no}R ${r.post_time}`), el('span', { class: 'small' }, '対象外：' + r.reason_none)));
    det.append(ul);
    root.append(det);
  }
  root.append(perfBlock(D));
}

// ---------------------------------------------------------------- 成績（2026 年＝検証 と 2025 年＝選んだ年 を並べる）
function perfCells(s) {
  if (!isObj(s)) return ['—', '—', '—', '—', '—', '—'];
  const base = (x) => (isObj(x) ? pctN(x.recovery) + (isNum(x.recovery_ex_max) ? `（${pctN(x.recovery_ex_max)}）` : '') : '—');
  return [
    [el('div', { class: 'n45rv' }, pctN(s.recovery)), el('div', { class: 'small' }, recoveryNote(s.recovery, s.recovery_ci))],
    ciText(s.recovery_ci),
    hitsNote(s.hit_races, s.n_races, s.recovery_ex_max),
    base(s.b1),
    base(s.b2),
    [el('div', {}, diffNote(s.diff_ci_b1, '基準1')), el('div', {}, diffNote(s.diff_ci_b2, '基準2'))],
  ];
}

function perfTable(D, b, pf) {
  const v = pf.validation_2026; const s = pf.selection_2025;
  const head = (name, x) => name + (isObj(x) && x.kind === 'demo' ? `・${x.label}` : '');
  const cv = perfCells(isObj(v) ? v.by_bet[b] : null);
  const cs = perfCells(isObj(s) ? s.by_bet[b] : null);
  const rows = ['この組み方の回収率', '95%区間', '当たり', '基準1 の回収率（最大除き）', '基準2 の回収率（最大除き）', '基準との差'];
  return el('table', { class: 'n45ptbl' },
    el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, ''), el('th', { scope: 'col' }, head('2026年（検証）', v)), el('th', { scope: 'col' }, head('2025年（選んだ年）', s)))),
    el('tbody', {}, rows.map((name, i) => el('tr', {}, el('th', { scope: 'row' }, name), el('td', {}, cv[i]), el('td', {}, cs[i])))));
}

function perfBlock(D) {
  const pf = D.performance;
  const box = el('section', { class: 'n45perf', 'aria-label': '成績' }, el('h3', {}, '成績（過去の集計）'));
  if (!isObj(pf) || (!isObj(pf.selection_2025) && !isObj(pf.validation_2026))) { box.append(el('p', { class: 'muted' }, '成績の数字がありません。')); return box; }
  const demo = [pf.selection_2025, pf.validation_2026].some((x) => isObj(x) && x.kind === 'demo');
  if (demo) box.append(el('p', { class: 'small' }, PERIOD_NOTE.demo));
  else {
    box.append(el('p', { class: 'small' }, isObj(pf.selection_2025) ? PERIOD_NOTE.selection_2025 : `2025 年の数字はありません（${pf.selection_note || '—'}）`));
    box.append(el('p', { class: 'small' }, isObj(pf.validation_2026) ? PERIOD_NOTE.validation_2026 : `2026 年の検証の数字はありません（${pf.validation_note || '—'}）`));
  }
  box.append(el('p', { class: 'small' }, BASE_NOTE));
  const order = [D.main_bet, ...BETS.filter((b) => b !== D.main_bet)];
  for (const b of order) {
    const has = [pf.validation_2026, pf.selection_2025].some((x) => isObj(x) && isObj(x.by_bet[b]));
    if (!has) continue;
    const cand = D.schemes && isObj(D.schemes[b]) ? D.schemes[b].candidate : '';
    const title = `${BET_JA[b]}${b === D.main_bet ? '（主な券種）' : ''}：${cand}`;
    if (b === D.main_bet) box.append(el('h4', { class: 'n45h4' }, title), el('div', { class: 'tblwrap' }, perfTable(D, b, pf)));
    else box.append(el('details', { class: 'n45pdet' }, el('summary', {}, title), el('div', { class: 'tblwrap' }, perfTable(D, b, pf))));
  }
  return box;
}

// ---------------------------------------------------------------- レースの詳細
function condRow(c) {
  const hasOk = typeof c.ok === 'boolean';
  const mark = hasOk ? (c.ok ? '✓' : '✗') : (c.sign === 1 ? '＋' : c.sign === -1 ? '−' : '・');
  const cls = hasOk ? (c.ok ? 'ok' : 'ng') : (c.sign === 1 ? 'plus' : c.sign === -1 ? 'minus' : 'zero');
  return el('li', { class: 'n45cond ' + cls },
    el('span', { class: 'cm', 'aria-label': hasOk ? (c.ok ? '満たす' : '満たさない') : (c.sign === 1 ? 'プラスの傾向' : c.sign === -1 ? 'マイナスの傾向' : '傾向なし') }, mark),
    el('span', { class: 'cl' }, c.label), el('span', { class: 'cv' }, condLine(c)));
}

function horseRow(h) {
  const af = Array.isArray(h.axis_for) && h.axis_for.length && h.role !== 'axis' ? `・${h.axis_for.map((b) => BET_JA[b]).join('・')}の軸` : '';
  return el('li', { class: 'n45h' + (h.role ? ' ' + h.role : '') },
    el('span', { class: 'hk' }, rankMark(h.rank)), el('span', { class: 'hu' }, `${h.umaban}番`), el('span', { class: 'hnm' }, h.name),
    el('span', { class: 'hpp' }, pctN(h.p_top3)),
    el('span', { class: 'hsub' }, `基準オッズ ${fx(h.kijun_odds)}倍・2着以内 ${pctN(h.p_top2)}・1着 ${pctN(h.p_win)}`
      + (h.role === 'axis' ? '・軸' : h.role === 'partner' ? '・相手' : '') + af + (h.why_not_axis ? `・主な券種で軸にしない理由：${h.why_not_axis}` : '')));
}

function betBox(bet, b, isMain, r) {
  const ah = nul(b.axis_umaban) ? null : horseOf(r, b.axis_umaban);
  const box = el('section', { class: 'n45bet' + (b.buy ? ' buy' : '') },
    el('h4', {}, `${BET_JA[bet]}${isMain ? '（主な券種）' : ''}：${b.buy ? '買い目あり' : '見送り'}`),
    el('p', { class: 'small n45rule' }, `この券種の軸の決め方：${ruleText(b.axis_rule, b.axis_tau)}`),
    b.axis_differs && ah ? el('p', { class: 'small n45diff' }, `この券種の軸：${rankMark(b.axis_rank)} ${b.axis_umaban}番 ${ah.name}（主な券種の軸と違います）`) : null,
    el('p', { class: 'small' }, `${b.shape_label || b.shape}・中穴の扱い ${b.mode === 'M0' ? '外さない' : b.mode === 'M1' ? '安い組を外す' : b.mode === 'M2' ? '中穴だけ' : '—'}`
      + `${isNum(b.e) ? `・期待回収率 ${b.e} 以上` : ''}。残った点の当たる確率の合計 ${pctN(b.P)}${bet === 'sanrentan' ? '' : `・期待回収率 ${isNum(b.EV) ? (b.EV * 100).toFixed(0) + '%' : '—'}`}`),
    b.reason ? el('p', { class: 'small' }, '理由：' + b.reason) : null);
  if (nul(b.axis_rank) && Array.isArray(b.axis_checks)) {
    box.append(el('ul', { class: 'n45chk' }, b.axis_checks.map((c) => el('li', {},
      `${rankMark(c.rank)} 確率 ${pctN(c.p_top3, 2)} ${c.ok_p ? '✓' : '✗'}・条件 ${c.ok_gate ? '✓' : '✗'}`))));
  }
  if (b.points.length) {
    const ul = el('ul', { class: 'n45pts' });
    for (const x of b.points) {
      ul.append(el('li', { class: x.kept ? 'kept' : 'drop' },
        el('span', { class: 'pc' }, x.combo.replaceAll('-', bet === 'umatan' || bet === 'sanrentan' ? '→' : '-')),
        el('span', { class: 'pp' }, pctN(x.p)),
        el('span', { class: 'po' }, bet === 'sanrentan' ? `推定 ${fx(x.est, 0)}倍` : `前日 ${fx(x.odds_eve)}倍・推定 ${fx(x.est)}倍`),
        el('span', { class: 'pm ' + x.chuana }, CHUANA_JA[x.chuana]),
        el('span', { class: 'pk' }, x.kept ? '残す' : '外す')));
    }
    box.append(ul);
  }
  return box;
}

function topBox(r, D) {
  const note = el('p', { class: 'small' }, '確率は前日の情報だけで作ったモデルの見積もりで、当たることを約束するものではありません。');
  if (r.group === 'main') {
    const ax = horseOf(r, r.axis.umaban);
    return el('div', { class: 'confbox lv-high' },
      el('p', {}, `軸：${r.axis.umaban}番 ${ax.name}（基準${r.axis.rank}位・前日の基準オッズ ${fx(ax.kijun_odds)}倍）`),
      el('p', {}, `3着以内 ${pctN(ax.p_top3)}・2着以内 ${pctN(ax.p_top2)}・1着 ${pctN(ax.p_win)}`), note);
  }
  if (r.group === 'partial') {
    const lines = axisBets(r).map((b) => {
      const x = r.bets[b]; const h = horseOf(r, x.axis_umaban);
      return el('p', {}, `${BET_JA[b]}は ${ruleText(x.axis_rule, x.axis_tau)} で軸あり：${rankMark(x.axis_rank)} ${x.axis_umaban}番 ${h ? h.name : ''}`);
    });
    return el('div', { class: 'confbox lv-mid' },
      el('p', {}, `主な券種（${BET_JA[D.main_bet]}）の決め方では軸にできない（見送り）。`), lines,
      el('p', { class: 'small' }, r.axis.reason_skip || ''), note);
  }
  return el('div', { class: 'confbox lv-none' }, el('p', {}, '軸にできない（見送り）'), el('p', { class: 'small' }, r.axis.reason_skip || ''), note);
}

export function viewN45Race(root, id) {
  const d = activeN45();
  root.append(headBar(d));
  root.append(el('a', { class: 'back', href: '#/n45' }, '← 4・5番人気の一覧'));
  const r = d && d.data.races.find((x) => x.race_id === id);
  if (!r) { root.append(el('p', { class: 'empty' }, 'レースが見つかりません。')); return; }
  const D = d.data;
  root.append(el('h2', {}, `${r.venue}${r.race_no}R ${r.name || ''}`.trim()),
    el('p', { class: 'muted' }, `${r.date} ${r.post_time}発走・${r.surface}${r.distance_m}m・出走予定 ${r.n_declared}頭`));
  if (r.status === 'none') { root.append(el('p', { class: 'empty' }, '対象外：' + r.reason_none)); return; }
  root.append(topBox(r, D));
  root.append(el('h3', {}, `軸にできる理由（主な券種 ${BET_JA[D.main_bet]}の条件）`),
    el('ul', { class: 'n45conds' }, r.conditions.map(condRow)),
    el('p', { class: 'small' }, '✓／✗ は主な券種の軸の判定の条件。＋／− は 2022〜24 年の集計で「4・5番人気の3着以内がオッズの割に多い／少ない」傾向の印です。印は説明で、確率はモデルの値です。'));
  root.append(el('h3', {}, '馬（基準人気の順）'),
    el('ul', { class: 'n45horses' }, [...r.horses].sort((a, b) => a.rank - b.rank).map(horseRow)));
  root.append(el('h3', {}, '券種ごとの買い目'),
    el('p', { class: 'small' }, `中穴の範囲（推定の払戻倍率）：${BETS.filter((b) => D.chuana && Array.isArray(D.chuana[b])).map((b) => `${BET_JA[b]} ${D.chuana[b][0]}〜${D.chuana[b][1]}倍`).join('・')}。前日オッズは JRDB の基準オッズで、売り場のオッズではありません。三連単は前日オッズが無いので推定だけです。`));
  for (const b of BETS) if (r.bets[b]) root.append(betBox(b, r.bets[b], b === D.main_bet, r));
}
