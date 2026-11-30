// app/tests.html から実行するテスト。結果は textContent で表示する。
import { validatePredictionText, validateStatsText, validateRecordText, places, levelOf, starsOf } from './validate.js';
import { combos, allocate, payoutYen } from './bets.js';
import { KEY, loadFiles, prepareImport, commitImport, sha256Hex, MAX_FILES, STATS_KEY, saveStats, loadStats, isStatsText,
  RECORD_KEY, saveRecord, loadRecord, isRecordText, N45_KEY, clearAll } from './store.js';
import { n45, validateN45Text, saveN45, loadN45, clearN45, isN45Text, recoveryNote, diffNote, hitsNote, ciText, condLine, pctN,
  N45_OLD_MSG, PERIOD_NOTE, otherRulesText, anyBuy } from './n45.js';
import { el, pct, render, state, ITEM_LABEL, budgetOf, demoRecordOf, raceName, statsSource, statsVersionMismatch } from './app.js';
import { isBundleText, validateBundleText, partTexts, prepareBundle, commitBundle, bundleDoneMessage, bundleErrorMessage } from './bundle.js';
import { summarizeRecord, inPlace, verLabel, dayVersion, versionsOf, filterByVersion } from './record.js';

const results = [];
async function t(name, fn) {
  try { await fn(); results.push([true, name]); } catch (e) { results.push([false, name + ' … ' + (e && e.message ? e.message : e)]); }
}
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg || ''} 期待 ${JSON.stringify(b)} / 実際 ${JSON.stringify(a)}`); }
function ok(c, msg) { if (!c) throw new Error(msg || '条件が成り立たない'); }

async function main() {
  const ev = await (await fetch('./expected_values.json', { cache: 'no-cache' })).json();
  const demoText = await (await fetch('./data/demo.json', { cache: 'no-cache' })).text();
  const demo = JSON.parse(demoText);
  const saved = (() => { try { return localStorage.getItem(KEY); } catch (e) { return null; } })();

  // 1. JSON の検査：期待値の 16 例（pipeline の Python と同じ結果）
  for (const c of ev.json_validation) {
    await t('JSON検査：' + c.name, () => {
      const r = validatePredictionText(c.text);
      eq([r.ok, r.code, r.path], [c.ok, c.code, c.path]);
    });
  }
  await t('JSON検査：16 例そろっている', () => eq(ev.json_validation.length, 16));
  await t('JSON検査：5MB を超えると E_SIZE', () => eq(validatePredictionText(' '.repeat(5000001)).code, 'E_SIZE'));
  await t('JSON検査：文字列以外は受け付けない', () => eq(validatePredictionText(null).ok, false));

  // 2. 計算
  await t('払戻対象の頭数 places', () => eq([places(16), places(8), places(7), places(5), places(4)], [3, 3, 2, 2, 1]));
  await t('自信度の段階', () => eq([levelOf(0.8, 0.78), levelOf(0.7, 0.78), levelOf(0.6, 0.78), levelOf(null, 0.78)], ['high', 'mid', 'low', 'none']));
  await t('正規化の期待値（パーセント1桁で一致）', () => {
    const n = ev.normalize[0];
    eq(pct(n.confidence), (n.confidence * 100).toFixed(1) + '%');
    eq(pct(Number.NaN), '—');
  });
  await t('指標の期待値の表示（的中率をパーセント1桁）', () => eq(pct(ev.metrics.result.conf_place_rate), (ev.metrics.result.conf_place_rate * 100).toFixed(1) + '%'));

  // 3. デモデータ
  await t('デモ JSON が検査に通る', () => { const r = validatePredictionText(demoText); ok(r.ok, `${r.code} ${r.path}`); });
  await t('デモ JSON は kind=demo・架空と明記', () => { eq(demo.kind, 'demo'); ok(String(demo.source).includes('架空')); });
  await t('デモの全馬に11項目の根拠と説明文がある', () => {
    for (const r of demo.races) for (const h of r.horses) for (const k of Object.keys(ITEM_LABEL)) ok(h.items[k] && typeof h.items[k].t === 'string' && h.items[k].t.length > 0, `${r.race_id} ${h.umaban} ${k}`);
  });
  await t('デモに自信：高のレースと対象外以外の段階がある', () => ok(demo.races.some((r) => r.confidence.level === 'high')));

  // 4. 保存データ（項目ごとに検査）
  await t('保存データ：壊れた JSON 全体は消して件数を返す', () => {
    localStorage.setItem(KEY, '{壊れた');
    const r = loadFiles();
    eq([r.files.length, r.removed], [0, 1]);
    eq(localStorage.getItem(KEY), null);
  });
  await t('保存データ：1件だけ壊れていたらそれだけ消す', async () => {
    const id = await sha256Hex(demoText);
    const good = { id, imported_at: '2026-11-20T12:00:00Z', generated_at: demo.generated_at, dates: [...new Set(demo.races.map((r) => r.date))].sort(), data: demo };
    const badData = JSON.parse(demoText); badData.races[0].horses[0].p_place = 2;
    const bad = { ...good, id: 'a'.repeat(64), data: badData };
    const badId = { ...good, id: 'xyz' };
    localStorage.setItem(KEY, JSON.stringify([good, bad, badId, null, 5]));
    const r = loadFiles();
    eq([r.files.length, r.removed], [1, 4]);
    eq(JSON.parse(localStorage.getItem(KEY)).length, 1);
  });
  await t('取り込み：同じファイルは重複と判定', async () => {
    const files = loadFiles().files;
    const p = await prepareImport(demoText, files);
    eq(p.status, 'duplicate');
  });
  await t('取り込み：壊れたファイルはコードと場所を返し、保存しない', async () => {
    const before = localStorage.getItem(KEY);
    const p = await prepareImport('{"schema":', []);
    eq([p.status, p.code, p.path], ['invalid', 'E_PARSE', '$']);
    eq(localStorage.getItem(KEY), before);
  });
  await t('取り込み：同じ日付は置き換え候補、上限 8 を超えると確認が必要', async () => {
    const other = JSON.parse(demoText); other.generated_at = '2026-11-21T22:00:00+09:00';
    const text = JSON.stringify(other);
    const files = loadFiles().files;
    const p = await prepareImport(text, files);
    eq([p.status, p.replaces.length], ['ready', 1]);
    const many = Array.from({ length: MAX_FILES }, (_, i) => ({ id: String(i).padStart(64, '0'), dates: [`2026-01-0${i + 1}`], data: demo }));
    const p2 = await prepareImport(text, many);
    eq(p2.overLimit, true);
    const next = commitImport(files, p);
    eq(next.length, 1);
    eq(next[0].generated_at, '2026-11-21T22:00:00+09:00');
  });

  // 5. 表示の安全（外部の文字は textContent）
  await t('HTML タグを含む名前は文字として表示される', () => {
    const box = el('div', {}, '<img src=x onerror=alert(1)>');
    eq(box.querySelectorAll('img').length, 0);
    eq(box.textContent, '<img src=x onerror=alert(1)>');
  });
  await t('レース詳細の描画：HTMLタグの馬名でも要素が増えない・免責が出る', () => {
    const d = JSON.parse(demoText);
    d.races[0].horses[0].name = '<img src=x>';
    state.demo = d; state.files = []; state.useDemo = true;
    location.hash = '#/race/' + d.races[0].race_id;
    render();
    const main = document.getElementById('main');
    eq(main.querySelectorAll('img').length, 0);
    ok(main.textContent.includes('<img src=x>'));
    ok(main.textContent.includes('的中を保証するものではありません'));
    ok(main.textContent.includes('20歳未満'));
    eq(main.querySelectorAll('details.horse').length, d.races[0].horses.length);
  });
  await t('成績画面：的中率・区間・レース数・回収率・1番人気を並べる', () => {
    location.hash = '#/stats';
    render();
    const txt = document.getElementById('main').textContent;
    for (const w of ['複勝的中率', '95%区間', 'レース数', '回収率', '1番人気の複勝率', '架空']) ok(txt.includes(w), w);
  });
  await t('R1：デモの成績欄は架空の数字だけ（実データの集計を入れない）・「デモの数字です」と出る', () => {
    eq(demo.backtest.stats_source, 'synthetic');
    ok(!demoText.includes('validation_2026') && !demoText.includes('odds_only'));
    state.demo = demo; state.files = []; state.useDemo = true; state.stats = null;
    location.hash = '#/stats';
    render();
    const txt = document.getElementById('main').textContent;
    ok(txt.includes('デモの数字です'));
    ok(!txt.includes('2026年の検証'));
  });
  const statsObj = {
    schema: 'keiba-stats/v1', kind: 'stats', generated_at: '2026-11-19T21:00:00+09:00', model_version: 'm1-test', source: 'JRDB（取り込んだ実データ）',
    backtest_2025: { period: '2025年（前向き検証）', n_races: 100, n_conf: 10, conf_place_rate: 0.8, conf_ci_low: 0.5, conf_ci_high: 0.9, conf_place_return: 0.9 },
    validation_2026: { period: '2026年の検証', n_races: 90, n_conf: 9, conf_place_rate: 0.7777, conf_ci_low: 0.4, conf_ci_high: 0.9, all_place_rate: 0.6, all_win_rate: 0.3, all_place_return: 0.8 },
    odds_only: { method: 'テスト', source: 'テスト', rows: [{ label: '2026年・上位9%', n: 9, rate: 0.6, ci_low: 0.3, ci_high: 0.8, ret: 0.85 }] },
    trio: { scheme: 'a', rows: [{ key: 'a', label: '本命を軸に 2〜4 位へ流す（3 点）', period: '2025年（前向き検証）', n_races: 10, hit_rate: 0.3, roi: 0.852, roi_ci_low: 0.6, roi_ci_high: 1.04, avg_pay_when_hit: 754, max_pay: 2920, roi_without_max: 0.821, monthly_roi_min: 0.3, monthly_roi_max: 1.2 }] },
    notes: ['本命はほぼ1番人気です（テスト）', '2025年の数字は34通りから選んだ後（テスト）'],
  };
  await t('成績ファイル（keiba-stats/v1）：正しいものは通り、範囲外・形違いは止める', () => {
    ok(validateStatsText(JSON.stringify(statsObj)).ok);
    eq(validateStatsText(JSON.stringify({ ...statsObj, schema: 'x' })).code, 'E_SCHEMA');
    const bad = JSON.parse(JSON.stringify(statsObj)); bad.validation_2026.conf_place_rate = 1.5;
    eq(validateStatsText(JSON.stringify(bad)).path, '$.validation_2026.conf_place_rate');
    const bad2 = JSON.parse(JSON.stringify(statsObj)); bad2.trio.rows[0].key = 'z';
    eq(validateStatsText(JSON.stringify(bad2)).path, '$.trio.rows[0]');
  });
  await t('成績ファイルの保存と読み込み（端末の中だけ・壊れたものは消す）', () => {
    const bak = localStorage.getItem(STATS_KEY);
    try {
      ok(isStatsText(JSON.stringify(statsObj)) && !isStatsText(demoText));
      ok(saveStats(JSON.stringify(statsObj)).ok);
      eq(loadStats().stats.model_version, 'm1-test');
      eq(saveStats('{"schema":"keiba-stats/v1"}').ok, false);
      localStorage.setItem(STATS_KEY, '{"schema":"keiba-stats/v1","kind":"x"}');
      eq(loadStats(), { stats: null, removed: 1 });
      eq(localStorage.getItem(STATS_KEY), null);
    } finally {
      if (bak === null) localStorage.removeItem(STATS_KEY); else localStorage.setItem(STATS_KEY, bak);
    }
  });
  await t('N8：予想 JSON の成績欄も検査する（率が 1 を超えると止める）', () => {
    const d2 = JSON.parse(demoText); d2.backtest.conf_place_rate = 3;
    eq(validatePredictionText(JSON.stringify(d2)).path, '$.backtest.conf_place_rate');
  });
  await t('M2・R1：取り込んだ成績ファイルがあれば「取り込んだ実データ」として 2026 年・オッズだけ・三連複・注記を出す', () => {
    state.stats = statsObj;
    location.hash = '#/stats';
    render();
    const txt = document.getElementById('main').textContent;
    for (const w of ['取り込んだ実データ', '2026年の検証', 'オッズだけで選んだ場合との比較', '三連複', '購入を勧めるものではありません', '検証に回す組み方', 'ほぼ1番人気', '34通り', '77.8%', '85.2%']) ok(txt.includes(w), w);
    ok(!txt.includes('デモの数字です'));
    for (const w of ['買い', 'おすすめ']) ok(!txt.includes(w), w);
    state.stats = null;
  });
  await t('上位5頭：一覧と詳細に出る・JSON の top5 は horses と一致しないと止める', () => {
    state.demo = demo; state.files = []; state.useDemo = true;
    const r0 = demo.races[0];
    eq(r0.top5.length, Math.min(5, r0.horses.length));
    location.hash = '#/races'; state.onlyHigh = false; state.dateSel = r0.date;
    render();
    ok(document.getElementById('main').textContent.includes('上位5頭'));
    location.hash = '#/race/' + r0.race_id;
    render();
    const main = document.getElementById('main');
    eq(main.querySelectorAll('.top5 li').length, r0.top5.length);
    ok(main.textContent.includes(r0.top5[0].name));
    const d2 = JSON.parse(demoText); d2.races[0].top5[1].umaban = d2.races[0].top5[0].umaban;
    eq(validatePredictionText(JSON.stringify(d2)).path, '$.races[0].top5[1].umaban');
    const d3 = JSON.parse(demoText); d3.races[0].is_conf = !d3.races[0].is_conf;
    eq(validatePredictionText(JSON.stringify(d3)).code, 'E_CONSIST');
    const d4 = JSON.parse(demoText); for (const r of d4.races) { delete r.top5; delete r.is_conf; }
    ok(validatePredictionText(JSON.stringify(d4)).ok);   // 古いファイル（top5 なし）も受け付ける
  });
  await t('N9：デモのレースは 2099 年（実在しうる番号にしない）', () => { ok(demo.races.every((r) => r.race_id.startsWith('2099') && r.date.startsWith('2099'))); });
  await t('L21：デモの model_version は凍結版に合わせてある', () => { eq(demo.model_version, 'm1-20261119'); });
  await t('L20：アイコンは any 用と maskable 用を分けている', async () => {
    const m = await (await fetch('./manifest.webmanifest', { cache: 'no-cache' })).json();
    ok(m.icons.every((i) => i.purpose === 'any' || i.purpose === 'maskable'));
    ok(m.icons.some((i) => i.purpose === 'maskable') && m.icons.some((i) => i.purpose === 'any'));
    for (const i of m.icons) eq((await fetch('./' + i.src, { cache: 'no-cache' })).status, 200);
  });
  await t('一覧画面：日付と自信度の段階が出る', () => {
    location.hash = '#/races';
    render();
    const main = document.getElementById('main');
    ok(main.querySelectorAll('.racecard').length > 0);
    ok(main.textContent.includes('デモ'));
  });

  // 6. 5つ星・組み合わせ・券種ごとの成績（2026-11-20）
  await t('星：境目 4 つで ★1〜★5（下限を含む）', () => {
    const c = [0.2, 0.4, 0.6, 0.8];
    eq([0.1, 0.2, 0.39, 0.4, 0.6, 0.79, 0.8, 0.99].map((s) => starsOf(s, c)), [1, 2, 2, 3, 4, 4, 5, 5]);
    eq(starsOf(null, c), null);
  });
  await t('星：デモは ★1〜★5 がそろい、JSON の星と確率が合わないと止める', () => {
    eq([...new Set(demo.races.map((r) => r.stars))].sort(), [1, 2, 3, 4, 5]);
    const d2 = JSON.parse(demoText); d2.races[0].stars = d2.races[0].stars === 5 ? 1 : 5;
    eq(validatePredictionText(JSON.stringify(d2)).path, '$.races[0].stars');
    const d3 = JSON.parse(demoText); d3.stars_cuts = [0.9, 0.1, 0.2, 0.3];
    eq(validatePredictionText(JSON.stringify(d3)).path, '$.stars_cuts');
    const d4 = JSON.parse(demoText); delete d4.stars_cuts; for (const r of d4.races) delete r.stars;
    ok(validatePredictionText(JSON.stringify(d4)).ok);   // 星のない古いファイルも受け付ける
    // 境目ちょうど（丸めで同じ値）なら両側を認める（N12）
    const d5 = JSON.parse(demoText); const r5 = d5.races[0]; const tp = r5.horses.find((h) => h.rank === 1).p_place;
    d5.races = [r5]; d5.stars_cuts = [0.01, 0.02, 0.03, tp]; r5.stars = 4;
    ok(validatePredictionText(JSON.stringify(d5)).ok);
  });
  await t('星：一覧に星が出て「★4以上だけ」で絞れる・「自信：高」の文字は出ない', () => {
    state.demo = demo; state.files = []; state.useDemo = true; state.dateSel = demo.races[0].date;
    location.hash = '#/races'; state.onlyHigh = false; render();
    let main = document.getElementById('main');
    eq(main.querySelectorAll('.racecard .stars').length, demo.races.length);
    ok(!main.textContent.includes('自信：高'));
    state.onlyHigh = true; render(); main = document.getElementById('main');
    eq(main.querySelectorAll('.racecard').length, demo.races.filter((r) => r.stars >= 4).length);
    state.onlyHigh = false;
  });
  await t('組み合わせの数え方（点数）', () => {
    const n = (ty, m, s) => combos(ty, m, s).combos.length;
    eq(n('tan', 'single', { picks: [1, 2, 3] }), 3);
    eq(n('umaren', 'box', { picks: [1, 2, 3, 4, 5] }), 10);       // 5C2
    eq(n('wide', 'box', { picks: [1, 2, 3] }), 3);
    eq(n('umatan', 'box', { picks: [1, 2, 3] }), 6);              // 3P2
    eq(n('trio', 'box', { picks: [1, 2, 3, 4, 5] }), 10);         // 5C3
    eq(n('tri', 'box', { picks: [1, 2, 3, 4] }), 24);             // 4P3
    eq(n('tri', 'box', { picks: Array.from({ length: 18 }, (_, i) => i + 1) }), 4896);
    eq(n('umaren', 'nagashi', { axis: [1], partners: [1, 2, 3, 4] }), 3);   // 軸と同じ馬は相手に数えない
    eq(n('umatan', 'nagashi', { axis: [1], partners: [2, 3, 4] }), 3);
    eq(n('trio', 'nagashi', { axis: [1], partners: [2, 3, 4, 5, 6] }), 10); // 5C2
    eq(n('trio', 'nagashi', { axis: [1, 2], partners: [3, 4, 5, 6] }), 4);
    eq(n('tri', 'nagashi', { axis: [1], partners: [2, 3, 4, 5, 6] }), 20);  // 5P2
    eq(n('tri', 'nagashi', { axis: [1, 2], partners: [3, 4, 5] }), 3);
    eq(combos('umaren', 'nagashi', { axis: [1, 2], partners: [3] }).ok, false);   // 2頭の券種の軸は1頭まで
    eq(n('tri', 'formation', { cols: [[1, 2], [1, 2, 3], [1, 2, 3, 4]] }), 8);    // 1-2-3,1-2-4,1-3-2,1-3-4,2-1-3,2-1-4,2-3-1,2-3-4
    eq(n('trio', 'formation', { cols: [[1], [2, 3], [2, 3, 4]] }), 3);            // 1-2-3 と 1-3-2 は同じ 1 点
    eq(n('umatan', 'formation', { cols: [[1, 2], [1, 2]] }), 2);
    eq(combos('umatan', 'nagashi', { axis: [3], partners: [1, 2] }).combos, [[3, 1], [3, 2]]);   // 着順の順のまま
    eq(combos('trio', 'box', { picks: [5, 1, 3] }).combos, [[1, 3, 5]]);
    eq(combos('tan', 'box', { picks: [1] }).ok, false);
  });
  await t('組み合わせ画面：詳細から開き、選ぶと点数と一覧・モデル順位が出る。購入・外部リンクなし、免責あり', () => {
    state.demo = demo; state.files = []; state.useDemo = true;
    const r0 = demo.races[0];
    location.hash = '#/race/' + r0.race_id; render();
    ok(document.querySelector(`a[href="#/build/${r0.race_id}"]`), '詳細に入口');
    location.hash = '#/build/' + r0.race_id; render();
    let main = document.getElementById('main');
    ok(main.textContent.includes('購入を勧めるものではありません'));
    const boxes = [...main.querySelectorAll('table.pick input[type=checkbox]')];
    eq(boxes.length, r0.horses.length);                          // 馬連・ボックス：1 列
    for (const b of boxes.slice(0, 3)) { b.checked = true; b.dispatchEvent(new Event('change')); }
    main = document.getElementById('main');
    ok(main.textContent.includes('馬連・ボックス：3 点'), main.querySelector('.points') && main.querySelector('.points').textContent);
    eq(main.querySelectorAll('.combos li').length, 3);
    ok(main.querySelector('.combos li').textContent.includes('モデル'));
    ok([...main.querySelectorAll('a')].every((a) => (a.getAttribute('href') || '').startsWith('#')), '外部リンクなし');
    for (const w of ['買い', 'おすすめ', '購入する']) ok(!main.textContent.includes(w), w);
    ok(main.textContent.includes('20歳未満'));
    state.build = null;
  });
  await t('成績：デモは ★5・★4・合算 × 券種の表（架空の数字）と「デモの数字です」', () => {
    state.demo = demo; state.stats = null;
    location.hash = '#/stats'; render();
    const main = document.getElementById('main');
    const txt = main.textContent;
    for (const w of ['デモの数字です', '★5のみ', '★4のみ', '★4＋★5', '参考：旧しきい値', '単勝：本命', '三連単', 'オッズ順で同じ形', '購入を勧めるものではありません']) ok(txt.includes(w), w);
    eq(main.querySelectorAll('table.bets').length, 8);   // 券種の表 4 区分 ＋ 資金配分の表 4 区分
    for (const w of ['買い', 'おすすめ']) ok(!txt.includes(w), w);
  });
  await t('N11：取り込み画面に成績ファイルが出て、それだけを消せる', () => {
    const bak = localStorage.getItem(STATS_KEY);
    try {
      saveStats(JSON.stringify(statsObj)); state.stats = loadStats().stats;
      location.hash = '#/import'; render();
      const main = document.getElementById('main');
      ok(main.textContent.includes('実データの成績'));
      const orig = window.confirm; window.confirm = () => true;
      try {
        const btn = [...main.querySelectorAll('.files button')].find((b) => b.closest('ul').previousElementSibling.textContent.includes('成績ファイル'));
        btn.click();
      } finally { window.confirm = orig; }
      eq(state.stats, null);
      eq(localStorage.getItem(STATS_KEY), null);
    } finally {
      if (bak === null) localStorage.removeItem(STATS_KEY); else localStorage.setItem(STATS_KEY, bak);
      state.stats = null;
    }
  });
  await t('N8：成績欄の券種の表も検査する', () => {
    const d2 = JSON.parse(demoText); d2.backtest.bets[0].segments[0].rows[0].roi = -1;
    eq(validatePredictionText(JSON.stringify(d2)).path, '$.backtest.bets[0].segments[0].rows[0].roi');
    eq(validateStatsText(JSON.stringify({ ...statsObj, bets: [{ period: 'x', segments: [{ key: 'zz', label: 'x', rows: [] }] }] })).path, '$.bets[0].segments[0]');
  });
  await t('資金配分：口数の計算（pipeline/stake.py と同じ規則）', () => {
    eq(allocate([2.0, 5.0, 10.0], 3000).units, [15, 6, 3]);
    eq(allocate([2.0, 5.0, 10.0], 3000, true).units, [17, 8, 5]);
    eq(allocate([1.5, 1.8, 2.0], 3000), { units: [0, 0, 0], ok: false });
    eq(allocate([1.5, 1.8, 2.0], 3000, false, 'drop').units, [0, 0, 15]);
    eq(allocate([1.5, 1.8, 2.0], 3000, true, 'drop').units, [0, 0, 30]);
    eq(allocate([null, 10.0, 20.0], 3000, true).units, [0, 16, 14]);
    eq(allocate([null], 3000).units, [30]);
    const od = [3.3, 3.4, 3.5, 9.9, 12.0, 80.0];
    const u = allocate(od, 3000).units;
    ok(u.every((n, i) => !n || od[i] * 100 * n >= 3000) && 100 * u.reduce((a, b) => a + b, 0) <= 3000);
  });
  await t('資金配分：組み合わせ画面でオッズを入れると口数と合計が出る（購入・リンクなし）', () => {
    state.demo = demo; state.useDemo = true; state.build = null;
    const r0 = demo.races[0];
    location.hash = '#/build/' + r0.race_id; render();
    let boxes = [...document.querySelectorAll('table.pick input[type=checkbox]')];
    for (const b of boxes.slice(0, 3)) { b.checked = true; b.dispatchEvent(new Event('change')); }
    let main = document.getElementById('main');
    ok(main.textContent.includes('予算とオッズから口数を計算する'));
    ok(main.textContent.includes('トリガミ') && main.textContent.includes('購入を勧めるものではありません'));
    const vals = [2.0, 5.0, 10.0];
    for (let i = 0; i < 3; i++) {
      const inp = document.querySelectorAll('table.stake input')[i];
      inp.value = String(vals[i]); inp.dispatchEvent(new Event('change'));
    }
    main = document.getElementById('main');
    const cells = [...main.querySelectorAll('table.stake tbody tr')].map((tr) => tr.children[2].textContent);
    eq(cells, ['17口', '8口', '5口']);                       // W3：初期設定は L1（残りを足す）
    ok(main.textContent.includes('合計 3,000円'));
    ok([...main.querySelectorAll('a')].every((a) => (a.getAttribute('href') || '').startsWith('#')));
    state.build = null;
  });
  await t('W1：「当たったとき」は整数で計算（1.2倍×3口＝360円）。1.0〜200.0倍×1〜300口で 1 円もずれない', () => {
    eq(payoutYen(1.2, 3), 360);
    eq(payoutYen(12.3, 3), 3690);
    let bad = 0;
    for (let t = 10; t <= 2000; t++) for (let u = 1; u <= 300; u++) if (payoutYen(t / 10, u) !== t * u * 10) bad++;
    eq(bad, 0);
    state.demo = demo; state.useDemo = true; state.build = null;
    const r0 = demo.races[0];
    location.hash = '#/build/' + r0.race_id; render();
    [...document.querySelectorAll('.chips button')].find((x) => x.textContent === '単勝').click();
    const pk = document.querySelector('table.pick tbody input[type=checkbox]');
    pk.checked = true; pk.dispatchEvent(new Event('change'));
    const bi = document.querySelector('.stakebox input[type=number]');
    bi.value = '300'; bi.dispatchEvent(new Event('change'));
    const oi = document.querySelector('table.stake input');
    oi.value = '1.2'; oi.dispatchEvent(new Event('change'));
    const tr = document.querySelector('table.stake tbody tr');
    eq([tr.children[2].textContent, tr.children[4].textContent], ['3口', '360円']);   // 以前は 359円
    state.build = null;
  });
  await t('W2：予算の範囲外・空欄・端数は知らせる（範囲外は前の予算のまま）', () => {
    eq(budgetOf('5000', 3000), { budget: 5000, msg: '' });
    for (const raw of ['50', '20000000', '', 'abc', '-100']) {
      const r = budgetOf(raw, 3000);
      eq(r.budget, 3000); ok(r.msg.includes('前の 3,000円 のまま'), raw);
    }
    const f = budgetOf('3050', 3000); eq(f.budget, 3000); ok(f.msg.includes('切り捨て'));
    state.demo = demo; state.useDemo = true; state.build = null;
    const r0 = demo.races[0];
    location.hash = '#/build/' + r0.race_id; render();
    for (const b of [...document.querySelectorAll('table.pick input[type=checkbox]')].slice(0, 3)) { b.checked = true; b.dispatchEvent(new Event('change')); }
    const bi = document.querySelector('.stakebox input[type=number]');
    bi.value = '50'; bi.dispatchEvent(new Event('change'));
    const msg = document.querySelector('.budgetmsg');
    ok(msg && msg.textContent.includes('範囲外'));
    eq(state.build.budget, 3000);
    state.build = null;
  });
  await t('V1：三連複の流しで軸が2頭そろうと、ほかの馬の軸は選べず、説明が出る（知らせなしに外さない）', () => {
    state.demo = demo; state.useDemo = true; state.build = null;
    const r0 = demo.races[0];
    location.hash = '#/build/' + r0.race_id; render();
    [...document.querySelectorAll('.chips button')].find((x) => x.textContent === '三連複').click();
    [...document.querySelectorAll('.chips button')].find((x) => x.textContent === '流し').click();
    const axisBox = (i) => document.querySelectorAll('table.pick tbody tr')[i].children[1].querySelector('input');
    for (const i of [0, 1]) { const b = axisBox(i); b.checked = true; b.dispatchEvent(new Event('change')); }
    eq(state.build.axis.length, 2);
    const third = axisBox(2);
    ok(third.disabled, '3頭目の軸は選べない');
    third.dispatchEvent(new Event('change'));               // 無理に押しても外れない
    eq(state.build.axis.length, 2);
    ok(document.querySelector('.axisnote').textContent.includes('軸は 2 頭まで'));
    state.build = null;
  });
  await t('V2：デモの架空の数字は互いに合う（単勝の的中率＝本命の1着率、複勝＝複勝率、合算＝★5＋★4、単勝・複勝はトリガミ0、購入額＝買ったレース×3,000円）', () => {
    const bl = demo.backtest.bets[0].segments; const sk = demo.backtest.stake[0].segments;
    const seg = (a, k) => a.find((s) => s.key === k);
    const row = (s, b, basis) => s.rows.find((r) => r.bet === b && (!basis || r.basis === basis));
    for (const s of bl) {
      eq(row(s, 'tan', 'model').hit_rate, s.honmei_win_rate);
      eq(row(s, 'fuku', 'model').hit_rate, s.honmei_place_rate);
      for (const r of s.rows) ok(r.roi_ci_low <= r.roi && r.roi <= r.roi_ci_high && r.n_races === s.n_races, s.key + r.bet);
    }
    eq(seg(bl, 's45').n_races, seg(bl, 's5').n_races + seg(bl, 's4').n_races);
    for (const s of sk) {
      for (const r of s.rows) {
        ok(Math.abs(r.pay_yen / r.cost_yen - r.roi) < 1e-4, s.key + r.bet);
        if (r.bet === 'tan' || r.bet === 'fuku') { eq(r.n_trigami, 0); eq(r.cost_yen, (r.n_races - r.n_skipped) * 3000); }
        ok(r.cost_yen <= (r.n_races - r.n_skipped) * 3000);
        const b = row(seg(bl, s.key), r.bet, 'model');
        eq(r.n_races, b.n_races);
        if (r.bet === 'tan' || r.bet === 'fuku') eq(r.hit_rate, b.hit_rate);
      }
      for (const b of ['tan', 'fuku', 'umaren', 'umatan', 'trio', 'tri']) {
        eq(row(seg(sk, 's45'), b).cost_yen, row(seg(sk, 's5'), b).cost_yen + row(seg(sk, 's4'), b).cost_yen);
        eq(row(seg(sk, 's45'), b).pay_yen, row(seg(sk, 's5'), b).pay_yen + row(seg(sk, 's4'), b).pay_yen);
      }
    }
  });
  await t('資金配分：成績画面に表（デモは架空）・トリガミの注記', () => {
    state.stats = null; location.hash = '#/stats'; render();
    const txt = document.getElementById('main').textContent;
    for (const w of ['資金配分の成績', '架空データ', 'トリガミ', '見送り']) ok(txt.includes(w), w);
    const d2 = JSON.parse(demoText); d2.backtest.stake[0].budget = 10;
    eq(validatePredictionText(JSON.stringify(d2)).path, '$.backtest.stake[0].budget');
  });
  await t('N14：入口は読み込みに失敗したとき案内を出す（動的 import と catch）', async () => {
    const src = await (await fetch('./js/main.js', { cache: 'no-store' })).text();
    ok(src.includes("import('./app.js')") && src.includes('.catch('));
  });

  // 5b. 04_test_report の指摘の再現テスト
  await t('B3：generated_at が数値の保存データは起動時に消す', async () => {
    const id = await sha256Hex(demoText);
    localStorage.setItem(KEY, JSON.stringify([{ id, imported_at: 'x', generated_at: 123, dates: ['2026-11-22'], data: demo }]));
    const r = loadFiles();
    eq([r.files.length, r.removed], [0, 1]);
  });
  await t('B3：壊れた保存データが画面に届いても、取り込み画面に「消す」ボタンと免責が出る', () => {
    state.files = [{ id: 'z'.repeat(64), imported_at: 'x', generated_at: 123, dates: null, data: { races: null } }];
    state.useDemo = true;
    location.hash = '#/import';
    render();
    const main = document.getElementById('main');
    ok([...main.querySelectorAll('button')].some((b) => b.textContent.includes('すべての予想と成績ファイルを端末から消す')), '全部消すボタン');
    ok(main.textContent.includes('20歳未満'), '免責');
    state.files = [];
  });
  await t('L1：top_reasons が配列でない JSON は E_FIELD', () => {
    const o = JSON.parse(demoText); o.races[0].horses[0].top_reasons = 1;
    const r = validatePredictionText(JSON.stringify(o));
    eq([r.ok, r.code, r.path], [false, 'E_FIELD', '$.races[0].horses[0].top_reasons']);
    const o2 = JSON.parse(demoText); o2.races[0].horses[0].extras = { x: 3 };
    eq(validatePredictionText(JSON.stringify(o2)).code, 'E_FIELD');
  });
  await t('L2：壊れた URL でも「見つかりません」と免責が出る', () => {
    state.demo = demo; state.useDemo = true;
    location.hash = '#/race/%E0%A4%A';
    render();
    const txt = document.getElementById('main').textContent;
    ok(txt.includes('レースが見つかりません'));
    ok(txt.includes('的中を保証するものではありません'));
  });
  await t('L3：取り込み成功のメッセージが画面の作り直しのあとも出る', () => {
    state.flash = '取り込みました（テスト）。';
    location.hash = '#/import';
    render();
    ok(document.getElementById('main').textContent.includes('取り込みました（テスト）。'));
    eq(state.flash, '');
  });

  // 5c. 実戦の記録（keiba-record/v1、2026-11-21）
  const savedRec = (() => { try { return localStorage.getItem(RECORD_KEY); } catch (e) { return null; } })();
  const demoRec = demo.demo_record;
  const recText = JSON.stringify(demoRec);
  const realRec = () => { const o = JSON.parse(recText); o.kind = 'record'; o.source = 'テスト（実戦の記録）'; return o; };
  await t('記録：デモ JSON に架空の記録（kind=demo・2099年・馬名はデモ）があり、検査に通る', () => {
    ok(demoRec && demoRec.kind === 'demo', 'demo_record');
    const r = validateRecordText(recText); ok(r.ok, `${r.code} ${r.path}`);
    ok(demoRec.races.every((x) => x.date.startsWith('2099') && x.honmei_name.startsWith('デモ')));
    ok(!('summary' in demoRec), 'デモに集計は入れない（明細から計算）');
  });
  await t('記録の検査：形・範囲・食い違い・後出し・並び・大きさを止める', () => {
    const bad = (fn) => { const o = JSON.parse(recText); fn(o); return validateRecordText(JSON.stringify(o)); };
    eq(bad((o) => { o.schema = 'x'; }).code, 'E_SCHEMA');
    eq(bad((o) => { o.races[0].stars = 6; }).path, '$.races[0].stars');
    const i = demoRec.races.findIndex((x) => x.bets.tri);
    eq(bad((o) => { o.races[i].bets.tri.cost = 700; }).path, `$.races[${i}].bets.tri.cost`);
    const j = demoRec.races.findIndex((x) => x.status === 'ok' && x.honmei_finish !== 1 && x.bets.tan);
    eq(bad((o) => { o.races[j].bets.tan.pay = 500; }).path, `$.races[${j}].bets.tan`);
    eq(bad((o) => { o.days[0].pred_generated_at = o.days[0].date + 'T10:00:00+09:00'; }).code, 'E_LATE');
    eq(bad((o) => { o.races.reverse(); }).code, 'E_ORDER');
    eq(bad((o) => { o.races.pop(); }).path, `$.days[${demoRec.days.length - 1}].n_recorded`);
    const k = demoRec.races.findIndex((x) => x.status === 'ok');
    eq(bad((o) => { o.races[k].status = 'refund'; }).code, 'E_CONSIST');
    eq(bad((o) => { o.races[0].honmei_name = 'あ'.repeat(21); }).path, '$.races[0].honmei_name');
    eq(validateRecordText('{"schema":').code, 'E_PARSE');
    eq(validateRecordText(' '.repeat(5000001)).code, 'E_SIZE');
    eq(validateRecordText(null).ok, false);
  });
  await t('記録の集計：明細から計算し直す（返還・払戻なしは数えない、★4＋★5＝★5＋★4）', () => {
    const base = { date: '2099-01-01', venue_code: '05', post_time: '10:00', partners: [2, 3, 4], honmei_umaban: 1, honmei_name: 'デモ', n_starters: 10 };
    const B = (tan, fuku) => ({ tan, fuku, umaren: { cost: 300, pay: 0 }, umatan: null, trio: { cost: 300, pay: 900 }, tri: { cost: 600, pay: 0 } });
    const rs = [
      { ...base, race_id: '209901010501', race_no: 1, stars: 5, status: 'ok', honmei_status: '完走', honmei_finish: 1, bets: B({ cost: 100, pay: 250 }, { cost: 100, pay: 120 }) },
      { ...base, race_id: '209901010502', race_no: 2, stars: 4, status: 'ok', honmei_status: '完走', honmei_finish: 3, bets: B({ cost: 100, pay: 0 }, { cost: 100, pay: 180 }) },
      { ...base, race_id: '209901010503', race_no: 3, stars: 5, status: 'refund', honmei_status: '取消', honmei_finish: null, bets: { tan: null, fuku: null, umaren: null, umatan: null, trio: null, tri: null } },
      { ...base, race_id: '209901010504', race_no: 4, stars: 2, status: 'ok', honmei_status: '中止', honmei_finish: null, bets: B({ cost: 100, pay: 0 }, { cost: 100, pay: 0 }) },
    ];
    const s = summarizeRecord(rs);
    eq([s.s5.n_races, s.s5.n_refund, s.s4.n_races, s.s45.n_races, s.all.n_races], [1, 1, 1, 2, 3]);
    eq([s.all.n_win, s.all.n_place], [1, 2]);
    eq(s.all.bets.tan, { n_races: 3, n_hit: 1, hit_rate: 1 / 3, cost_yen: 300, pay_yen: 250, roi: 250 / 300 });
    eq(s.all.bets.umatan.n_races, 0); eq(s.all.bets.umatan.roi, null);
    eq(s.s45.bets.fuku.pay_yen, 300);
    eq(inPlace({ honmei_finish: 3, n_starters: 7 }), false);   // 7 頭以下は 2 着まで
    const d = summarizeRecord(demoRec.races);
    for (const b of ['tan', 'fuku', 'umaren', 'umatan', 'trio', 'tri']) {
      eq(d.s45.bets[b].cost_yen, d.s5.bets[b].cost_yen + d.s4.bets[b].cost_yen, b);
      eq(d.s45.bets[b].n_hit, d.s5.bets[b].n_hit + d.s4.bets[b].n_hit, b);
    }
    eq(d.all.bets.tan.n_hit, d.all.n_win);
    eq(d.all.bets.fuku.n_hit, d.all.n_place);
  });
  await t('記録の保存：実データの記録は保存・読み込みでき、デモの記録・壊れたものは保存しない／起動時に消す', () => {
    try {
      eq(isRecordText(recText), true); eq(isRecordText(demoText), false);
      eq(saveRecord(recText).ok, false);                        // kind=demo は取り込まない
      const r = saveRecord(JSON.stringify(realRec()));
      ok(r.ok); eq(loadRecord().record.races.length, demoRec.races.length);
      eq(saveRecord('{"schema":"keiba-record/v1"}').ok, false);
      eq(loadRecord().record.races.length, demoRec.races.length);  // 壊れたファイルでは今の記録を上書きしない
      localStorage.setItem(RECORD_KEY, '{"schema":"keiba-record/v1","kind":"record"}');
      eq(loadRecord(), { record: null, removed: 1 });
      eq(localStorage.getItem(RECORD_KEY), null);
    } finally {
      if (savedRec === null) localStorage.removeItem(RECORD_KEY); else localStorage.setItem(RECORD_KEY, savedRec);
    }
  });
  await t('記録の画面：デモの記録が成績画面に出る（区分・券種・期間・日ごと→明細・少ないときの注意・免責）', () => {
    state.demo = demo; state.demoRecord = demoRec; state.record = null; state.stats = null; state.recSeg = 's45';
    location.hash = '#/stats'; render();
    const main = document.getElementById('main');
    const txt = main.textContent;
    for (const w of ['実戦の記録', 'デモの記録', '★4＋★5', '全体', '1着率', '3着以内率', '回収率', '三連単（6点）', '期間：2099-11-01〜2099-11-16',
      'レース数が少なく、偶然で大きく上下します', '購入を勧めるものでもありません', '20歳未満']) ok(txt.includes(w), w);
    ok(!txt.includes('2026年検証'), '成績ファイルなしでは 2026 年を並べない');
    eq(main.querySelectorAll('details.recday').length, demoRec.days.length);
    eq(main.querySelectorAll('details.recrace').length, demoRec.races.length);
    ok(txt.includes('取消（返還）'));
    eq(main.querySelectorAll('table.bets').length, 8);
    for (const w of ['買い', 'おすすめ']) ok(!txt.includes(w), w);
    ok([...main.querySelectorAll('a')].every((a) => (a.getAttribute('href') || '').startsWith('#')), '外部リンクなし');
    const S = summarizeRecord(demoRec.races);
    ok(txt.includes(`${S.s45.bets.tan.n_hit}/${S.s45.bets.tan.n_races}`));
    [...main.querySelectorAll('.recbox .chips button')].find((b) => b.textContent === '全体').click();
    eq(state.recSeg, 'all');
    ok(document.getElementById('main').textContent.includes(`全体：${S.all.n_races} レース`));
    state.recSeg = 's45';
  });
  await t('記録の画面：取り込んだ記録は「取り込んだ実戦の記録」。成績ファイル（実データ）があるときだけ 2026 年の検証を並べる', () => {
    const rec = realRec(); rec.races[0].honmei_name = '<img src=x>';
    state.record = rec;
    location.hash = '#/stats'; render();
    let main = document.getElementById('main');
    ok(main.textContent.includes('取り込んだ実戦の記録')); ok(!main.textContent.includes('デモの記録（架空'));
    eq(main.querySelectorAll('img').length, 0); ok(main.textContent.includes('<img src=x>'));
    ok(!main.textContent.includes('2026年検証'));
    const seg = (key, rate) => ({ key, label: key, n_races: 50, honmei_win_rate: 0.3, honmei_place_rate: rate, rows: [{ bet: 'tan', basis: 'model', n_races: 50, hit_rate: 0.3, roi: 0.777 }] });
    state.stats = { ...statsObj, model_version: rec.model_version, bets: [{ period: '2026年の検証（テスト）', segments: [seg('s5', 0.6111), seg('s4', 0.5222), seg('s45', 0.5666)] }] };
    render(); main = document.getElementById('main');
    for (const w of ['参考：2026年検証の3着以内率', '56.7%', '参考：2026年検証の回収率', '77.7%', '2026年の検証（テスト）']) ok(main.textContent.includes(w), w);
    state.stats = { ...state.stats, kind: 'demo' };
    render();
    ok(!document.getElementById('main').textContent.includes('参考：2026年検証'), 'デモの成績ファイルでは並べない');
    state.stats = null; state.record = null;
  });
  // 5d. 3周目：モデルの版（M3・M4）とレース名の欠け（Z1）
  const twoVer = () => {
    const o = realRec();
    const half = Math.ceil(o.days.length / 2);
    o.model_version = 'm1-20261119';
    o.days.forEach((d, i) => { if (i >= half) d.model_version = 'm2-20261122'; });   // 前半は欄なし＝記録全体の版（v1）
    return o;
  };
  await t('Z1：レース名の欠け（"nan" など）は空として扱う', () => {
    for (const s of ['nan', 'NaN', ' none ', '<NA>', '', null, 5]) eq(raceName({ race_name: s }), '', String(s));
    eq(raceName({ race_name: ' ジャパンC ' }), 'ジャパンC');
    eq(raceName(null), '');
  });
  await t('Z1：race_name が "nan" の予想でも一覧・詳細に「nan」と出ない', () => {
    const d = JSON.parse(demoText); d.races[0].race_name = 'nan';
    state.demo = d; state.files = []; state.useDemo = true; state.dateSel = d.races[0].date; state.onlyHigh = false;
    location.hash = '#/races'; render();
    ok(!/\bnan\b/i.test(document.getElementById('main').textContent), '一覧');
    location.hash = '#/race/' + d.races[0].race_id; render();
    ok(!/\bnan\b/i.test(document.getElementById('main').textContent), '詳細');
    state.demo = demo;
  });
  await t('M3：モデルの版の表示名（v1・v2・不明）', () => {
    eq(verLabel('m2-20261122'), '2周目のモデル（v2・m2-20261122）');
    eq(verLabel('m1-20261119'), '1周目のモデル（v1・m1-20261119）');
    eq(verLabel('x'), 'モデル x'); eq(verLabel(undefined), 'モデル不明'); eq(verLabel(3), 'モデル不明');
  });
  await t('M3：model_ver は v1・v2 だけ（予想・成績とも。無いのは古いファイルとして通す）', () => {
    for (const [v, good] of [['v1', true], ['v2', true], ['v3', false], [2, false]]) {
      eq(validatePredictionText(JSON.stringify({ ...demo, model_ver: v })).ok, good, 'pred ' + v);
      eq(validateStatsText(JSON.stringify({ ...statsObj, model_ver: v })).ok, good, 'stats ' + v);
    }
    ok(validatePredictionText(demoText).ok); ok(validateStatsText(JSON.stringify(statsObj)).ok);
  });
  await t('M3：成績の版と予想の版が違うと分かる（同じなら注意なし）', () => {
    eq(statsVersionMismatch({ model_version: 'm1-a' }, { kind: 'predictions', model_version: 'm2-b' }), { stats: 'm1-a', pred: 'm2-b' });
    eq(statsVersionMismatch({ model_version: 'm2-b' }, { kind: 'predictions', model_version: 'm2-b' }), null);
    eq(statsVersionMismatch({ model_version: 'm2-b' }, null), null);
    const d = JSON.parse(demoText); d.model_version = 'm2-20261122'; d.kind = 'predictions';
    state.files = [{ name: 'yosou_test.json', data: d }]; state.useDemo = false; state.record = null;
    state.stats = { ...statsObj, model_version: 'm1-20261119', model_ver: 'v1' };
    location.hash = '#/stats'; render();
    let txt = document.getElementById('main').textContent;
    ok(txt.includes('この成績のモデル：1周目のモデル（v1・m1-20261119）'));
    ok(document.querySelector('#main .verwarn') && txt.includes('今の予想のモデルの成績ではありません'));
    state.stats = { ...state.stats, model_version: 'm2-20261122', model_ver: 'v2' }; render();
    txt = document.getElementById('main').textContent;
    ok(txt.includes('2周目のモデル（v2・m2-20261122）')); eq(document.querySelector('#main .verwarn'), null);
    state.stats = null; state.files = []; state.useDemo = true;
  });
  await t('M3：成績ファイルが無くても、v2 の予想ファイルの成績（backtest）を出す', () => {
    const d = JSON.parse(demoText); d.model_version = 'm2-20261122'; d.model_ver = 'v2'; d.kind = 'predictions';
    d.backtest = { ...d.backtest, stats_source: 'real' };
    state.files = [{ name: 'yosou_test.json', data: d }]; state.useDemo = false; state.stats = null; state.record = null;
    const S = statsSource();
    eq([S.real, S.from, S.model_version], [true, 'pred', 'm2-20261122']);
    d.backtest.stats_source = 'demo';
    eq(statsSource().from, 'demo', '実データでない成績は使わない');
    state.files = []; state.useDemo = true;
  });
  await t('M4：記録の日ごとの版（欄なしは記録全体の版）・版ごとに分ける', () => {
    const o = twoVer();
    eq(dayVersion({}, o), 'm1-20261119'); eq(dayVersion({ model_version: 'm2-x' }, o), 'm2-x');
    eq(versionsOf(o), ['m1-20261119', 'm2-20261122']);
    const a = filterByVersion(o, 'm1-20261119'), b = filterByVersion(o, 'm2-20261122');
    eq(a.days.length + b.days.length, o.days.length);
    eq(a.races.length + b.races.length, o.races.length);
    ok(b.races.every((r) => b.days.some((d) => d.date === r.date)));
    eq(filterByVersion(o, 'all'), o);
    ok(validateRecordText(JSON.stringify(o)).ok, '版の欄つきの記録も検査に通る');
    const bad = JSON.parse(JSON.stringify(o)); bad.days[0].model_version = 'x'.repeat(41);
    eq(validateRecordText(JSON.stringify(bad)).ok, false);
    const bad2 = JSON.parse(JSON.stringify(o)); bad2.days[0].bets_scheme_sha256 = 'XYZ';
    eq(validateRecordText(JSON.stringify(bad2)).ok, false);
  });
  await t('M4：記録の画面は版ごとに切り替えられ、混ぜた合計は「すべて」のときだけ（注意つき）', () => {
    const o = twoVer();
    state.demo = demo; state.record = o; state.recVer = null; state.stats = null; state.recSeg = 'all';
    location.hash = '#/stats'; render();
    let main = document.getElementById('main');
    eq(state.recVer, 'm2-20261122', '既定は最後の版');
    const b = filterByVersion(o, 'm2-20261122');
    eq(main.querySelectorAll('details.recday').length, b.days.length);
    ok(main.textContent.includes('この記録のモデル：2周目のモデル（v2・m2-20261122）'));
    const btn = (label) => [...main.querySelectorAll('.recbox .chips button')].find((x) => x.textContent.startsWith(label));
    btn('1周目').click(); main = document.getElementById('main');
    eq(state.recVer, 'm1-20261119');
    eq(main.querySelectorAll('details.recday').length, o.days.length - b.days.length);
    btn('すべて').click(); main = document.getElementById('main');
    eq(main.querySelectorAll('details.recday').length, o.days.length);
    ok(main.textContent.includes('モデルの版が違う日をまとめた合計です'));
    state.record = null; state.recVer = null; state.recSeg = 's45';
  });
  await t('記録の取り込み画面：記録が出て、それだけを消せる（予想・成績ファイルは残る）', () => {
    try {
      saveRecord(JSON.stringify(realRec())); state.record = loadRecord().record;
      location.hash = '#/import'; render();
      const main = document.getElementById('main');
      ok(main.textContent.includes('実戦の記録（record.json）'));
      ok(main.textContent.includes(`${demoRec.days.length}日・${demoRec.races.length}レース`));
      const orig = window.confirm; window.confirm = () => true;
      try {
        const btn = [...main.querySelectorAll('.files button')].find((b) => b.closest('ul').previousElementSibling.textContent.includes('実戦の記録'));
        btn.click();
      } finally { window.confirm = orig; }
      eq(state.record, null); eq(localStorage.getItem(RECORD_KEY), null);
      eq(demoRecordOf({ demo_record: { ...demoRec, races: 'x' } }), null);   // 壊れたデモの記録は使わない
    } finally {
      if (savedRec === null) localStorage.removeItem(RECORD_KEY); else localStorage.setItem(RECORD_KEY, savedRec);
      state.record = null;
    }
  });

  // 5c. 「4・5番人気」タブ（N45）
  const n45Text = await (await fetch('./data/demo-n45.json', { cache: 'no-cache' })).text();
  const n45Demo = JSON.parse(n45Text);
  const savedN45 = (() => { try { return localStorage.getItem(N45_KEY); } catch (e) { return null; } })();
  const okRace = (o) => o.races.find((r) => r.status === 'ok' && r.axis.ok);
  const mut = (fn) => { const o = JSON.parse(n45Text); fn(o); return validateN45Text(JSON.stringify(o)); };
  await t('N45：デモ JSON が検査に通る・demo=true・免責あり', () => {
    const r = validateN45Text(n45Text); ok(r.ok, `${r.code} ${r.path}`);
    eq(n45Demo.demo, true); ok(n45Demo.disclaimer.includes('購入を勧め'));
    ok(n45Demo.races.some((r) => r.status === 'ok' && r.axis.ok) && n45Demo.races.some((r) => r.status === 'ok' && !r.axis.ok) && n45Demo.races.some((r) => r.status === 'none'));
  });
  await t('N45：壊れた JSON・schema 違い・確率 1.2・axis.rank=3・combo 不正・並び違い・重複・rank 4 が2頭・印の不正（Python と同じコード）', () => {
    eq(validateN45Text('{').code, 'E_PARSE');
    eq(mut((o) => { o.schema = 'keiba/v1'; }).code, 'E_SCHEMA');
    eq(mut((o) => { o.asof = 'final'; }).code, 'E_SCHEMA');
    const p = mut((o) => { okRace(o).horses[0].p_top3 = 1.2; }); eq(p.code, 'E_PROB'); ok(p.path.endsWith('.p_top3'), p.path);
    eq(mut((o) => { okRace(o).axis.rank = 3; }).code, 'E_AXIS');
    eq(mut((o) => { Object.values(okRace(o).bets)[0].points[0].combo = '1-2'; }).code, 'E_COMBO');
    eq(mut((o) => { const x = okRace(o).bets.umaren.points[0]; x.combo = x.combo.split('-').reverse().join('-'); }).code, 'E_COMBO');
    eq(mut((o) => { const b = okRace(o).bets.umaren; b.points[1].combo = b.points[0].combo; }).code, 'E_COMBO');
    eq(mut((o) => { const r = okRace(o); r.horses[0].rank = r.horses[0].rank !== 4 ? 4 : 1; }).code, 'E_RANK');
    eq(mut((o) => { Object.values(okRace(o).bets)[0].points[0].chuana = 'x'; }).code, 'E_CHUANA');
    eq(validateN45Text(' '.repeat(5000001)).code, 'E_SIZE');
    eq(validateN45Text(null).ok, false);
  });
  await t('N45：デモは取り込めない・実データの形は保存でき、起動時に項目ごとに検査', () => {
    try {
      eq(saveN45(n45Text).ok, false);
      const real = JSON.parse(n45Text); real.demo = false;
      const r = saveN45(JSON.stringify(real)); ok(r.ok);
      eq(loadN45().file.data.races.length, real.races.length);
      localStorage.setItem(N45_KEY, '{壊れた'); eq(loadN45().removed, 1); eq(localStorage.getItem(N45_KEY), null);
      localStorage.setItem(N45_KEY, JSON.stringify({ imported_at: 5, data: real })); eq(loadN45().removed, 1);
      const bad = JSON.parse(JSON.stringify(real)); okRace(bad).horses[0].p_win = -1;
      localStorage.setItem(N45_KEY, JSON.stringify({ imported_at: 'x', data: bad })); eq(loadN45().removed, 1);
      localStorage.setItem(N45_KEY, JSON.stringify({ imported_at: 'x', data: n45Demo })); eq(loadN45().removed, 1);   // デモの保存は消す
    } finally { clearN45(); }
  });
  await t('N45：一覧に免責・軸にできるレース・見送り・成績（候補と基準1・基準2を同じ大きさで）', () => {
    n45.demo = n45Demo; n45.file = null; n45.useDemo = false; n45.date = '2026-12-05';
    location.hash = '#/n45'; render();
    const main = document.getElementById('main');
    const txt = main.textContent;
    for (const w of ['分析の補助で、購入を勧めたり的中を約束するものではありません', '軸にできる', '見送り', '基準1', '基準2', '95%区間', '最大の当たり 1 回を除く', 'デモ', '一部の券種だけ軸あり']) ok(txt.includes(w), w);
    ok(main.querySelectorAll('#n45list .racecard').length >= 1);
    ok(main.querySelectorAll('#n45partial .racecard').length >= 1);
    const tbls = main.querySelectorAll('.n45ptbl');
    eq(tbls.length, 4);
    for (const tb of tbls) for (const tr of tb.querySelectorAll('tr')) eq(tr.children.length, 3);
  });
  await t('N45：下のタブに「4・5番人気」がある（index.html、2 行・読み上げは 4・5番人気）', async () => {
    const html = await (await fetch('./index.html', { cache: 'no-cache' })).text();
    ok(html.includes('<a href="#/n45" aria-label="4・5番人気">4・5<br>番人気</a>'));
  });
  await t('N45：日付を切り替えると一覧が変わる', () => {
    n45.demo = n45Demo; location.hash = '#/n45'; render();
    const chips = [...document.querySelectorAll('#main .chip')];
    ok(chips.length === 2);
    chips[0].click();
    eq(n45.date, [...new Set(n45Demo.races.map((r) => r.date))].sort()[0]);
  });
  await t('N45：レース詳細に ✓/✗ の条件・相手の人気と確率・買い目・中穴の印・推定払戻', () => {
    n45.demo = n45Demo;
    const r = okRace(n45Demo);
    location.hash = '#/n45/race/' + r.race_id; render();
    const main = document.getElementById('main');
    const txt = main.textContent;
    for (const w of ['軸にできる理由', '✓', '3着以内', '2着以内', '1着', '馬連', '三連単', '推定', '前日', '基準オッズ']) ok(txt.includes(w), w);
    ok(main.querySelectorAll('.n45cond').length === r.conditions.length);
    ok(main.querySelectorAll('.n45h').length === r.horses.length);
    ok(main.querySelectorAll('.n45h.axis').length === 1);
    ok([...main.querySelectorAll('.n45pts .pm')].every((x) => ['安い', '中穴', '大穴', '不明'].includes(x.textContent)));
    ok(txt.includes('20歳未満'));
  });
  await t('N45：見送りのレースは理由を出し、落ちない／無いレースは「見つかりません」', () => {
    n45.demo = n45Demo;
    const r = n45Demo.races.find((x) => x.status === 'ok' && !x.axis.ok);
    location.hash = '#/n45/race/' + r.race_id; render();
    ok(document.getElementById('main').textContent.includes('軸にできない'));
    location.hash = '#/n45/race/000000000000'; render();
    ok(document.getElementById('main').textContent.includes('見つかりません'));
  });
  await t('N45：馬名・レース名は textContent（HTML として解釈しない）', () => {
    const o = JSON.parse(n45Text);
    const r = okRace(o);
    r.name = '<img src=x id=xssA>'; r.horses[0].name = '<script id=xssB>bad()</script>';
    eq(validateN45Text(JSON.stringify(o)).ok, true);
    n45.demo = o;
    location.hash = '#/n45/race/' + r.race_id; render();
    const main = document.getElementById('main');
    eq(main.querySelector('#xssA'), null); eq(main.querySelector('#xssB'), null);
    ok(main.textContent.includes('<img src=x id=xssA>'));
    n45.demo = n45Demo;
  });
  await t('N45：取り込み画面に 4・5番人気の欄、全部消すで N45 も消える', () => {
    const real = JSON.parse(n45Text); real.demo = false;
    const keep = Object.fromEntries([KEY, STATS_KEY, RECORD_KEY].map((k) => [k, localStorage.getItem(k)]));   // 端末の保存データを守る
    try {
      const r = saveN45(JSON.stringify(real)); n45.file = r.file;
      location.hash = '#/import'; render();
      ok(document.getElementById('main').textContent.includes('4・5番人気の予想'));
      clearAll();
      eq(localStorage.getItem(N45_KEY), null);
    } finally {
      n45.file = null; clearN45();
      for (const [k, v] of Object.entries(keep)) { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); }
    }
  });
  await t('N45：データが無いときも免責と案内を出して落ちない', () => {
    n45.demo = null; n45.file = null; location.hash = '#/n45'; render();
    const txt = document.getElementById('main').textContent;
    ok(txt.includes('データがありません') && txt.includes('購入を勧め'));
    n45.demo = n45Demo;
  });
  // ---- 2周目（15 章）。期待値は docs/ninki45_expected_values.json の round2 の写し（app/expected_n45.json、架空の値だけ）
  const r2 = await (await fetch('./expected_n45.json', { cache: 'no-cache' })).json();
  const grp = (o, g, differs) => o.races.find((r) => r.group === g && (differs === undefined || r.bets.umatan.axis_differs === differs));
  await t('N45 2周目：デモは v2・凍結と同じ形（主な券種 三連単・τ 33.36%）・main／partial／skip／対象外・馬単だけ軸が違うレースがある', () => {
    eq(n45Demo.schema, 'keiba-n45/v2'); eq(n45Demo.main_bet, 'sanrentan');
    eq(n45Demo.schemes.umatan.axis_rule, 'q70-G0'); eq(n45Demo.schemes.sanrentan.candidate, 'SA2_3-q70-G1-M1-eN');
    eq(pctN(n45Demo.axis_rule.tau, 2), '33.36%');
    ok(grp(n45Demo, 'main') && grp(n45Demo, 'partial') && grp(n45Demo, 'skip') && grp(n45Demo, 'main', true) && n45Demo.races.some((r) => r.status === 'none'));
    for (const s of Object.values(n45Demo.performance.validation_2026.by_bet)) ok(s.recovery < 1, '2026 側は 100% 未満');
  });
  await t('N45 2周目 T-H1-3：条件の行の文（丸めない確率・τ ちょうど上／わずかに下）', () => {
    const tau = r2.tau.q70;
    for (const c of r2.races) eq(condLine({ key: 'p_top3', value: c.p4, need: r2.need_text.p_top3, ok: c.p4 >= tau }), c.p_top3_line_axis4, c.name);
    eq(condLine({ key: 'unstable', value: 0, need: r2.need_text.unstable, ok: true }), '0 個（条件 0 個）');
    eq(condLine({ key: 'n_declared', value: 14, need: r2.need_text.n_declared, ok: true }), '14 頭（条件 16 頭以下）');
    eq(condLine({ key: 'top3_share', value: 0.5712, need: r2.need_text.top3_share, ok: true }), '57.1%（条件 55.0% 以上）');
  });
  await t('N45 2周目 T-H1-4：V1〜V10（Python と同じコード）', () => {
    const v1 = mut((o) => { o.schema = 'keiba-n45/v1'; }); eq([v1.code, v1.path], ['E_OLD_SCHEMA', '$.schema']);
    eq(mut((o) => { grp(o, 'main').bets.umatan.axis_rule = 'q70-G1'; }).code, 'E_AXIS');
    eq(mut((o) => { grp(o, 'partial').bets.umatan.axis_rank = 5; }).code, 'E_AXIS');
    eq(mut((o) => { grp(o, 'partial').bets.sanrentan.buy = true; }).code, 'E_AXIS');
    eq(mut((o) => { const b = grp(o, 'partial').bets.umatan; b.buy = true; b.axis_rank = null; b.axis_umaban = null; }).code, 'E_AXIS');
    eq(mut((o) => {
      const r = grp(o, 'main'); const b = r.bets.umaren; const um = b.axis_umaban;
      const others = r.horses.map((h) => h.umaban).filter((u) => u !== um).sort((a, c) => a - c);
      const used = new Set(b.points.map((x) => x.combo));
      for (const a of others) for (const c of others) { const cb = `${String(a).padStart(2, '0')}-${String(c).padStart(2, '0')}`; if (a < c && !used.has(cb)) { b.points[0].combo = cb; return; } }
    }).code, 'E_COMBO');
    eq(mut((o) => { const r = grp(o, 'main'); r.axis.rank = 9 - r.axis.rank; r.axis.umaban = r.horses.find((h) => h.rank === r.axis.rank).umaban; }).code, 'E_AXIS');
    eq(mut((o) => { grp(o, 'skip').group = 'main'; }).code, 'E_AXIS');
    eq(mut((o) => { grp(o, 'main').bets.umaren.axis_checks.pop(); }).code, 'E_FIELD');
    eq(mut((o) => { grp(o, 'main').bets.umaren.axis_checks[1].rank = 4; }).code, 'E_FIELD');
    eq(mut((o) => { grp(o, 'main').horses[0].axis_for = ['wide']; }).code, 'E_FIELD');
    const v10 = validateN45Text(n45Text); ok(v10.ok, `${v10.code} ${v10.path}`);
  });
  await t('N45 2周目 T-M1-8：成績の値の範囲（区間の 2 つ目・lo ≤ hi・負の下限・当たり > レース数・100 円単位）', () => {
    const b = (o) => o.performance.validation_2026.by_bet.sanrentan;
    eq(mut((o) => { b(o).diff_ci_b1 = [0.1, 'zz']; }).code, 'E_PERF');
    eq(mut((o) => { b(o).diff_ci_b1 = [0.3, 0.1]; }).code, 'E_PERF');
    eq(mut((o) => { b(o).diff_ci_b2 = [0.1, 200]; }).code, 'E_PERF');
    eq(mut((o) => { b(o).recovery_ci = [-0.1, 1]; }).code, 'E_PERF');
    eq(mut((o) => { b(o).hit_races = b(o).n_races + 1; }).code, 'E_PERF');
    eq(mut((o) => { b(o).stake = 150; }).code, 'E_PERF');
    eq(mut((o) => { b(o).candidate = 'X'; }).code, 'E_PERF');
    eq(mut((o) => { o.performance.validation_note = 'x'; }).code, 'E_PERF');
  });
  await t('N45 2周目 T-M1-5・6：成績の文言（架空 3 例・境目）', () => {
    const inp = r2.performance_fictional.input; const disp = r2.performance_fictional.display;
    for (const k of Object.keys(inp)) {
      const x = inp[k]; const w = disp[k];
      eq(pctN(x.recovery), w.recovery, k); eq(recoveryNote(x.recovery, x.recovery_ci), w.recovery_note, k);
      eq('95%区間 ' + ciText(x.recovery_ci), w.ci, k); eq(hitsNote(x.hit_races, x.n_races, x.recovery_ex_max), w.hits_note, k);
      eq(pctN(x.b1.recovery), w.b1, k); eq(pctN(x.b2.recovery), w.b2, k);
      eq(diffNote(x.diff_ci_b1, '基準1'), w.diff_b1, k); eq(diffNote(x.diff_ci_b2, '基準2'), w.diff_b2, k);
    }
    for (const c of r2.recovery_note_edges) eq(recoveryNote(c.r, c.ci), c.note);
    for (const c of r2.diff_note_edges) eq(diffNote(c.ci, c.note.startsWith('基準1') ? '基準1' : '基準2'), c.note);
    for (const k of ['selection_2025', 'validation_2026', 'demo']) eq(PERIOD_NOTE[k], r2.performance_fictional.period_note[k]);
  });
  await t('N45 2周目 M1：成績の表は 2026 年が先・単独の「100% 以上」を出さない・デモは「架空」の文だけ', () => {
    const o = JSON.parse(n45Text);
    const strong = r2.performance_fictional.input.strong_case;
    o.performance.selection_2025.by_bet.sanrentan = { ...o.performance.selection_2025.by_bet.sanrentan, ...strong, b1: { ...o.performance.selection_2025.by_bet.sanrentan.b1, ...strong.b1 }, b2: { ...o.performance.selection_2025.by_bet.sanrentan.b2, ...strong.b2 } };
    n45.demo = o; n45.date = null; location.hash = '#/n45'; render();
    const main = document.getElementById('main');
    const tb = main.querySelector('.n45ptbl');
    const hd = [...tb.querySelectorAll('thead th')].map((x) => x.textContent);
    ok(hd[1].startsWith('2026年（検証）') && hd[2].startsWith('2025年（選んだ年）'), hd.join('|'));
    ok(tb.textContent.includes('100% 以上（95%区間も 100% 以上。過去の集計で、今後を約束しません）'));
    ok(![...main.querySelectorAll('*')].some((e) => e.children.length === 0 && e.textContent.trim() === '100% 以上'));
    ok(main.textContent.includes(PERIOD_NOTE.demo) && !main.textContent.includes(PERIOD_NOTE.selection_2025));
    n45.demo = n45Demo;
  });
  await t('N45 2周目 15-6(d)：2026 年の数字が無いときは「—」と理由／どちらも無いときは「成績の数字がありません。」', () => {
    const o = JSON.parse(n45Text);
    o.performance.selection_2025.kind = 'selection_2025'; o.performance.validation_2026 = null; o.performance.validation_note = '2026 年の検証の結果ファイルがまだありません';
    ok(validateN45Text(JSON.stringify(o)).ok);
    n45.demo = o; location.hash = '#/n45'; render();
    let txt = document.getElementById('main').textContent;
    ok(txt.includes('2026 年の検証の数字はありません（2026 年の検証の結果ファイルがまだありません）'));
    ok(txt.includes(PERIOD_NOTE.selection_2025));
    o.performance = null; n45.demo = o; render();
    txt = document.getElementById('main').textContent;
    ok(txt.includes('成績の数字がありません。'));
    n45.demo = n45Demo;
  });
  await t('N45 2周目：馬単だけ軸が違うレース・一部の券種だけ軸ありのレースの詳細', () => {
    n45.demo = n45Demo;
    const a2 = grp(n45Demo, 'main', true);
    location.hash = '#/n45/race/' + a2.race_id; render();
    let txt = document.getElementById('main').textContent;
    ok(txt.includes('この券種の軸の決め方：3着以内の確率 33.36% 以上・条件なし'));
    ok(txt.includes('この券種の軸の決め方：3着以内の確率 33.36% 以上・状態の条件（休み明け・距離延長・斤量・降級なし）'));
    ok(txt.includes('（主な券種の軸と違います）'));
    const a3 = grp(n45Demo, 'partial');
    location.hash = '#/n45/race/' + a3.race_id; render();
    txt = document.getElementById('main').textContent;
    ok(txt.includes('主な券種（三連単）の決め方では軸にできない（見送り）。'));
    ok(txt.includes('馬単は 3着以内の確率 33.36% 以上・条件なし で軸あり：'));
    ok(txt.includes('この券種の決め方では軸にできない（見送り）'));
    ok(/④ 確率 \d+\.\d\d% [✓✗]・条件 [✓✗]/.test(txt));
    location.hash = '#/n45'; n45.date = '2026-12-05'; render();
    const tags = [...document.querySelectorAll('#n45list .n45tag')].map((x) => x.textContent);
    ok(tags.some((x) => /^馬単：(買い目あり|見送り)（軸[④⑤]）$/.test(x)), tags.join('|'));
  });
  // ---- 合格後の修正（レビュー 2周目の低 3 件）
  await t('合格後 R2-L1：率は画面で 1 回だけ丸める（先に 6 桁で丸めると違う値になる例・100% の境目）', () => {
    const pc = r2.pct_once;
    for (const c of pc.pct) {
      eq(pctN(c.x, c.d), c.text);
      if (c.wrong_if_rounded_first) eq(pctN(Number(c.x.toFixed(6)), c.d), c.wrong_if_rounded_first);   // 二重に丸めたときの誤り（直す前の作り）
    }
    for (const c of pc.note) eq(recoveryNote(c.r, c.ci), c.note);
    eq(hitsNote(3, 498, pc.pct[0].x), `当たりは 3 回だけ（498 レース）。1 回の当たりで回収率が大きく動きます。最大の当たり 1 回を除くと ${pc.pct[0].text}。`);
    // 丸めていない率の JSON も検査に通り、表にそのまま 1 回の丸めで出る
    const o = JSON.parse(n45Text);
    const s = o.performance.validation_2026.by_bet.sanrentan;
    s.recovery_ex_max = pc.pct[0].x;
    ok(validateN45Text(JSON.stringify(o)).ok);
    n45.demo = o; n45.date = null; location.hash = '#/n45'; render();
    const txt = document.getElementById('main').textContent;
    ok(txt.includes(`最大の当たり 1 回を除くと ${pc.pct[0].text}`) && !txt.includes(`最大の当たり 1 回を除くと ${pc.pct[0].wrong_if_rounded_first}`));
    n45.demo = n45Demo;
  });
  await t('合格後 R2-L2：一部の券種だけ軸ありの段は、買い目のあるレースだけ開き、どの券種も買い目なしのレースは同じ段の中でたたむ', () => {
    n45.demo = n45Demo; n45.file = null; n45.useDemo = false; n45.date = '2026-12-05';
    location.hash = '#/n45'; render();
    const main = document.getElementById('main');
    const day = n45Demo.races.filter((r) => r.date === '2026-12-05' && r.group === 'partial');
    const buy = day.filter(anyBuy); const nob = day.filter((r) => !anyBuy(r));
    ok(buy.length >= 1 && nob.length >= 1, 'デモに両方ある');
    const open = [...main.querySelectorAll('#n45partial .racecard')].map((a) => a.getAttribute('href').split('/').pop());
    eq(open.sort(), buy.map((r) => r.race_id).sort());
    const det = main.querySelector('#n45partialNoBuy');
    ok(det && det.tagName === 'DETAILS' && !det.open);
    eq(det.querySelector('summary').textContent, `軸はあるが、どの券種も買い目なし（${nob.length}）`);
    eq([...det.querySelectorAll('a')].map((a) => a.getAttribute('href').split('/').pop()).sort(), nob.map((r) => r.race_id).sort());
    ok(det.textContent.includes('は軸ありだが、買う条件（期待回収率など）に届かず見送り'));
    ok(main.textContent.includes(`一部の券種だけ軸あり ${day.length}（うち買い目あり ${buy.length}）`));
    // 見送り（skip）の段には partial を入れない（15-6(b) の段は変えない）
    const skipLinks = [...main.querySelectorAll('details.n45skip:not(#n45partialNoBuy) a')].map((a) => a.getAttribute('href').split('/').pop());
    ok(!skipLinks.some((id) => day.some((r) => r.race_id === id)));
    // 買い目のある partial が無い日：開いた段の代わりに文を出す
    const o = JSON.parse(n45Text);
    o.races = o.races.filter((r) => !(r.group === 'partial' && anyBuy(r)));
    n45.demo = o; n45.date = '2026-12-05'; render();
    ok(document.getElementById('main').textContent.includes('この日は、一部の券種だけ軸ありのレースに買い目がありません。'));
    n45.demo = n45Demo; n45.date = null;
  });
  await t('合格後 R2-L3：上の帯の「主な券種と違う決め方」は schemes から作る（固定の文にしない）', () => {
    const o = JSON.parse(n45Text);
    eq(otherRulesText(o), '馬単は条件なしで軸を決めます（券種ごとの決め方は各レースの券種の欄に）。');
    o.schemes.umaren.axis_rule = 'q70-G0';
    eq(otherRulesText(o), '馬連・馬単は条件なしで軸を決めます（券種ごとの決め方は各レースの券種の欄に）。');
    o.schemes.sanrenpuku.axis_rule = 'q70-G2';
    eq(otherRulesText(o), '馬連・馬単は条件なしで軸を決めます。三連複は状態とレースの形の条件ありで軸を決めます（券種ごとの決め方は各レースの券種の欄に）。');
    const p = JSON.parse(n45Text);
    p.schemes.umatan.axis_rule = p.axis_rule.name;
    eq(otherRulesText(p), 'どの券種も同じ決め方で軸を決めます（券種ごとの決め方は各レースの券種の欄に）。');
    p.schemes.umaren.tau = 0.3;
    eq(otherRulesText(p), '馬連は状態の条件あり・確率 30.00% 以上で軸を決めます（券種ごとの決め方は各レースの券種の欄に）。');
    n45.demo = n45Demo; location.hash = '#/n45'; render();
    ok(document.querySelector('.n45head .srcbar').textContent.includes(otherRulesText(n45Demo)));
  });
  await t('N45 2周目 N2：レースが無い予想でも undefined・NaN を出さない', () => {
    const o = JSON.parse(n45Text); o.races = [];
    ok(validateN45Text(JSON.stringify(o)).ok);
    n45.demo = o; n45.date = null; location.hash = '#/n45'; render();
    const txt = document.getElementById('main').textContent;
    ok(txt.includes('この予想にはレースがありません。'));
    ok(!/undefined|NaN/.test(txt));
    n45.demo = n45Demo; n45.date = null; location.hash = '#/n45'; render();
    ok(!/undefined|NaN/.test(document.getElementById('main').textContent));
    for (const r of n45Demo.races) { location.hash = '#/n45/race/' + r.race_id; render(); ok(!/undefined|NaN/.test(document.getElementById('main').textContent), r.race_id); }
  });
  await t('N45 2周目 15-6(a)：v1 は取り込まない（文言）・保存済みの v1 は起動時に消す', () => {
    const o = JSON.parse(n45Text); o.schema = 'keiba-n45/v1'; o.demo = false;
    const text = JSON.stringify(o);
    ok(isN45Text(text));                                    // V2 の取り込みに回さない
    const r = saveN45(text); eq([r.ok, r.code, r.path], [false, 'E_OLD_SCHEMA', '$.schema']);
    ok(N45_OLD_MSG.includes('n45_predict で作り直してください') && N45_OLD_MSG.includes('E_OLD_SCHEMA $.schema'));
    try {
      localStorage.setItem(N45_KEY, JSON.stringify({ imported_at: 'x', data: o }));
      const l = loadN45(); eq([l.file, l.removed, l.old], [null, 0, 1]); eq(localStorage.getItem(N45_KEY), null);
    } finally { clearN45(); }
  });
  // N1：本物の index.html を幅 320・375・768px の枠（iframe）で開き、ヘッダーのタブの見た目を getComputedStyle で確かめる
  for (const w of [320, 375, 768]) {
    await t(`N45 2周目 N1（幅 ${w}px）：既存の 3 つのタブの見た目は N45 追加前と同じ・N45 のタブは小さく 2 行・nav は横にはみ出さない`, async () => {
      const f = document.createElement('iframe');
      f.style.width = w + 'px'; f.style.height = '200px'; f.style.border = '0';
      const loaded = new Promise((res) => { f.onload = res; });
      f.src = './index.html#/races';
      document.body.append(f);
      try {
        await loaded;
        const doc = f.contentDocument; const win = f.contentWindow;
        for (let i = 0; i < 50 && doc.styleSheets.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
        const nav = doc.querySelector('nav');
        for (const href of ['#/races', '#/stats', '#/import']) {
          const a = nav.querySelector(`a[href="${href}"]`); const cs = win.getComputedStyle(a);
          eq([cs.fontSize, cs.paddingTop, cs.paddingBottom, cs.paddingLeft, cs.paddingRight, cs.fontWeight, cs.whiteSpace, cs.minHeight, cs.flexGrow, cs.borderBottomWidth],
            ['16px', '10px', '10px', '4px', '4px', '600', 'normal', '44px', '1', '3px'], href);
          const rg = doc.createRange(); rg.selectNodeContents(a);
          eq(new Set([...rg.getClientRects()].map((x) => Math.round(x.top))).size, 1, href + ' が 1 行');
        }
        const n = nav.querySelector('a[href="#/n45"]'); const ns = win.getComputedStyle(n);
        eq([ns.fontSize, ns.flexGrow, n.getAttribute('aria-label')], ['12px', '0', '4・5番人気']);
        ok(n.getBoundingClientRect().width >= 44, 'N45 のタブの幅 ≥ 44px');
        ok(Math.abs(n.getBoundingClientRect().height - nav.querySelector('a[href="#/races"]').getBoundingClientRect().height) <= 1, '高さが同じ');
        ok(nav.scrollWidth <= nav.clientWidth, 'nav が横にはみ出さない');
        ok(doc.documentElement.scrollWidth <= w, '横スクロールなし');
      } finally { f.remove(); }
    });
  }
  await t('N45 2周目 N6：消すボタンの文に 4・5番人気の予想も含む', () => {
    location.hash = '#/import'; render();
    ok(document.getElementById('main').textContent.includes('すべての予想と成績ファイルを端末から消す（実戦の記録・4・5番人気の予想も）'));
  });
  await t('N45：既存の「レース」画面はそのまま動く', () => {
    state.demo = demo; state.files = []; state.useDemo = true; location.hash = '#/races'; render();
    ok(document.querySelectorAll('#main .racecard').length > 0);
  });
  // ---- 1 つにまとめた予想（keiba-bundle/v1）。フィクスチャは架空のデモだけ（pipeline/tests/test_bundle.py と同じ作り方）
  const bxV2 = demoText;
  const bxDay = [...new Set(JSON.parse(bxV2).races.map((r) => r.date))].sort()[0];
  const bxN45 = (() => {
    const o = JSON.parse(n45Text);
    const first = [...new Set(o.races.map((r) => r.date))].sort()[0];
    o.races = o.races.filter((r) => r.date === first).map((r) => ({ ...r, date: bxDay }));
    o.demo = false;
    return JSON.stringify(o);
  })();
  const BXGEN = '2099-11-13T21:00:00+09:00';
  const mkBundle = (v2, n4, reasons = {}) => `{"schema":"keiba-bundle/v1","date":${JSON.stringify(bxDay)},"generated_at":${JSON.stringify(BXGEN)},"parts":{"v2":${v2 || 'null'},"n45":${n4 || 'null'}},"reasons":${JSON.stringify({ v2: v2 ? null : (reasons.v2 || 'この日の予想がありません'), n45: n4 ? null : (reasons.n45 || 'この日の予想がありません') })}}`;
  const bxText = mkBundle(bxV2, bxN45);
  const bxMut = (fn) => { const o = JSON.parse(bxText); fn(o); const v = validateBundleText(JSON.stringify(o)); return [v.code, v.path]; };
  await t('まとめ：正しい bundle は通り、parts は単独ファイルの文字列とまったく同じ', () => {
    eq(isBundleText(bxText), true); eq(isN45Text(bxText), false); eq(isStatsText(bxText), false);
    const v = validateBundleText(bxText); ok(v.ok, `${v.code} ${v.path}`);
    ok(v.texts.v2 === bxV2 && v.texts.n45 === bxN45);
    const o = JSON.parse(bxText);
    const pretty = JSON.stringify({ reasons: o.reasons, parts: { n45: o.parts.n45, v2: o.parts.v2 }, generated_at: BXGEN, date: bxDay, schema: 'keiba-bundle/v1' }, null, 2);
    const vp = validateBundleText(pretty); ok(vp.ok, `${vp.code} ${vp.path}`);
    eq(JSON.parse(vp.texts.v2), JSON.parse(bxV2)); eq(JSON.parse(partTexts(pretty).n45), JSON.parse(bxN45));
  });
  await t('まとめ：片方が null（理由つき）・null の理由なし・両方 null・形の違い（Python と同じコード・場所）', () => {
    const one = validateBundleText(mkBundle(bxV2, null, { n45: 'この日は対象レースがありません' })); ok(one.ok); eq(one.texts.n45, null);
    ok(validateBundleText(mkBundle(null, bxN45)).ok);
    eq(bxMut((o) => { o.parts.n45 = null; }), ['E_FIELD', '$.reasons.n45']);
    eq(bxMut((o) => { o.parts.n45 = null; o.reasons.n45 = '  '; }), ['E_FIELD', '$.reasons.n45']);
    eq(bxMut((o) => { o.reasons.v2 = 'x'; }), ['E_FIELD', '$.reasons.v2']);
    eq(bxMut((o) => { o.parts = { v2: null, n45: null }; o.reasons = { v2: 'a', n45: 'b' }; }), ['E_FIELD', '$.parts']);
    eq(bxMut((o) => { o.parts.n45 = [1]; }), ['E_FIELD', '$.parts.n45']);
    eq(bxMut((o) => { o.parts.v3 = null; }), ['E_FIELD', '$.parts']);
    eq(bxMut((o) => { o.schema = 'keiba-bundle/v2'; }), ['E_SCHEMA', '$.schema']);
    eq([validateBundleText(bxText.slice(0, bxText.length >> 1)).code, validateBundleText('[]').path], ['E_PARSE', '$']);
    eq(bxMut((o) => { o.extra = 1; }), ['E_FIELD', '$.extra']);
    eq(bxMut((o) => { o.date = '2099-02-30'; }), ['E_FIELD', '$.date']);
    eq(bxMut((o) => { o.generated_at = 'x'; }), ['E_FIELD', '$.generated_at']);
    eq(bxMut((o) => { o.date = '2099-11-15'; }), ['E_DATE', '$.parts.v2.races[0].date']);
    eq(validateBundleText(mkBundle(null, n45Text.replace('"demo":true', '"demo":false'))).code, 'E_DATE');
  });
  await t('まとめ：壊れた部分は、どちらの部分か（v2／n45）とコード・場所を返す', () => {
    const v2 = bxMut((o) => { delete o.parts.v2.threshold; }); ok(v2[1].startsWith('$.parts.v2'), v2.join(' '));
    const n4 = bxMut((o) => { o.parts.n45.races.find((x) => x.group === 'skip').group = 'main'; });
    ok(n4[0] === 'E_AXIS' && n4[1].startsWith('$.parts.n45.races['), n4.join(' '));
    eq(bxMut((o) => { o.parts.n45.schema = 'keiba-n45/v1'; }), ['E_OLD_SCHEMA', '$.parts.n45.schema']);
    const o = JSON.parse(bxText); o.parts.n45.races.find((x) => x.group === 'skip').group = 'main';
    const v = validateBundleText(JSON.stringify(o)); eq(v.part, 'n45');
    ok(bundleErrorMessage({ ...v }).includes('4・5番人気（n45）の部分が検査に通りません（E_AXIS・場所 $.parts.n45.races['));
  });
  await t('まとめ：取り込んだあとの保存内容は、2 つを別々に取り込んだときと同じ／片方でも通らなければ何も保存しない', async () => {
    const keep = Object.fromEntries([KEY, N45_KEY].map((k) => [k, localStorage.getItem(k)]));
    const keepState = { files: state.files, file: n45.file };
    const snap = () => {
      const fs = JSON.parse(localStorage.getItem(KEY) || '[]').map((f) => ({ ...f, imported_at: 'T' }));
      const n = JSON.parse(localStorage.getItem(N45_KEY) || 'null');
      return JSON.stringify([fs, n && { ...n, imported_at: 'T' }]);
    };
    try {
      // 別々に取り込む（今の流れ）
      localStorage.removeItem(KEY); localStorage.removeItem(N45_KEY);
      const p = await prepareImport(bxV2, []); eq(p.status, 'ready');
      commitImport([], p); ok(saveN45(bxN45).ok);
      const separate = snap();
      // まとめて取り込む
      localStorage.removeItem(KEY); localStorage.removeItem(N45_KEY);
      const pb = await prepareBundle(bxText, []); eq(pb.status, 'ready');
      const r = commitBundle([], pb); eq(r.files.length, 1); ok(r.n45file);
      eq(snap(), separate);
      eq(bundleDoneMessage(pb).startsWith('レース（V2）と 4・5番人気の両方を取り込みました'), true);
      // 2 回目：V2 は重複（今と同じ判定）、N45 は 1 件だけの入れ替え
      const pb2 = await prepareBundle(bxText, r.files); eq(pb2.v2.status, 'duplicate');
      commitBundle(r.files, pb2); eq(snap(), separate);
      // 置き換え・上限の判定も V2 の今の流れと同じ
      const other = JSON.parse(bxV2); other.generated_at = '2099-11-13T22:00:00+09:00';
      const pb3 = await prepareBundle(mkBundle(JSON.stringify(other), bxN45), r.files);
      const p3 = await prepareImport(JSON.stringify(other), r.files);
      eq([pb3.v2.replaces, pb3.v2.overLimit], [p3.replaces, p3.overLimit]);
      // 片方が壊れている → 何も保存しない（前のデータが残る）
      const before = snap();
      const bad = JSON.parse(bxText); bad.parts.n45.races.find((x) => x.group === 'skip').group = 'main';
      const pbBad = await prepareBundle(JSON.stringify(bad), r.files); eq([pbBad.status, pbBad.part], ['invalid', 'n45']);
      const badV2 = JSON.parse(bxText); delete badV2.parts.v2.threshold;
      const pbBad2 = await prepareBundle(JSON.stringify(badV2), r.files); eq([pbBad2.status, pbBad2.part], ['invalid', 'v2']);
      const demoN = JSON.parse(bxText); demoN.parts.n45.demo = true;
      eq((await prepareBundle(JSON.stringify(demoN), r.files)).path, '$.parts.n45.demo');
      eq(snap(), before);
      // 保存の途中で失敗したら前に戻す（V2 だけ残さない）
      localStorage.removeItem(KEY); localStorage.removeItem(N45_KEY);
      const pbx = await prepareBundle(bxText, []);
      pbx.n45Text = n45Text;   // demo=true は saveN45 が断る → 途中で失敗
      let threw = false;
      try { commitBundle([], pbx); } catch (e) { threw = true; }
      ok(threw); eq(localStorage.getItem(KEY), null); eq(localStorage.getItem(N45_KEY), null);
    } finally {
      for (const [k, v] of Object.entries(keep)) { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); }
      state.files = keepState.files; n45.file = keepState.file;
    }
  });
  await t('まとめ：取り込みの画面に yosou_all_ の説明がある・別々のファイルの取り込みも残る', () => {
    location.hash = '#/import'; render();
    const txt = document.getElementById('main').textContent;
    ok(txt.includes('yosou_all_日付.json') && txt.includes('「レース」と「4・5番人気」の両方に 1 回で入ります'));
    ok(txt.includes('別々のファイル（yosou_v2_….json・yosou_n45_….json）も今までどおり取り込めます'));
  });
  try { if (savedN45 === null) localStorage.removeItem(N45_KEY); else localStorage.setItem(N45_KEY, savedN45); } catch (e) { /* 何もしない */ }

  // 6. ソースの約束
  const n45Src = await (await fetch('./js/n45.js', { cache: 'no-cache' })).text();
  await t('N45：n45.js は innerHTML を使わず、fetch はデモの読み込みだけ', () => {
    ok(!/innerHTML|insertAdjacentHTML|outerHTML|XMLHttpRequest|sendBeacon|WebSocket/.test(n45Src));
    eq((n45Src.match(/fetch\(/g) || []).length, 1);
    ok(n45Src.includes("fetch('./data/demo-n45.json'"));
  });
  const appSrc = await (await fetch('./js/app.js', { cache: 'no-cache' })).text();
  const storeSrc = await (await fetch('./js/store.js', { cache: 'no-cache' })).text();
  await t('innerHTML / insertAdjacentHTML を使っていない', () => ok(!/innerHTML|insertAdjacentHTML|outerHTML/.test(appSrc + storeSrc)));
  await t('予想をどこにも送信しない（fetch はデモの読み込みだけ・送信系の API なし）', () => {
    const fetches = appSrc.match(/fetch\(/g) || [];
    eq(fetches.length, 1);
    ok(appSrc.includes("fetch('./data/demo.json'"));
    ok(!/XMLHttpRequest|sendBeacon|WebSocket/.test(appSrc + storeSrc));
  });

  // 7. サービスワーカーの VERSION（tools/update_sw_version.py と同じ計算）
  await t('sw.js の VERSION がファイルの中身と一致（上げ忘れ防止）', async () => {
    const sw = await (await fetch('./sw.js', { cache: 'no-cache' })).text();
    const ver = sw.match(/const VERSION = '([^']*)';/)[1];
    const block = sw.match(/const ASSETS = \[([\s\S]*?)\];/)[1];
    const assets = [...block.matchAll(/'\.\/([^']*)'/g)].map((m) => m[1]).filter((a) => a).sort();
    let s = '';
    for (const a of assets) {
      const buf = await (await fetch('./' + a, { cache: 'no-cache' })).arrayBuffer();
      const h = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buf))).map((b) => b.toString(16).padStart(2, '0')).join('');
      s += `${a}\n${h}\n`;
    }
    const want = 'kyp-' + (await sha256Hex(s)).slice(0, 12);
    eq(ver, want);
  });
  await t('サービスワーカーは予想ファイル（yosou_）をキャッシュしない', async () => {
    const sw = await (await fetch('./sw.js', { cache: 'no-cache' })).text();
    ok(!sw.includes('yosou'));
    ok(!sw.includes('localStorage'));
  });

  // 後片付け（元の保存データに戻す）
  try { if (saved === null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, saved); } catch (e) { /* 何もしない */ }
  location.hash = '';

  const pass = results.filter((r) => r[0]).length;
  const fail = results.length - pass;
  const sum = document.getElementById('summary');
  sum.textContent = `合格 ${pass} 件 / 不合格 ${fail} 件（全 ${results.length} 件）`;
  sum.className = 'res ' + (fail ? 'fail' : 'pass');
  const log = document.getElementById('log');
  for (const [p, name] of results) log.append(el('li', { class: p ? 'pass' : 'fail' }, (p ? '合格：' : '不合格：') + name));
  window.__testResult = { pass, fail, total: results.length, failures: results.filter((r) => !r[0]).map((r) => r[1]) };
}

main().catch((e) => {
  document.getElementById('summary').textContent = 'テストの実行に失敗：' + e.message;
  window.__testResult = { pass: 0, fail: 1, total: 1, failures: [String(e)] };
});
