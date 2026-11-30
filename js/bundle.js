// 毎日の予想を 1 つにまとめたファイル（keiba-bundle/v1、pipeline の predict_all が出す yosou_all_YYYYMMDD.json）。
// 中身：parts.v2 ＝ V2 の予想（keiba-yosou/v1）そのまま、parts.n45 ＝ 4・5番人気の予想（keiba-n45/v2）そのまま。
// 検査は pipeline/bundle.py の validate_bundle_text と同じコード・場所を返す。各部分は、差し込まれた元の文字列のまま
// 今の検査（validatePredictionText・validateN45Text）にかける（作り変えないので、別々に取り込んだときと同じ保存内容になる）。
import { validatePredictionText } from './validate.js';
import { validateN45Text, saveN45 } from './n45.js';
import { prepareImport, commitImport, KEY, N45_KEY } from './store.js';

export const BUNDLE_SCHEMA = 'keiba-bundle/v1';
export const BUNDLE_PARTS = ['v2', 'n45'];
export const BUNDLE_MAX_BYTES = 10000000;
export const PART_LABEL = { v2: 'レース（V2）', n45: '4・5番人気' };
const TOP_KEYS = ['schema', 'date', 'generated_at', 'parts', 'reasons'];
const RE_DATE = /^\d{4}-\d{2}-\d{2}$/;
const RE_GEN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?([+-]\d{2}:\d{2}|Z)$/;
const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);

export function isBundleText(text) {
  try { const o = JSON.parse(text); return isObj(o) && o.schema === BUNDLE_SCHEMA; } catch (e) { return false; }
}

// ---- 元の文字列のどこが parts.v2 / parts.n45 か（JSON として正しいことを確かめたあとに使う）
const WS = ' \t\r\n';
function ws(s, i) { while (i < s.length && WS.includes(s[i])) i++; return i; }
function strEnd(s, i) {
  i++;
  for (;;) {
    const c = s[i];
    if (c === '\\') i += 2;
    else if (c === '"') return i + 1;
    else i++;
  }
}
function valueEnd(s, i) {
  const c0 = s[i];
  if (c0 === '"') return strEnd(s, i);
  if (c0 === '{' || c0 === '[') {
    let depth = 0;
    for (;;) {
      const c = s[i];
      if (c === '"') { i = strEnd(s, i); continue; }
      if (c === '{' || c === '[') depth++;
      else if (c === '}' || c === ']') { depth--; if (depth === 0) return i + 1; }
      i++;
    }
  }
  while (i < s.length && !(',}]' + WS).includes(s[i])) i++;
  return i;
}
function members(s, i) {
  const out = [];
  i = ws(s, i + 1);
  if (s[i] === '}') return out;
  for (;;) {
    const ke = strEnd(s, i);
    const key = JSON.parse(s.slice(i, ke));
    i = ws(s, ke);
    i = ws(s, i + 1);
    const ve = valueEnd(s, i);
    out.push([key, i, ve]);
    i = ws(s, ve);
    if (s[i] === '}') return out;
    i = ws(s, i + 1);
  }
}
export function partTexts(text) {
  const out = { v2: null, n45: null };
  for (const [k, a, b] of members(text, ws(text, 0))) {
    if (k !== 'parts' || text[a] !== '{') continue;
    for (const [k2, a2, b2] of members(text, a)) {
      if (BUNDLE_PARTS.includes(k2)) { const raw = text.slice(a2, b2); out[k2] = raw === 'null' ? null : raw; }
    }
  }
  return out;
}

function validDate(d) {
  if (typeof d !== 'string' || !RE_DATE.test(d)) return false;
  const t = new Date(d + 'T00:00:00Z');
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;
}

// 返り値：{ ok, code, path, date, texts:{v2,n45}, reasons, part }（part は不合格だった部分 'v2'|'n45'|null）
export function validateBundleText(text) {
  const bad = (code, path, part = null) => ({ ok: false, code, path, part });
  if (typeof text !== 'string' || new TextEncoder().encode(text).length > BUNDLE_MAX_BYTES) return bad('E_SIZE', '$');
  let o;
  try { o = JSON.parse(text); } catch (e) { return bad('E_PARSE', '$'); }
  if (!isObj(o)) return bad('E_SCHEMA', '$');
  if (o.schema !== BUNDLE_SCHEMA) return bad('E_SCHEMA', '$.schema');
  for (const k of Object.keys(o)) if (!TOP_KEYS.includes(k)) return bad('E_FIELD', '$.' + k);
  if (!validDate(o.date)) return bad('E_FIELD', '$.date');
  if (typeof o.generated_at !== 'string' || !RE_GEN.test(o.generated_at)) return bad('E_FIELD', '$.generated_at');
  const ps = o.parts; const rs = o.reasons;
  const sameKeys = (x) => isObj(x) && Object.keys(x).length === 2 && BUNDLE_PARTS.every((k) => k in x);
  if (!sameKeys(ps)) return bad('E_FIELD', '$.parts');
  if (!sameKeys(rs)) return bad('E_FIELD', '$.reasons');
  for (const k of BUNDLE_PARTS) {
    const p = ps[k]; const r = rs[k];
    if (p === null) {
      if (!(typeof r === 'string' && r.trim().length > 0 && r.length <= 200)) return bad('E_FIELD', '$.reasons.' + k);
    } else {
      if (!isObj(p)) return bad('E_FIELD', '$.parts.' + k);
      if (r !== null) return bad('E_FIELD', '$.reasons.' + k);
    }
  }
  if (BUNDLE_PARTS.every((k) => ps[k] === null)) return bad('E_FIELD', '$.parts');
  const texts = partTexts(text);
  const checks = { v2: validatePredictionText, n45: validateN45Text };
  for (const k of BUNDLE_PARTS) {
    if (texts[k] === null) continue;
    const v = checks[k](texts[k]);
    if (!v.ok) return bad(v.code, `$.parts.${k}` + (typeof v.path === 'string' && v.path.startsWith('$') ? v.path.slice(1) : ''), k);
    const races = Array.isArray(ps[k].races) ? ps[k].races : [];
    for (let i = 0; i < races.length; i++) if (races[i].date !== o.date) return bad('E_DATE', `$.parts.${k}.races[${i}].date`, k);
  }
  return { ok: true, code: null, path: null, part: null, date: o.date, texts, reasons: rs };
}

// ---- 取り込みの準備（まだ保存しない）。V2 の部分は今の V2 の取り込みと同じ prepareImport（重複・置き換え・8 件の上限）を通す。
// 返り値：{ status:'invalid', code, path, part } または { status:'ready', date, v2: prepareImport の結果|null, n45Text|null, reasons }
export async function prepareBundle(text, files) {
  const v = validateBundleText(text);
  if (!v.ok) return { status: 'invalid', code: v.code, path: v.path, part: v.part };
  let v2 = null;
  if (v.texts.v2 !== null) {
    v2 = await prepareImport(v.texts.v2, files);
    if (v2.status === 'invalid') return { status: 'invalid', code: v2.code, path: '$.parts.v2' + String(v2.path || '$').slice(1), part: 'v2' };
  }
  if (v.texts.n45 !== null && JSON.parse(v.texts.n45).demo !== false) {
    return { status: 'invalid', code: 'E_FIELD', path: '$.parts.n45.demo', part: 'n45' };   // デモは取り込まない（今と同じ）
  }
  return { status: 'ready', date: v.date, v2, n45Text: v.texts.n45, reasons: v.reasons };
}

// ---- 保存（確認のあとだけ呼ぶ）。両方の部分を保存し、途中で失敗したら前の保存内容に戻す（片方だけ残さない）
export function commitBundle(files, pb) {
  let s = null;
  try { s = window.localStorage; } catch (e) { s = null; }
  if (!s) throw new Error('この端末ではデータを保存できません（プライベートモードなど）');
  const before = { [KEY]: s.getItem(KEY), [N45_KEY]: s.getItem(N45_KEY) };
  try {
    let nextFiles = files;
    if (pb.v2 && pb.v2.status === 'ready') nextFiles = commitImport(files, pb.v2);
    let n45file = null;
    if (pb.n45Text !== null) {
      const r = saveN45(pb.n45Text);
      if (!r.ok) throw new Error(`4・5番人気の部分を保存できません（${r.code}・場所 ${r.path}）`);
      n45file = r.file;
    }
    return { files: nextFiles, n45file };
  } catch (e) {
    for (const [k, val] of Object.entries(before)) {
      try { if (val === null) s.removeItem(k); else s.setItem(k, val); } catch (e2) { /* 何もしない */ }
    }
    throw e;
  }
}

// 取り込んだあとの知らせ
export function bundleDoneMessage(pb) {
  const v2n = pb.v2 && pb.v2.status === 'ready' ? pb.v2.entry.data.races.length : null;
  const n45n = pb.n45Text !== null ? JSON.parse(pb.n45Text).races.length : null;
  if (pb.v2 && pb.n45Text !== null) {
    const v2s = v2n === null ? 'V2 は取り込み済みと同じファイル' : `V2 ${v2n} レース`;
    return `レース（V2）と 4・5番人気の両方を取り込みました（${pb.date}・${v2s}・4・5番人気 ${n45n} レース）。`;
  }
  if (pb.v2) return `レース（V2）を取り込みました（${pb.date}・${v2n === null ? '取り込み済みと同じファイル' : v2n + ' レース'}）。4・5番人気はこの日の予想がありません（${pb.reasons.n45}）。`;
  return `4・5番人気を取り込みました（${pb.date}・${n45n} レース）。レース（V2）はこの日の予想がありません（${pb.reasons.v2}）。`;
}

export function bundleErrorMessage(pb) {
  const where = pb.part ? `${PART_LABEL[pb.part]}（${pb.part}）の部分` : 'まとめたファイル';
  return `受け付けませんでした：${where}が検査に通りません（${pb.code}・場所 ${pb.path}）。何も保存していません。今のデータはそのままです。`;
}
