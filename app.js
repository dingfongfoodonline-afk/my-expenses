/* My Expenses — app UI. Plain JS, no dependencies, no network. */
(function () {
  'use strict';
  const L = window.Logic;
  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));
  const APP_VERSION = '1.8.12';

  const state = {
    entries: [],
    settings: { start: 0, symbol: '฿', customCats: [] },
    filter: { month: 'all', category: 'all', query: '' },
    view: 'moneyleft',
    sumMonth: L.monthKey(Date.now()),
    listLimit: 200,
    ml: { bank: 0, bankUpdated: null, accounts: [], groups: [], items: [], snaps: [] },
    mm: { items: [] }
  };
  const thumbURLs = new Map(); // id -> { blob, url }
  let form = null; // add/edit form state

  // ---------- utils ----------
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function money(c, o) { return L.fmtMoney(c, state.settings.symbol, o); }
  function cats() { return L.allCategories(state.settings.customCats); }
  function cat(id) { return L.findCategory(id, state.settings.customCats); }
  function tint(hex, a) { return hex + Math.round(a * 255).toString(16).padStart(2, '0'); }
  function haptic() { try { navigator.vibrate && navigator.vibrate(8); } catch (_) {} }
  let toastT;
  function toast(msg, action) { // v1.8.5: optional { label, run } adds a button (e.g. Undo) and keeps the toast up longer
    const t = $('#toast'); t.textContent = msg; t.hidden = false;
    if (action && action.label) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'toastbtn'; b.id = 'toast-action'; b.textContent = action.label;
      b.onclick = ev => { ev.stopPropagation(); t.hidden = true; clearTimeout(toastT); action.run(); };
      t.appendChild(b);
    }
    t.style.animation = 'none'; void t.offsetWidth; t.style.animation = '';
    clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, action ? 7000 : 2000);
  }
  // never fail silently: surface unexpected errors as a toast
  window.addEventListener('error', ev => { if (ev && ev.message) toast('Error: ' + ev.message); });
  window.addEventListener('unhandledrejection', ev => { const r = ev && ev.reason; toast('Error: ' + (r && r.message || r || 'unknown')); });
  function fmtBytes(n) { if (!n && n !== 0) return '—'; const u = ['B', 'KB', 'MB', 'GB']; let i = 0; while (n >= 1024 && i < 3) { n /= 1024; i++; } return n.toFixed(i ? 1 : 0) + ' ' + u[i]; }

  const revokeLater = url => setTimeout(() => URL.revokeObjectURL(url), 2000); // let the DOM re-render before freeing
  function thumbURL(e) {
    if (!e.thumb) return null;
    const c = thumbURLs.get(e.id);
    if (c && c.blob === e.thumb) return c.url;
    if (c) revokeLater(c.url);
    const url = URL.createObjectURL(e.thumb);
    thumbURLs.set(e.id, { blob: e.thumb, url });
    return url;
  }
  function dropThumb(id) { const c = thumbURLs.get(id); if (c) { revokeLater(c.url); thumbURLs.delete(id); } }

  // ---------- dialog ----------
  function dialog(o) {
    return new Promise(resolve => {
      const d = $('#dlg');
      $('#dlg-title').textContent = o.title || '';
      $('#dlg-msg').textContent = o.msg || '';
      const extra = $('#dlg-extra'); extra.innerHTML = ''; if (o.extra) extra.appendChild(o.extra);
      const bw = $('#dlg-btns'); bw.innerHTML = '';
      const btns = o.buttons || [{ label: 'OK', value: true, bold: true }];
      bw.classList.toggle('stack', !!o.stack || btns.length > 2);
      btns.forEach(b => {
        const el = document.createElement('button');
        el.textContent = b.label; if (b.bold) el.classList.add('bold'); if (b.danger) el.classList.add('danger');
        el.onclick = () => { d.hidden = true; resolve(typeof b.value === 'function' ? b.value() : b.value); };
        bw.appendChild(el);
      });
      d.hidden = false;
      const inp = extra.querySelector('input'); if (inp) setTimeout(() => inp.focus(), 50);
    });
  }
  function confirmDlg(title, msg, okLabel, danger) {
    return dialog({ title, msg, buttons: [{ label: 'Cancel', value: false }, { label: okLabel || 'OK', value: true, bold: !danger, danger: !!danger }] });
  }

  // ---------- last updated (v1.6.2) ----------
  // Every DB write reports which stores/keys it touched (db.js). On the next render (or shortly after the write)
  // each touched tab's totals are compared with the totals at its last stamp: changed -> "Balance updated",
  // unchanged -> "Other update". Viewing, unlocking and exporting never write, so they never bump anything.
  let stamps = null; const stampPending = new Set(); let stampTimer = 0; let stampHold = 0;
  function stampScopes(info) {
    const out = new Set();
    for (const st of info.stores) {
      if (st === 'mlitems' || st === 'mlsnaps') out.add('ml');
      else if (st === 'mmitems') out.add('mm');
      else if (st === 'kv') for (const k of info.keys) if (k === 'mlAccounts' || k === 'mlBank' || k === 'mlGroups') out.add('ml');
    }
    return out;
  }
  DB.onWrite(info => {
    stampScopes(info).forEach(x => stampPending.add(x));
    clearTimeout(stampTimer); stampTimer = setTimeout(() => { const h = reconcileHistory(); if (reconcileStamps() || h) renderStamps(); }, 700);
  });
  async function holdStamps(fn) { stampHold++; try { return await fn(); } finally { stampHold--; } }
  function tabSig(k) { return k === 'ml' ? L.mlSig(state.ml.accounts, state.ml.items) : L.mmSig(state.mm.items); }
  function reconcileStamps() {
    if (!stamps || stampHold) return false;
    const now = Date.now(); let dirty = false;
    for (const k of ['ml', 'mm']) {
      const fb = k === 'ml' ? L.stampFallback(state.ml.accounts, state.ml.items) : L.stampFallback([], state.mm.items);
      const r = L.applyStamp(stamps[k], tabSig(k), stampPending.has(k), now, fb);
      stampPending.delete(k);
      if (r.kind) { stamps[k] = r.next; dirty = true; }
    }
    if (dirty) DB.setStamps(Object.assign({}, stamps)).catch(e => toast('Couldn’t save the update time: ' + (e && e.message || e)));
    return dirty;
  }
  function stampText(ts) { return ts ? fullStamp(ts) : '—'; }
  function stampLines(k) {
    const s = (stamps && stamps[k]) || {};
    return ['Balance updated · ยอดอัปเดต ' + stampText(s.bal), 'Other update · อัปเดตอื่นๆ ' + stampText(s.other)];
  }
  function renderStamps() {
    for (const k of ['ml', 'mm']) {
      const el = $('#' + k + '-stamps'); if (!el) continue;
      const s = (stamps && stamps[k]) || {};
      el.querySelector('[data-stamp="bal"]').textContent = stampText(s.bal);
      el.querySelector('[data-stamp="other"]').textContent = stampText(s.other);
      el.hidden = !stamps;
    }
    const pe = $('#ml-stamps [data-stamp="pend"]'); if (pe) pe.textContent = stampText(lastPendingTs());
    if (!$('#histsheet').hidden) renderHistory();
  }

  // ---------- v1.7.1 balance + pending history ----------
  // Every change of an account balance or of Main Money "Pending · รอรับ" is logged (kv 'history', encrypted like all data).
  // Changes are found by comparing totals after each change, so every path (sheet, swipe, SMS, import, restore, move) is covered;
  // the action that made the change sets a short cause label first.
  let hist = null, histBase = null, histCause = null;
  function cause(label) { histCause = { label: String(label).slice(0, 80), at: Date.now() }; }
  function reconcileHistory() {
    if (!hist || !histBase || stampHold || !DB.isUnlocked()) return false;
    const next = L.histSnapshot(state.ml.accounts, state.ml.items, salaryCfg);
    const c = histCause && Date.now() - histCause.at < 30000 ? histCause.label : 'Edit';
    const rows = L.histDiff(histBase, next, Date.now(), c);
    histBase = next;
    if (!rows.length) return false;
    histCause = null; hist.push(...rows);
    DB.setKV('history', hist).catch(e => toast('Couldn’t save the history: ' + (e && e.message || e)));
    return true;
  }
  // ---------- v1.8.1 Money Mother linked entry ----------
  // One Main Money entry (link: 'mm') always equals the Money Mother headline "Mom owes · แม่ค้าง". It is synced on every render,
  // so every Mom path (add/edit/delete/repaid/move/import/restore/Drive restore) is covered; the pending change is logged as "Money Mother changed".
  let linkOff = false, linkSave = Promise.resolve();
  const isLinked = it => !!(it && it.link === 'mm');
  const linkedItem = () => state.ml.items.find(isLinked) || null;
  function syncLink() {
    if (!hist || !histBase || stampHold || !DB.isUnlocked()) return false;
    const r = L.ensureLink(state.ml.items, state.mm.items, { off: linkOff });
    if (!r.put.length && !r.del.length) return false;
    let changed = false;
    const prevLink = linkedItem();
    for (const x of r.put) { const old = state.ml.items.find(i => i.id === x.id) || prevLink; if ((old ? old.amount : 0) !== x.amount) changed = true; }
    if (changed) {
      const prevC = histCause && Date.now() - histCause.at < 30000 ? histCause.label : '';
      const conv = r.put.find(x => x.converted && !isLinked(state.ml.items.find(i => i.id === x.id)));
      cause('Money Mother changed' + (conv ? ` · linked “${conv.name}”` : prevC && !/^Money Mother changed/.test(prevC) ? ' · ' + prevC : ''));
    }
    const del = new Set(r.del);
    state.ml.items = state.ml.items.filter(i => !del.has(i.id));
    for (const x of r.put) { const i = state.ml.items.findIndex(y => y.id === x.id); if (i >= 0) state.ml.items[i] = x; else state.ml.items.push(x); }
    const put = r.put.slice(), dl = r.del.slice();
    linkSave = linkSave.then(async () => { if (put.length) await DB.putMLs(put); for (const id of dl) await DB.deleteML(id); })
      .catch(e => toast('Couldn’t save the Money Mother entry: ' + (e && e.message || e)));
    return true;
  }
  function lastPendingTs() { if (!hist) return null; for (let i = hist.length - 1; i >= 0; i--) if (hist[i].kind === 'pending') return hist[i].ts; return null; }

  // ---------- v1.8.3 recurring salary ----------
  // One pinned Main Money entry (link: 'salary'). Config lives in kv 'salary'. Synced on every render, like the Money Mother link,
  // so import/restore/month-change (app coming to the foreground) are all covered. History uses the existing histDiff path (kind 'salary' + pending).
  let salaryCfg = null, salarySave = Promise.resolve(), clockNow = null;
  const now = () => clockNow || Date.now();
  const isSalary = it => !!(it && it.link === 'salary');
  const salaryItem = () => state.ml.items.find(isSalary) || null;
  async function saveSalaryCfg(c) { salaryCfg = c; await DB.setKV('salary', c); }
  function syncSalary() {
    if (!hist || !histBase || stampHold || !DB.isUnlocked()) return false;
    const r = L.ensureSalary(state.ml.items, salaryCfg, { now: now() });
    const prev = salaryItem();
    const prevOn = !!(prev && prev.on), nextOn = !!(r.item && r.item.on);
    const changed = !prev || prev.amount !== r.item.amount || prevOn !== nextOn || prev.salaryMonth !== r.item.salaryMonth || r.rolled || r.del.length;
    if (changed) {
      const label = r.rolled ? ('Salary · เงินเดือน ' + L.salaryShort(r.cfg.month)) : (prev && prevOn && !nextOn ? 'Salary off · ปิดเงินเดือน' : (!prev || !prevOn) && nextOn ? 'Salary on · เปิดเงินเดือน' : 'Salary · เงินเดือน');
      if (!histCause || Date.now() - histCause.at > 1000) cause(label);
    }
    const del = new Set(r.del);
    state.ml.items = state.ml.items.filter(i => !del.has(i.id));
    for (const x of r.put) { const i = state.ml.items.findIndex(y => y.id === x.id); if (i >= 0) state.ml.items[i] = x; else state.ml.items.push(x); }
    const cfgChanged = !salaryCfg || JSON.stringify({amount:salaryCfg.amount,on:salaryCfg.on,day:salaryCfg.day,month:salaryCfg.month}) !== JSON.stringify({amount:r.cfg.amount,on:r.cfg.on,day:r.cfg.day,month:r.cfg.month}) || r.rolled;
    salaryCfg = r.cfg;
    const put = r.put.slice(), dl = r.del.slice(), cfg = r.cfg;
    salarySave = salarySave.then(async () => { if (cfgChanged) await DB.setKV('salary', cfg); if (put.length) await DB.putMLs(put); for (const id of dl) await DB.deleteML(id); })
      .catch(e => toast('Couldn’t save the salary entry: ' + (e && e.message || e)));
    return !!(put.length || dl.length || cfgChanged);
  }

  // ---------- data ----------
  async function loadAll() {
    const [entries, start, symbol, customCats] = await Promise.all([
      DB.allEntries(), DB.getKV('start', 0), DB.getKV('symbol', '฿'), DB.getKV('customCats', [])
    ]);
    state.entries = entries || [];
    state.settings = { start: start || 0, symbol: symbol || '฿', customCats: customCats || [] };
    const [mlBank, mlAccts, mlGroups, mlItems, mlSnaps] = await Promise.all([DB.getKV('mlBank', null), DB.getKV('mlAccounts', null), DB.getKV('mlGroups', []), DB.allML(), DB.allSnaps()]);
    let items = mlItems || [];
    const hadPending = stampPending.has('ml'); // format migrations below are not user changes
    if ((mlGroups && mlGroups.length) || items.some(i => i.groupId)) { // v1.2.2: groups removed -> flatten into one entry list
      items = L.flattenML(mlGroups || [], items); await DB.putMLs(items); await DB.setKV('mlGroups', []);
    }
    let accounts = L.normAccounts(mlAccts);
    if (!accounts.length) { // v1.4.0: single bank balance -> first account (keeps its timestamp); stored in kv, encrypted like other records
      accounts = [L.legacyAccount(mlBank ? mlBank.amount || 0 : 0, mlBank ? mlBank.updated : null)];
      await DB.setKV('mlAccounts', accounts); if (mlBank) await DB.setKV('mlBank', null);
    }
    if (!hadPending) stampPending.delete('ml');
    state.ml = { bank: 0, bankUpdated: null, accounts, groups: [], items, snaps: mlSnaps || [] }; syncBank();
    state.mm = { items: (await DB.allMM()) || [] };
    wi = normWhatIf(await DB.getKV('whatif', null));
    const st = await DB.getStamps(); stamps = (st && typeof st === 'object') ? Object.assign({}, st) : {};
    const hk = await DB.getKV('history', null);
    linkOff = !!(await DB.getKV('mmLinkOff', false));
    salaryCfg = L.normSalary(await DB.getKV('salary', null), now());
    if (Array.isArray(hk)) hist = L.normHistory(hk);
    else { hist = L.histBackfill(state.ml.accounts, state.ml.items, Date.now()); await DB.setKV('history', hist); } // upgrade/new install: one starting row per account
    if (!histBase) histBase = L.histSnapshot(state.ml.accounts, state.ml.items, salaryCfg);
    const dc = await DB.getKV('drive', null); driveCfg = dc && dc.key ? dc : null;
    if (driveCfg) { // a change made just before the app was closed or locked is sent now
      const last = Math.max(0, ...['ml', 'mm'].map(k => Math.max((stamps[k] && stamps[k].bal) || 0, (stamps[k] && stamps[k].other) || 0)));
      if (driveDirty || last > (driveCfg.lastAt || 0)) scheduleDrive(3000);
    }
  }

  // ---------- render: home ----------
  function renderHome() {
    const t = L.totals(state.entries, state.settings.start);
    const bal = $('#bc-balance');
    bal.textContent = money(t.balance);
    bal.classList.toggle('neg', t.balance < 0);
    $('#bc-added').textContent = money(t.added);
    $('#bc-spent').textContent = money(t.spent);
    $('#bc-start').textContent = state.settings.start ? 'Includes starting balance ' + money(state.settings.start) : '';

    // month chips
    const months = L.monthsWithData(state.entries);
    const cur = L.monthKey(Date.now());
    if (state.filter.month !== 'all' && !months.includes(state.filter.month)) months.push(state.filter.month);
    const mc = $('#month-chips');
    mc.innerHTML = [`<button class="chip ${state.filter.month === 'all' ? 'on' : ''}" data-month="all">All time</button>`]
      .concat(months.map(m => `<button class="chip ${state.filter.month === m ? 'on' : ''}" data-month="${m}">${m === cur ? 'This month' : esc(L.monthLabel(m, true))}</button>`)).join('');

    // category chips: only categories that are used + current filter
    const used = new Set(state.entries.map(e => e.category));
    if (state.filter.category !== 'all') used.add(state.filter.category);
    const all = cats(); const ordered = all.expense.concat(all.income).filter(c => used.has(c.id));
    for (const id of used) if (!ordered.find(c => c.id === id)) ordered.push(cat(id));
    const cc = $('#cat-chips');
    cc.hidden = ordered.length < 2 && state.filter.category === 'all';
    cc.innerHTML = [`<button class="chip ${state.filter.category === 'all' ? 'on' : ''}" data-cat="all">All categories</button>`]
      .concat(ordered.map(c => `<button class="chip ${state.filter.category === c.id ? 'on' : ''}" data-cat="${esc(c.id)}">${c.icon} ${esc(c.name)}</button>`)).join('');

    const filtered = L.filterEntries(state.entries, state.filter, state.settings.customCats);
    const ft = L.totals(filtered, 0);
    const isFiltered = state.filter.month !== 'all' || state.filter.category !== 'all' || state.filter.query.trim();
    const fb = $('#filterbar');
    if (state.entries.length) {
      fb.hidden = false;
      fb.innerHTML = `<span>${filtered.length} ${filtered.length === 1 ? 'entry' : 'entries'} · spent <b>${money(ft.spent)}</b>${ft.added ? ` · added <b>${money(ft.added)}</b>` : ''}</span>` +
        (isFiltered ? `<button class="clear" id="clear-filters">Clear</button>` : '');
    } else fb.hidden = true;

    const groups = L.groupByDay(filtered);
    let shown = 0; const html = [];
    for (const g of groups) {
      if (shown >= state.listLimit) break;
      const items = g.items.slice(0, state.listLimit - shown); shown += items.length;
      html.push(`<div class="daygroup"><div class="dayhead"><span>${esc(L.dayLabel(g.key))}</span><span class="tot">${g.spent ? '−' + money(g.spent) : ''}${g.added ? `${g.spent ? ' · ' : ''}<span class="in">+${money(g.added)}</span>` : ''}</span></div><div class="items">`);
      for (const e of items) html.push(itemHTML(e));
      html.push('</div></div>');
    }
    if (filtered.length > shown) html.push(`<button class="chip" id="show-more" style="margin:16px auto 0;display:flex">Show more (${filtered.length - shown})</button>`);
    $('#list').innerHTML = html.join('');
    const empty = $('#empty');
    empty.hidden = filtered.length > 0;
    if (!filtered.length) {
      empty.querySelector('h2').textContent = state.entries.length ? 'Nothing matches' : 'No entries yet';
      empty.querySelector('p').innerHTML = state.entries.length ? 'Try another month, category or search.' : 'Tap <b>+</b> to log your first expense or add money.';
    }
  }
  function itemHTML(e) {
    const c = cat(e.category);
    const d = new Date(e.ts);
    const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    const url = thumbURL(e);
    const ico = url
      ? `<div class="ico"><img src="${url}" alt="" loading="lazy"><span class="badge">${c.icon}</span></div>`
      : `<div class="ico" style="background:${tint(c.color, .18)}">${c.icon}</div>`;
    const title = e.note ? esc(e.note.split('\n')[0]) : esc(c.name);
    const sub = [time, e.note ? esc(c.name) : null, e.photo ? '📷' : null].filter(Boolean).join(' · ');
    const amt = e.type === 'income' ? `<div class="it-amt in">+${money(e.amount)}</div>` : `<div class="it-amt">−${money(e.amount)}</div>`;
    return `<button class="item" data-id="${esc(e.id)}">${ico}<div class="it-main"><div class="it-title">${title}</div><div class="it-sub">${sub}</div></div>${amt}</button>`;
  }

  // ---------- render: summary ----------
  function renderSummary() {
    const m = state.sumMonth;
    const s = L.monthSummary(state.entries, m, state.settings.customCats);
    $('#sum-month').textContent = L.monthLabel(m);
    $('#sum-spent').textContent = money(s.spent, { compact: true });
    $('#sum-added').textContent = money(s.added, { compact: true });
    const net = $('#sum-net'); net.textContent = money(s.net, { compact: true, sign: s.net !== 0 });
    net.style.color = s.net < 0 ? 'var(--red)' : s.net > 0 ? 'var(--green)' : '';
    $('#sum-next').disabled = m >= L.monthKey(Date.now());
    $('#sum-next').style.opacity = $('#sum-next').disabled ? .35 : 1;

    // donut
    const R = 80, C = 2 * Math.PI * R, SW = 26;
    let svg = `<svg viewBox="0 0 220 220" role="img" aria-label="Spending by category"><circle cx="110" cy="110" r="${R}" fill="none" stroke="var(--fill)" stroke-width="${SW}"/>`;
    if (s.spent > 0) {
      let off = 0; const gap = s.cats.length > 1 ? 2 : 0;
      for (const c of s.cats) {
        const len = c.pct * C;
        const vis = Math.max(len - gap, 0.5);
        svg += `<circle class="donut-seg" cx="110" cy="110" r="${R}" fill="none" stroke="${c.color}" stroke-width="${SW}" stroke-dasharray="${vis.toFixed(2)} ${(C - vis).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}" transform="rotate(-90 110 110)"><title>${esc(c.name)} ${Math.round(c.pct * 100)}%</title></circle>`;
        off += len;
      }
    }
    svg += `<text x="110" y="102" text-anchor="middle" class="donut-c1">Spent</text><text x="110" y="128" text-anchor="middle" class="donut-c2">${esc(money(s.spent, { compact: true }))}</text></svg>`;
    $('#donut').innerHTML = svg;
    $('#catlist').innerHTML = s.cats.length ? s.cats.map(c => `
      <button class="catrow btn" data-cat="${esc(c.id)}"><div class="ico" style="background:${tint(c.color, .18)}">${c.icon}</div>
      <div class="nm">${esc(c.name)}</div><div class="am">${money(c.amount)}</div>
      <div class="bar"><i style="width:${(c.pct * 100).toFixed(1)}%;background:${c.color}"></i></div><div class="pc">${(c.pct * 100).toFixed(c.pct < .1 ? 1 : 0)}%</div></button>`).join('')
      : `<div class="nodata">No spending in ${esc(L.monthLabel(m))}</div>`;

    // daily bars
    const n = s.daily.length, W = 320, H = 160, top = 14, bottom = 22, left = 4;
    const max = Math.max(...s.daily, 0);
    const bw = (W - left * 2) / n;
    const today = L.monthKey(Date.now()) === m ? new Date().getDate() : -1;
    let d = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Daily spending">`;
    if (max > 0) {
      d += `<line class="dgrid" x1="0" x2="${W}" y1="${top}" y2="${top}"/><text class="daxis" x="${W - 2}" y="${top - 4}" text-anchor="end">${esc(money(max, { compact: true }))}</text>`;
      s.daily.forEach((v, i) => {
        if (!v) return;
        const h = Math.max(2, (v / max) * (H - top - bottom));
        d += `<rect class="dbar ${i + 1 === today ? 'today' : ''}" x="${(left + i * bw + bw * .15).toFixed(2)}" y="${(H - bottom - h).toFixed(2)}" width="${(bw * .7).toFixed(2)}" height="${h.toFixed(2)}" rx="${Math.min(3, bw * .3).toFixed(1)}"><title>${i + 1}: ${esc(money(v))}</title></rect>`;
      });
    }
    d += `<line class="dgrid" x1="0" x2="${W}" y1="${H - bottom}" y2="${H - bottom}" style="stroke-dasharray:none"/>`;
    [1, 5, 10, 15, 20, 25, n].forEach(day => { d += `<text class="daxis" x="${(left + (day - .5) * bw).toFixed(1)}" y="${H - 6}" text-anchor="middle">${day}</text>`; });
    d += '</svg>';
    $('#daily').innerHTML = max > 0 ? d : `<div class="nodata">No spending yet</div>`;
    const daysElapsed = today > 0 ? today : n;
    $('#sum-avg').textContent = s.spent ? 'avg ' + money(Math.round(s.spent / daysElapsed)) + '/day' : '';
  }

  // ---------- render: settings ----------
  function renderSettings() {
    const si = $('#set-start'); if (document.activeElement !== si) si.value = state.settings.start ? (state.settings.start / 100).toFixed(2) : '';
    const sy = $('#set-symbol'); if (document.activeElement !== sy) sy.value = state.settings.symbol;
    const cc = state.settings.customCats;
    $('#custom-cats').innerHTML = cc.length ? cc.map(c => `<div class="row catedit"><div class="ico" style="background:${tint(c.color, .18)}">${c.icon}</div><div class="grow">${esc(c.name)} <span class="tag">${c.type === 'income' ? 'Income' : 'Expense'}</span></div><button class="x" data-delcat="${esc(c.id)}">Delete</button></div>`).join('')
      : `<div class="row"><span class="row-r">No custom categories yet</span></div>`;
    renderSecurity(); renderDrive();
    $('#st-count').textContent = state.entries.length;
    $('#st-count-row').hidden = !state.entries.length; // expense entries are kept (and backed up) but their screens are hidden
    $('#st-mlcount').textContent = state.ml.items.length + (state.ml.snaps.length ? ' · ' + state.ml.snaps.length + ' snapshots' : '');
    if (navigator.storage && navigator.storage.estimate) navigator.storage.estimate().then(e => { $('#st-used').textContent = fmtBytes(e.usage); }).catch(() => {});
    if (navigator.storage && navigator.storage.persisted) navigator.storage.persisted().then(p => { $('#st-persist').textContent = p ? 'On ✓' : 'Not granted'; }).catch(() => { $('#st-persist').textContent = 'Unknown'; });
    else $('#st-persist').textContent = 'Not supported';
    $('#ver').textContent = 'My Money ' + APP_VERSION + ' · data on this device' + (driveCfg ? ' + encrypted Drive backup' : ' only');
  }

  function render() {
    syncLink(); syncSalary(); reconcileHistory(); reconcileStamps(); renderStamps();
    if (!$('#pendsheet').hidden) renderPending();
    if (state.view === 'home') renderHome();
    else if (state.view === 'summary') renderSummary();
    else if (state.view === 'moneyleft') renderMoneyLeft();
    else if (state.view === 'mother') renderMother();
    else if (state.view === 'whatif') renderWhatIf();
    else renderSettings();
    renderSelectBar();
  }

  function setView(v) {
    if (sel && ((sel.book === 'ml' && v !== 'moneyleft') || (sel.book === 'mm' && v !== 'mother'))) endSelect();
    state.view = v;
    $$('.view').forEach(s => s.classList.toggle('active', s.id === 'view-' + v));
    $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.view === v));
    $('#fab').hidden = v !== 'moneyleft' && v !== 'mother';
    render();
    window.scrollTo(0, 0);
  }

  // ---------- photos ----------
  function loadImg(blob) {
    return new Promise((res, rej) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => { res({ img, url }); };
      img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('Could not read that image')); };
      img.src = url;
    });
  }
  function canvasBlob(cv, q) { return new Promise((res, rej) => cv.toBlob(b => (b ? res(b) : rej(new Error('Image encode failed'))), 'image/jpeg', q)); }
  async function processPhoto(file, max, thumbSize) {
    max = max || 1600; thumbSize = thumbSize || 192;
    const { img, url } = await loadImg(file);
    try {
      const w = img.naturalWidth, h = img.naturalHeight;
      if (!w || !h) throw new Error('Empty image');
      const s = Math.min(1, max / Math.max(w, h));
      const cw = Math.round(w * s), ch = Math.round(h * s);
      const cv = document.createElement('canvas'); cv.width = cw; cv.height = ch;
      const cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, cw, ch);
      cx.imageSmoothingQuality = 'high'; cx.drawImage(img, 0, 0, cw, ch);
      const photo = await canvasBlob(cv, 0.82);
      const t = document.createElement('canvas'); t.width = t.height = thumbSize;
      const tx = t.getContext('2d'); const side = Math.min(w, h);
      tx.imageSmoothingQuality = 'high';
      tx.drawImage(img, (w - side) / 2, (h - side) / 2, side, side, 0, 0, thumbSize, thumbSize);
      const thumb = await canvasBlob(t, 0.75);
      cv.width = cv.height = t.width = t.height = 0; // free memory on iOS
      return { photo, thumb, width: cw, height: ch };
    } finally { URL.revokeObjectURL(url); }
  }
  let viewerURL = null;
  function openViewer(blob) {
    if (!blob) return;
    if (viewerURL) URL.revokeObjectURL(viewerURL);
    viewerURL = URL.createObjectURL(blob);
    $('#viewer-img').src = viewerURL;
    const v = $('#viewer'); v.hidden = false; requestAnimationFrame(() => v.classList.add('show'));
  }
  function closeViewer() {
    const v = $('#viewer'); v.classList.remove('show');
    setTimeout(() => { v.hidden = true; $('#viewer-img').removeAttribute('src'); if (viewerURL) { URL.revokeObjectURL(viewerURL); viewerURL = null; } }, 200);
  }

  // ---------- add / edit sheet ----------
  let formPhotoURL = null;
  function openSheet(entry) {
    const now = Date.now();
    form = {
      editing: entry || null,
      type: entry ? entry.type : 'expense',
      category: entry ? entry.category : null,
      photo: entry ? entry.photo || null : null,
      thumb: entry ? entry.thumb || null : null
    };
    $('#sheet-title').textContent = entry ? 'Edit Entry' : 'New Entry';
    $('#f-amount').value = entry ? (entry.amount / 100).toFixed(2).replace(/\.00$/, '') : '';
    const li = L.toLocalInputs(entry ? entry.ts : now);
    $('#f-date').value = li.date; $('#f-time').value = li.time;
    $('#f-note').value = entry ? entry.note || '' : '';
    $('#f-err').hidden = true;
    $('#f-delete').hidden = !entry;
    $('#f-meta').textContent = entry ? 'Created ' + new Date(entry.created || entry.ts).toLocaleString('en-GB') + (entry.updated && entry.updated !== entry.created ? ' · Edited ' + new Date(entry.updated).toLocaleString('en-GB') : '') : '';
    $('#amount-sym').textContent = state.settings.symbol;
    setType(form.type, true);
    renderPhoto();
    showSheetEl($('#sheet'));
    if (!entry) $('#f-amount').focus({ preventScroll: true });
  }
  function closeSheet() {
    hideSheetEl($('#sheet'));
    if (formPhotoURL) { URL.revokeObjectURL(formPhotoURL); formPhotoURL = null; }
    form = null;
  }
  function setType(type, initial) {
    form.type = type;
    $('#seg-type').classList.toggle('income', type === 'income');
    $$('#seg-type button').forEach(b => b.classList.toggle('on', b.dataset.type === type));
    $('#sheet').classList.toggle('income', type === 'income');
    const list = cats()[type];
    if (!form.category || !list.find(c => c.id === form.category)) {
      if (!(initial && form.editing)) form.category = list[0].id;
    }
    renderCatGrid();
  }
  function renderCatGrid() {
    const list = cats()[form.type].slice();
    if (form.category && !list.find(c => c.id === form.category)) list.push(cat(form.category));
    $('#f-cats').innerHTML = list.map(c => `<button type="button" class="catbtn ${c.id === form.category ? 'on' : ''}" data-cat="${esc(c.id)}"><span class="e">${c.icon}</span><span class="n">${esc(c.name)}</span></button>`).join('') +
      `<button type="button" class="catbtn add" id="f-newcat"><span class="e">＋</span><span class="n">New</span></button>`;
  }
  function renderPhoto() {
    if (formPhotoURL) { URL.revokeObjectURL(formPhotoURL); formPhotoURL = null; }
    const has = !!(form && form.photo);
    $('#photo-add').hidden = has; $('#photo-prev').hidden = !has;
    if (has) { formPhotoURL = URL.createObjectURL(form.photo); $('#photo-img').src = formPhotoURL; } else $('#photo-img').removeAttribute('src');
  }
  async function saveForm() {
    if (!form) return;
    const err = $('#f-err');
    const amount = L.toCents($('#f-amount').value);
    if (!isFinite(amount) || amount <= 0) { err.textContent = 'Enter an amount greater than 0'; err.hidden = false; $('#f-amount').focus(); haptic(); return; }
    if (amount > 1e13) { err.textContent = 'That amount looks too large'; err.hidden = false; return; }
    const date = $('#f-date').value, time = $('#f-time').value;
    if (!date) { err.textContent = 'Pick a date'; err.hidden = false; return; }
    const ts = L.fromLocalInputs(date, time || '00:00');
    const now = Date.now();
    const base = form.editing || { id: L.uid(), created: now };
    const entry = Object.assign({}, base, {
      type: form.type, amount, category: form.category, ts,
      note: $('#f-note').value.trim(), photo: form.photo || null, thumb: form.thumb || null, updated: now
    });
    const btn = $('#sheet-save'); btn.disabled = true;
    try {
      await DB.putEntry(entry);
      const i = state.entries.findIndex(e => e.id === entry.id);
      if (i >= 0) state.entries[i] = entry; else state.entries.push(entry);
      dropThumb(entry.id);
      const wasEdit = !!form.editing;
      closeSheet();
      haptic();
      toast(wasEdit ? 'Saved' : (entry.type === 'income' ? 'Money added' : 'Expense logged'));
      if (!wasEdit) requestPersist();
      render();
    } catch (e) {
      console.error(e);
      err.textContent = 'Could not save: ' + (e && e.message || e); err.hidden = false;
    } finally { btn.disabled = false; }
  }
  async function deleteCurrent() {
    if (!form || !form.editing) return;
    const e = form.editing;
    const ok = await confirmDlg('Delete this entry?', `${e.type === 'income' ? '+' : '−'}${money(e.amount)} · ${cat(e.category).name}\nThis can't be undone.`, 'Delete', true);
    if (!ok) return;
    await DB.deleteEntry(e.id);
    state.entries = state.entries.filter(x => x.id !== e.id);
    dropThumb(e.id);
    closeSheet(); toast('Deleted'); render();
  }

  // sheet drag-to-dismiss
  function enableSheetDrag(sh, close) {
    const handle = [$('.grabber', sh), $('.sheet-head', sh)];
    let y0 = null, dy = 0;
    handle.forEach(h => {
      h.addEventListener('touchstart', ev => { if (ev.target.closest('button')) return; y0 = ev.touches[0].clientY; dy = 0; sh.style.transition = 'none'; }, { passive: true });
    });
    window.addEventListener('touchmove', ev => { if (y0 == null) return; dy = Math.max(0, ev.touches[0].clientY - y0); sh.style.transform = `translateY(${dy}px)`; }, { passive: true });
    window.addEventListener('touchend', () => {
      if (y0 == null) return; y0 = null; sh.style.transition = '';
      if (dy > 120) close(); else sh.style.transform = '';
    });
  }

  // ---------- generic sheet helpers ----------
  function showSheetEl(sh) {
    const sc = $('#scrim');
    sh.hidden = false; sc.hidden = false; sh.style.transform = '';
    $('.sheet-body', sh).scrollTop = 0;
    document.body.style.overflow = 'hidden';
    requestAnimationFrame(() => { sh.classList.add('show'); sc.classList.add('show'); });
  }
  function hideSheetEl(sh) {
    const sc = $('#scrim');
    document.activeElement && document.activeElement.blur && document.activeElement.blur();
    sh.classList.remove('show'); sc.classList.remove('show'); sh.style.transform = '';
    document.body.style.overflow = '';
    setTimeout(() => { if (!sh.classList.contains('show')) { sh.hidden = true; if (!$$('.sheet.show').length) sc.hidden = true; } }, 340);
  }


  // ---------- v1.8.6 Pending · รอรับ entries sheet ----------
  // Tapping the Pending box used to open only the Pending *history* (a change log), so the entries that make up Pending could not be
  // seen or opened from there. This sheet lists exactly the entries counted in Pending (salary when on, the Money Mother link, normal
  // pending entries); tapping one opens its own edit sheet and returns here after Save/Cancel. History stays one tap away.
  let pendReturn = false;
  const inPending = it => it.status !== 'received' && !(it.link === 'salary' && it.on === false);
  function pendRowHTML(it) {
    const sal = isSalary(it), lk = isLinked(it), off = sal && it.on === false;
    const icon = sal ? '💰' : lk ? '🔗' : (it.tag === 'etax' ? '🧾' : '⏳');
    let sub = it.date ? fmtDate(it.date) : 'no date';
    if (sal) sub = (off ? 'Salary off · not in Total' : 'Salary · monthly') + (it.date ? ' · ' + fmtDate(it.date) : '');
    else if (lk) { const t = L.mmTotals(state.mm.items); sub = `Auto = Mom owes · ${t.owedCount} ${t.owedCount === 1 ? 'item' : 'items'}`; }
    else if (it.tag) sub += ' · ' + it.tag;
    if (!sal && !lk && it.note) sub += ' · ' + it.note.split('\n')[0];
    return `<button type="button" class="prow${sal ? ' salary' : ''}${lk ? ' linked' : ''}${off ? ' off' : ''}" data-pid="${esc(it.id)}"><span class="pi">${icon}</span>
      <span class="pt"><div class="pn">${esc(it.name)}</div><div class="pd">${esc(sub)}</div></span><span class="pa">${mlm(it.amount)}</span><span class="pc">›</span></button>`;
  }
  function pendingEntries() {
    const pend = L.sortItems(state.ml.items.filter(i => i.status !== 'received'));
    const pinned = pend.filter(i => i.link === 'salary' || i.link === 'mm').sort((a, b) => (a.link === 'salary' ? 0 : 1) - (b.link === 'salary' ? 0 : 1));
    const all = pinned.concat(pend.filter(i => i.link !== 'salary' && i.link !== 'mm'));
    return { counted: all.filter(inPending), off: all.filter(i => !inPending(i)) };
  }
  function renderPending() {
    const t = L.mlTotals(state.ml.accounts, state.ml.items), { counted, off } = pendingEntries();
    const n = counted.length + (counted.length === 1 ? ' entry' : ' entries');
    $('#pend-total').textContent = mlm(t.pending); $('#pend-count').textContent = n;
    $('#pend-upd').textContent = 'Pending updated · อัปเดตรอรับ ' + stampText(lastPendingTs());
    $('#pend-list').innerHTML = counted.length ? counted.map(pendRowHTML).join('') : '<div class="pempty">No pending entries · ไม่มีรายการรอรับ</div>';
    $('#pend-foot').textContent = mlm(counted.reduce((a, i) => a + i.amount, 0)); $('#pend-foot-s').textContent = n;
    $('#pend-off').innerHTML = off.length ? `<div class="flabel">Not counted · ไม่นับในยอดรอรับ</div><div class="items pendlist">${off.map(pendRowHTML).join('')}</div>` : '';
  }
  function openPending() { renderPending(); showSheetEl($('#pendsheet')); }
  function closePending() { pendReturn = false; hideSheetEl($('#pendsheet')); }
  function pendOpenEntry(it) { pendReturn = true; hideSheetEl($('#pendsheet')); openMLSheet(it, 'ml'); }
  // ---------- Money Left · เงินคงเหลือ ----------
  let mlform = null; let mlPhotoURL = null;
  function fmtDate(d) { const [y, m, dd] = String(d).split('-').map(Number); return new Date(y, m - 1, dd).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }); }
  function mlm(c, o) { return money(c, Object.assign({ auto: true }, o || {})); }
  function fmtStamp(ts) {
    const d = new Date(ts); const sameYear = d.getFullYear() === new Date().getFullYear();
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: sameYear ? undefined : 'numeric' }) + ', ' + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  }
  function syncBank() {
    const ac = state.ml.accounts = L.sortAccounts(state.ml.accounts);
    state.ml.bank = L.acctTotal(ac);
    state.ml.bankUpdated = ac.reduce((m, x) => Math.max(m, x.updated || 0), 0) || null;
  }
  async function saveAccounts() { syncBank(); await DB.setKV('mlAccounts', state.ml.accounts); }
  function primaryAccount() { const ac = state.ml.accounts; return ac.find(x => x.type === 'bank') || ac[0]; }
  // v1.8.8: "add to bank" when an entry is received can go to any account he picks. The entry remembers it (addedToBankAcctId),
  // so undo / "back to pending" / move subtract from the same account. Entries from before 1.8.8 have no id: they went to the first Bank account.
  async function mlAdjustAccount(acct, delta, ts) {
    if (!acct || !delta) return;
    acct.balance += delta; acct.updated = ts || Date.now(); await saveAccounts();
  }
  async function mlAdjustPrimary(delta, ts) { return mlAdjustAccount(primaryAccount(), delta, ts); }
  function creditedAccount(it) { return (it && it.addedToBankAcctId && state.ml.accounts.find(a => a.id === it.addedToBankAcctId)) || primaryAccount(); }
  function acctLabel(a) { return a ? a.name : 'the bank'; }
  // deltas: Map(accountId -> delta). Applies them together with one save so history logs one row per account.
  async function mlAdjustMany(deltas, ts) {
    let any = false;
    for (const [id, d] of deltas) { const a = state.ml.accounts.find(x => x.id === id); if (a && d) { a.balance += d; a.updated = ts || Date.now(); any = true; } }
    if (any) await saveAccounts();
  }
  function reversalsOf(items, sign) { // sign -1 = take back what was added
    const m = new Map();
    for (const it of items) { if (!it.addedToBank) continue; const a = creditedAccount(it); if (!a) continue; m.set(a.id, (m.get(a.id) || 0) + sign * it.amount); }
    return m;
  }
  function reversalNames(items) { const s = []; for (const it of items) if (it.addedToBank) { const n = acctLabel(creditedAccount(it)); if (!s.includes(n)) s.push(n); } return s.join(', ') || 'bank'; }
  const hasCashAccount = () => state.ml.accounts.some(a => a.type === 'cash');
  // "Or cash": if he has no Cash account yet, the picker offers one; choosing it creates a 💵 Cash account (balance 0, then credited).
  async function ensureCashAccount() {
    const c = state.ml.accounts.find(a => a.type === 'cash'); if (c) return c;
    const now = Date.now();
    const a = { id: 'acc-' + L.uid(), name: 'Cash', type: 'cash', balance: 0, updated: now, order: state.ml.accounts.length ? Math.max(...state.ml.accounts.map(x => x.order || 0)) + 1 : 0, created: now };
    state.ml.accounts.push(a); await saveAccounts();
    return a;
  }
  function acctPickBox() {
    const box = document.createElement('div'); box.className = 'acctpick';
    box.innerHTML = state.ml.accounts.map(x => `<button type="button" class="acctpick-row" data-acctpick="${esc(x.id)}"><span class="ap-ico">${ACCT_ICON[x.type] || '🏦'}</span><span class="ap-t"><b>${esc(x.name)}</b><small>${esc(acctTypeLabel(x.type))}</small></span><span class="ap-bal">${mlm(x.balance)}</span></button>`).join('')
      + (hasCashAccount() ? '' : `<button type="button" class="acctpick-row newcash" data-acctpick="__newcash"><span class="ap-ico">💵</span><span class="ap-t"><b>Cash · เงินสด</b><small>Cash · adds a Cash account</small></span><span class="ap-bal">${mlm(0)}</span></button>`);
    return box;
  }
  // Which account receives the money? One account and Cash already exists: that one, no extra question. Otherwise a picker listing every account (+ Cash). null = cancelled.
  function pickReceiveAccount(amount, opts) {
    const ac = state.ml.accounts || [];
    if (ac.length <= 1 && hasCashAccount()) return Promise.resolve(ac[0] || null);
    if (!ac.length) return Promise.resolve(null);
    opts = opts || {};
    const box = acctPickBox();
    return new Promise(resolve => {
      let done = false;
      box.addEventListener('click', async ev => {
        const b = ev.target.closest('[data-acctpick]'); if (!b || done) return; done = true; $('#dlg').hidden = true; haptic();
        if (b.dataset.acctpick === '__newcash') { try { resolve(await ensureCashAccount()); } catch (e) { toast('Couldn’t add the Cash account'); resolve(null); } return; }
        resolve(ac.find(x => x.id === b.dataset.acctpick) || null);
      });
      dialog({ title: opts.title || 'Receive into which account?', msg: opts.msg || `Add ${mlm(amount)} to the account that received it.`, extra: box, buttons: [{ label: 'Cancel', value: null }] })
        .then(() => { if (!done) { done = true; resolve(null); } });
    });
  }
  const ACCT_ICON = { bank: '🏦', cash: '💵' };
  function acctTypeLabel(t) { return t === 'cash' ? 'Cash' : 'Bank'; }
  function acctRowHTML(x) {
    return `<div class="mlitem acct" data-id="${esc(x.id)}" data-peek="">
      <button class="mldel" data-delacct="${esc(x.id)}" aria-label="Delete ${esc(x.name)}"><svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg><span>Delete · ลบ</span></button>
      <div class="mlslide"><button class="acctbody" data-acct="${esc(x.id)}"><span class="acct-ic">${ACCT_ICON[x.type]}</span><div class="it-main"><div class="it-title"><span class="t">${esc(x.name)}</span></div>
      <div class="it-sub">${acctTypeLabel(x.type)} · ${x.updated ? 'Updated ' + esc(fmtStamp(x.updated)) : 'Tap to set'}</div></div><div class="it-amt">${mlm(x.balance)}</div></button></div></div>`;
  }
  // Two books share the item UI: 'ml' = Main Money entries, 'mm' = Money Mother (separate store, separate totals)
  function bookItems(book) { return book === 'mm' ? state.mm.items : state.ml.items; }
  function bookOf(id) { return state.mm.items.some(x => x.id === id) ? 'mm' : 'ml'; }
  function findItem(id) { return state.ml.items.find(x => x.id === id) || state.mm.items.find(x => x.id === id) || null; }
  async function putBookItem(book, it) {
    const list = bookItems(book);
    await (book === 'mm' ? DB.putMM(it) : DB.putML(it));
    const i = list.findIndex(x => x.id === it.id);
    if (i >= 0) list[i] = it; else list.push(it);
    dropThumb(it.id);
  }
  async function deleteBookItem(book, id) {
    await (book === 'mm' ? DB.deleteMM(id) : DB.deleteML(id));
    if (book === 'mm') state.mm.items = state.mm.items.filter(x => x.id !== id); else state.ml.items = state.ml.items.filter(x => x.id !== id);
    dropThumb(id);
  }
  async function mlPutItem(it) { return putBookItem('ml', it); }
  // v1.6.3: an item can hold several photos: photo/thumb = the first, morePhotos = the rest (Blob[])
  function morePhotosOf(it) { return it && Array.isArray(it.morePhotos) ? it.morePhotos.filter(b => b instanceof Blob) : []; }
  function photoCount(it) { return it && it.photo ? 1 + morePhotosOf(it).length : 0; }
  // ---------- v1.8.7 multi-select + scan receipt ----------
  let sel = null; // { book: 'ml'|'mm', ids: Set }
  let addBook = 'ml', addPendReturn = false;
  function selckHTML(it) {
    const skip = isSalary(it) || isLinked(it), on = !!(sel && sel.ids.has(it.id) && !skip);
    return `<span class="selck" aria-hidden="true">${on ? '✓' : ''}</span>`;
  }
  function selToolsHTML(book) {
    if (sel && sel.book === book) return `<span class="seltools"><button type="button" class="linkbtn" data-selall="${book}">Select all</button> · <button type="button" class="linkbtn" data-selclear="${book}">Clear</button> · <button type="button" class="linkbtn" data-seldone="${book}">Done</button></span>`;
    return `<button type="button" class="linkbtn" data-selstart="${book}">Select · เลือก</button>`;
  }
  function selectable(it, book) { return !!(it && !(book !== 'mm' && (isSalary(it) || isLinked(it)))); }
  function selectedItems() {
    if (!sel) return [];
    const list = bookItems(sel.book);
    return [...sel.ids].map(id => list.find(i => i.id === id)).filter(Boolean);
  }
  function startSelect(book, firstId) {
    closeOpenRow(); closePeek();
    sel = { book: book === 'mm' ? 'mm' : 'ml', ids: new Set() };
    if (firstId) {
      const it = findItem(firstId);
      if (it && selectable(it, sel.book)) sel.ids.add(firstId);
      else toast(isSalary(it) ? '💰 Salary can’t be selected in a group' : '🔗 The Money Mother linked entry can’t be selected');
    }
    haptic(); render();
  }
  function endSelect() { sel = null; document.body.classList.remove('selecting'); $('#selbar').hidden = true; $('#view-moneyleft').classList.remove('selecting'); $('#view-mother').classList.remove('selecting'); render(); }
  function toggleSel(id) {
    if (!sel) return;
    const it = findItem(id);
    if (!it || (sel.book === 'mm' ? bookOf(id) !== 'mm' : bookOf(id) !== 'ml')) return;
    if (!selectable(it, sel.book)) { toast(isSalary(it) ? '💰 Salary can’t be selected in a group' : '🔗 The Money Mother linked entry can’t be selected'); return; }
    if (sel.ids.has(id)) sel.ids.delete(id); else sel.ids.add(id);
    const row = document.querySelector('.mlitem[data-id="' + id.replace(/"/g, '') + '"]');
    if (row) { row.classList.toggle('selon', sel.ids.has(id)); const ck = $('.selck', row); if (ck) ck.textContent = sel.ids.has(id) ? '✓' : ''; }
    renderSelectBar();
  }
  function selectAll(book) {
    if (!sel || sel.book !== book) return;
    bookItems(book).forEach(i => { if (selectable(i, book)) sel.ids.add(i.id); });
    render();
  }
  function renderSelectBar() {
    const bar = $('#selbar');
    if (!sel) { if (bar) bar.hidden = true; document.body.classList.remove('selecting'); if ($('#view-moneyleft')) $('#view-moneyleft').classList.remove('selecting'); if ($('#view-mother')) $('#view-mother').classList.remove('selecting'); return; }
    document.body.classList.add('selecting');
    $('#view-moneyleft').classList.toggle('selecting', sel.book === 'ml');
    $('#view-mother').classList.toggle('selecting', sel.book === 'mm');
    bar.hidden = false;
    const items = selectedItems(), n = items.length, mm = sel.book === 'mm';
    const pend = items.filter(i => i.status !== 'received');
    $('#sel-n').textContent = n + (n === 1 ? ' selected · ที่เลือก' : ' selected · ที่เลือก');
    $('#sel-recv-l').textContent = mm ? (pend.length ? 'Repaid' : 'Owed again') : (pend.length ? 'Received' : 'Pending again');
    $('#sel-move-l').textContent = mm ? 'To Main' : 'To Mom';
    $$('#selbar .selbar-acts button').forEach(b => { b.disabled = !n; });
  }

  async function bulkReceiveOrBack() {
    const items = selectedItems(); if (!items.length) return;
    const mm = sel.book === 'mm';
    const pend = items.filter(i => i.status !== 'received');
    const rec = items.filter(i => i.status === 'received');
    if (pend.length) return bulkMark(pend, true, mm);
    if (rec.length) return bulkMark(rec, false, mm);
  }
  async function bulkMark(items, toReceived, mm) {
    const sum = items.reduce((a, i) => a + i.amount, 0), n = items.length, ts = Date.now();
    const verb = toReceived ? (mm ? 'repaid' : 'received') : (mm ? 'owed again' : 'pending again');
    const title = toReceived ? (mm ? `Mark ${n} repaid? · แม่คืนแล้ว` : `Mark ${n} received? · ได้รับแล้ว`) : (mm ? `Move ${n} back to owed?` : `Move ${n} back to pending?`);
    const bankable = toReceived; // v1.8.9: Money Mother repaid can add to an account too
    const unbank = !toReceived && items.some(i => i.addedToBank);
    const buttons = [];
    const many = state.ml.accounts.length > 1 || !hasCashAccount();
    const RV = mm ? 'Repaid' : 'Received';
    if (bankable) buttons.push({ label: many ? `${RV} + add ${mlm(sum)} to an account…` : `${RV} + add ${mlm(sum)} to ${acctLabel(state.ml.accounts[0])}`, value: 'bank', bold: true }, { label: mm ? 'Repaid only (don’t change balance)' : 'Received only', value: 'only' });
    else if (unbank) buttons.push({ label: `${mm ? 'Owed' : 'Pending'} + subtract ${mlm(items.filter(i => i.addedToBank).reduce((a, i) => a + i.amount, 0))} from ${reversalNames(items)}`, value: 'bank', bold: true }, { label: mm ? 'Back to owed' : 'Back to pending', value: 'only' });
    else buttons.push({ label: mm ? (toReceived ? 'Repaid' : 'Back to owed') : (toReceived ? 'Received' : 'Back to pending'), value: 'only', bold: true });
    buttons.push({ label: 'Cancel', value: null });
    const a = await dialog({ title, msg: `${entriesWord(n)} · ${mlm(sum)}`, buttons, stack: true });
    if (!a) return;
    const bank = a === 'bank';
    let acct = null, deltas = new Map();
    if (bank && toReceived) { acct = await pickReceiveAccount(sum, mm ? { title: 'Mom paid back into which account?', msg: `Add ${mlm(sum)} to the account that got the money.` } : undefined); if (!acct) return; deltas.set(acct.id, sum); }
    else if (bank) deltas = reversalsOf(items, -1);
    const where = acct ? acct.name : bank ? reversalNames(items) : '';
    const before = items.map(i => Object.assign({}, i));
    const upd = items.map(i => {
      const x = Object.assign({}, i, {
        status: toReceived ? 'received' : 'pending',
        receivedAt: toReceived ? ts : null,
        addedToBank: toReceived && bank,
        updated: ts,
        settleBatch: 'bulk-' + ts.toString(36)
      });
      if (toReceived && bank && acct) x.addedToBankAcctId = acct.id; else if (!toReceived) delete x.addedToBankAcctId;
      return x;
    });
    const label = (toReceived ? (mm ? 'Mom returned ' : 'Received ') : (mm ? 'Back to owed ' : 'Back to pending ')) + mlm(sum) + ' (' + entriesWord(n) + ')' + (bank && toReceived ? ' → ' + where : bank ? ' (taken from ' + where + ')' : '');
    try {
      cause(label);
      if (bank) await mlAdjustMany(deltas, ts);
      if (mm) await DB.putMMs(upd); else await DB.putMLs(upd);
    } catch (e) { await dialog({ title: 'Couldn’t save', msg: String(e && e.message || e) }); return; }
    const list = bookItems(mm ? 'mm' : 'ml');
    for (const x of upd) { const i = list.findIndex(y => y.id === x.id); if (i >= 0) list[i] = x; dropThumb(x.id); }
    endSelect(); haptic(); render(); requestPersist();
    toast('Marked ' + entriesWord(n) + ' ' + verb + ' · ' + mlm(sum) + (where ? (toReceived ? ' → ' + where : ' · from ' + where) : ''), { label: 'Undo', run: () => undoBulkMark(before, deltas, mm, sum, where) });
  }
  async function undoBulkMark(before, deltas, mm, sum, where) {
    const back = before.map(b => Object.assign({}, b, { updated: Date.now() }));
    cause('Undo: ' + mlm(sum) + (where ? ' (' + where + ')' : ''));
    if (deltas && deltas.size) { const rev = new Map(); for (const [id, d] of deltas) rev.set(id, -d); await mlAdjustMany(rev, Date.now()); }
    if (mm) await DB.putMMs(back); else await DB.putMLs(back);
    const list = bookItems(mm ? 'mm' : 'ml');
    for (const x of back) { const i = list.findIndex(y => y.id === x.id); if (i >= 0) list[i] = x; dropThumb(x.id); }
    haptic(); render(); toast('Undone · ' + entriesWord(back.length));
  }

  async function bulkDelete() {
    const items = selectedItems(); if (!items.length) return;
    const sum = items.reduce((a, i) => a + i.amount, 0);
    if (!(await confirmDlg('Delete ' + entriesWord(items.length) + '?', items.map(i => i.name + ' · ' + mlm(i.amount)).join('\n') + '\n\nThis can’t be undone.', 'Delete', true))) return;
    cause('Deleted ' + mlm(sum) + ' (' + entriesWord(items.length) + ')');
    const book = sel.book;
    for (const it of items) await deleteBookItem(book, it.id);
    endSelect(); haptic(); toast('Deleted · ' + entriesWord(items.length)); render();
  }

  async function bulkMove() {
    const items = selectedItems(); if (!items.length) return;
    const from = sel.book, to = from === 'mm' ? 'ml' : 'mm';
    const banked = items.filter(i => i.status === 'received' && i.addedToBank);
    const bankSum = banked.reduce((a, i) => a + i.amount, 0);
    const toName = to === 'mm' ? 'Money Mother' : 'Main Money';
    const buttons = [{ label: 'Move to ' + toName, value: 'move', bold: !banked.length }];
    if (banked.length) buttons.unshift({ label: `Move + subtract ${mlm(bankSum)} from ${reversalNames(banked)}`, value: 'move-sub', bold: true });
    buttons.push({ label: 'Cancel', value: null });
    const a = await dialog({ title: 'Move ' + entriesWord(items.length) + ' to ' + toName + '?', msg: items.map(i => i.name + ' · ' + mlm(i.amount)).join('\n') + '\n\nPhotos, date, note and amount are kept. Status there: ' + (to === 'mm' ? 'Owed' : 'Pending') + '.', buttons, stack: true });
    if (!a) return;
    const ts = Date.now(), dest = bookItems(to);
    let order = dest.length ? Math.max(...dest.map(i => i.order || 0)) : 0;
    const moved = items.map(it => {
      order += 1;
      const x = Object.assign({}, it, {
        id: (to === 'mm' ? 'm-' : 'i-') + L.uid(), status: 'pending', receivedAt: null, addedToBank: false, groupId: null,
        order, updated: ts, movedFrom: from, movedAt: ts,
        photo: it.photo || null, thumb: it.thumb || null, morePhotos: morePhotosOf(it).slice()
      });
      delete x.addedToBankAcctId;
      if (to === 'mm') { x.tag = ''; if (!x.date) x.date = L.dayKey(it.created || ts); }
      return x;
    });
    cause('Moved ' + entriesWord(items.length) + (to === 'mm' ? ' to Money Mother' : ' to Main Money'));
    try {
      if (a === 'move-sub' && bankSum) await mlAdjustMany(reversalsOf(banked, -1), ts);
      if (to === 'mm') await DB.putMMs(moved); else await DB.putMLs(moved);
      for (const x of moved) dest.push(x);
      for (const it of items) await deleteBookItem(from, it.id);
    } catch (e) { await dialog({ title: 'Move failed', msg: String(e && e.message || e) }); return; }
    endSelect(); haptic(); toast('Moved ' + entriesWord(moved.length) + ' to ' + toName); requestPersist();
    setView(to === 'mm' ? 'mother' : 'moneyleft');
  }

  function bulkCopy() {
    const items = selectedItems(); if (!items.length) return;
    const lines = items.map(i => (i.date ? i.date + '  ' : '') + i.name + '  ' + mlm(i.amount)).join('\n');
    const text = lines + '\n' + 'รวม ' + mlm(items.reduce((a, i) => a + i.amount, 0));
    showTextDialog('Copy selected · คัดลอกที่เลือก', text);
  }

  function openAddChooser(book, fromPend) {
    addBook = book === 'mm' ? 'mm' : 'ml';
    addPendReturn = !!fromPend;
    $('#add-title').textContent = addBook === 'mm' ? 'Add Mom item · เพิ่มรายการแม่' : 'Add entry · เพิ่มรายการ';
    showSheetEl($('#addsheet'));
  }
  function closeAddChooser() { hideSheetEl($('#addsheet')); }
  function addManual() {
    if (addPendReturn) pendReturn = true;
    closeAddChooser();
    openMLSheet(null, addBook);
  }
  function addScanPick() {
    // Must open the file picker inside this tap (iOS drops it after an await)
    $('#scan-file').click();
  }
  async function fillFromReceipt(file, isNew) {
    let photo, thumb;
    try {
      const p = await processPhoto(file);
      photo = p.photo; thumb = p.thumb;
    } catch (e) {
      await dialog({ title: 'Photo problem', msg: (e && e.message) || 'Could not use that photo.' });
      return null;
    }
    if (isNew) {
      if (addPendReturn) pendReturn = true;
      closeAddChooser();
      openMLSheet(null, addBook);
      if (!mlform) return photo;
      mlform.photo = photo; mlform.thumb = thumb; mlRenderPhoto();
      $('#ml-name').value = '';
    } else if (mlform) {
      if (!mlform.photo) { mlform.photo = photo; mlform.thumb = thumb; } else mlform.more.push(photo);
      mlRenderPhoto();
    }
    await runOcrIntoForm(photo);
    return photo;
  }
  async function runOcrIntoForm(blob) {
    const ban = $('#ml-scan-ban');
    if (ban) { ban.hidden = false; ban.textContent = 'Reading the receipt on this phone…'; }
    try {
      if (!window.OCR || !window.OCR.recognize) throw new Error('Scanner missing');
      const r = await window.OCR.recognize(blob, t => { if (ban) ban.textContent = t; });
      const bits = [];
      if (r && r.amount != null) { $('#ml-amount').value = (r.amount / 100).toFixed(2).replace(/\.00$/, ''); bits.push(mlm(r.amount)); }
      if (r && r.date) { $('#ml-date').value = r.date; bits.push(fmtDate(r.date)); }
      if (!bits.length) toast("Couldn't read amount — enter manually");
      else toast('Read ' + bits.join(' · ') + (r.amount == null ? " — couldn't read the amount, enter it" : '') + ' · type the name');
      return r;
    } catch (e) {
      console.warn('ocr failed', e);
      toast("Couldn't read amount — enter manually");
      return null;
    } finally { if (ban) ban.hidden = true; }
  }

  function linkedItemHTML(it) {
    const t = L.mmTotals(state.mm.items); const url = thumbURL(it);
    const ico = url ? `<div class="ico"><img src="${url}" alt="" loading="lazy" draggable="false"><span class="badge">📷</span></div>` : '';
    const sub = ['Auto · ' + t.owedCount + (t.owedCount === 1 ? ' item owed' : ' items owed'), it.note ? esc(it.note.split('\n')[0]) : null].filter(Boolean).join(' · ');
    return `<div class="mlitem linked sel-skip" data-id="${esc(it.id)}" data-peek="${it.photo ? esc(it.id) : ''}">${selckHTML(it)}
      <div class="mlslide"><span class="mllinkico" aria-hidden="true">🔗</span>
      <button class="mlbody" data-mlitem="${esc(it.id)}">${ico}<div class="it-main"><div class="it-title"><span class="t">${esc(it.name)}</span></div><div class="it-sub"><span class="linkpill">🔗 Money Mother</span> ${sub}</div></div>
      <div class="it-amt" id="ml-link-amt">${mlm(it.amount)}</div></button></div></div>`;
  }
  function salaryItemHTML(it) {
    const on = it.on !== false;
    return `<div class="mlitem salary ${on ? '' : 'saloff'} sel-skip" data-id="${esc(it.id)}">${selckHTML(it)}
      <div class="mlslide"><span class="mllinkico" aria-hidden="true">💰</span>
      <button class="mlbody" data-mlitem="${esc(it.id)}"><div class="it-main"><div class="it-title"><span class="t">${esc(it.name)}</span></div>
      <div class="it-sub"><span class="salpill">${on ? '💰 Salary · On' : '💰 Salary · Off'}</span> ${esc(it.date ? fmtDate(it.date) : '')}${on ? '' : ' · not in Total'}</div></div>
      <div class="it-amt" id="ml-sal-amt">${mlm(it.amount)}</div></button></div></div>`;
  }
  function mlItemHTML(it, rec, book) {
    if (isSalary(it) && book !== 'mm' && !rec) return salaryItemHTML(it);
    if (isLinked(it) && book !== 'mm' && !rec) return linkedItemHTML(it);
    const url = thumbURL(it); const mm = book === 'mm';
    const ico = url ? `<div class="ico"><img src="${url}" alt="" loading="lazy" draggable="false"><span class="badge">📷</span></div>` : '';
    const sub = rec ? [it.receivedAt ? (mm ? 'repaid ' : 'received ') + esc(fmtStamp(it.receivedAt)) : null, it.addedToBank ? 'added to ' + acctLabel(creditedAccount(it)) : null, mm && it.date ? 'spent ' + esc(fmtDate(it.date)) : null].filter(Boolean).join(' · ')
      : [it.date ? esc(fmtDate(it.date)) : null, it.note ? esc(it.note.split('\n')[0]) : null, it.photo ? '📷' + (photoCount(it) > 1 ? ' ' + photoCount(it) : '') : null].filter(Boolean).join(' · ');
    const onSel = !!(sel && sel.ids.has(it.id));
    return `<div class="mlitem ${rec ? 'rec' : ''}${onSel ? ' selon' : ''}" data-id="${esc(it.id)}" data-peek="${it.photo ? esc(it.id) : ''}">${selckHTML(it)}
      <button class="mldel" data-del="${esc(it.id)}" aria-label="Delete ${esc(it.name)}"><svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg><span>Delete · ลบ</span></button>
      <div class="mlslide"><button class="mlcheck ${rec ? 'done' : ''}" data-${rec ? 'unrecv' : 'recv'}="${esc(it.id)}" aria-label="${rec ? (mm ? 'Move back to owed' : 'Move back to pending') : (mm ? 'Mark repaid' : 'Mark received')}"><i></i></button>
      <button class="mlbody" data-mlitem="${esc(it.id)}">${ico}<div class="it-main"><div class="it-title"><span class="t">${esc(it.name)}</span>${it.tag ? `<span class="tagpill">${esc(it.tag)}</span>` : ''}</div>${sub ? `<div class="it-sub">${sub}</div>` : ''}</div>
      <div class="it-amt">${mlm(it.amount)}</div></button></div></div>`;
  }
  function renderMother() {
    const items = state.mm.items, t = L.mmTotals(items);
    $('#mm-owed').textContent = mlm(t.owed); $('#mm-owed-2').textContent = mlm(t.owed);
    $('#mm-owed-n').textContent = t.owedCount + (t.owedCount === 1 ? ' item' : ' items');
    $('#mm-repaid').textContent = mlm(t.repaid);
    $('#mm-repaid-n').textContent = t.repaidCount + (t.repaidCount === 1 ? ' item' : ' items');
    $('#mm-settle').hidden = !(t.owed > 0 && t.owedCount > 0);
    $('#mm-settle-sub').textContent = `${t.owedCount} owed · ${mlm(t.owed)} · all or choose entries`;
    if (!$('#settlesheet').hidden && settle) renderSettle();
    const owed = L.sortItems(items.filter(i => i.status !== 'received'));
    $('#mm-list').innerHTML = `<div class="flabel">Mom owes · แม่ค้าง ${selToolsHTML('mm')}</div><div class="items">${owed.map(it => mlItemHTML(it, false, 'mm')).join('')}<button class="mladd" data-additem="mm">＋ Add item · เพิ่มรายการ</button></div>
      <div class="mltotal"><div><div class="mlt-l">Outstanding · ค้างอยู่</div><div class="mlt-s">${t.owedCount} owed · repaid ${mlm(t.repaid)}</div></div><div class="mlt-v" id="mm-total-foot">${mlm(t.owed)}</div></div>`;
    $('#mm-empty').hidden = !!items.length;
    const rec = items.filter(i => i.status === 'received').sort((a, b) => (b.receivedAt || 0) - (a.receivedAt || 0));
    $('#mm-rec-h').hidden = $('#mm-received').hidden = !rec.length;
    $('#mm-rec-sum').textContent = rec.length ? `${entriesWord(rec.length)} · ${mlm(t.repaid)}` : '';
    // v1.8.9: repaid entries grouped by month (collapsed by default; tap a month to open it)
    const months = repaidMonths(rec);
    if (sel && sel.book === 'mm') months.forEach(m => { if (m.items.some(i => sel.ids.has(i.id))) mmOpenMonths.add(m.key); });
    $('#mm-received').innerHTML = months.map(m => {
      const open = mmOpenMonths.has(m.key);
      return `<div class="mmmonth${open ? ' open' : ''}" data-mmmonth="${esc(m.key)}">
        <button type="button" class="mmmonth-h" data-mmmonth-t="${esc(m.key)}" aria-expanded="${open}"><span class="mmm-t"><b>${esc(m.en)}</b><small>${esc(m.th)}</small></span>
        <span class="mmm-s"><b>${mlm(m.sum)}</b><small>${entriesWord(m.items.length)}</small></span><span class="mmm-chev" aria-hidden="true">›</span></button>
        <div class="mmmonth-b"><div class="mmmonth-in"><div class="items">${m.items.map(it => mlItemHTML(it, true, 'mm')).join('')}</div></div></div></div>`;
    }).join('');
  }
  // ---------- v1.8.9 Money Mother repaid: months, account, reset ----------
  const mmOpenMonths = new Set(); // which repaid months are open (this session only)
  function repaidMonthKey(it) {
    if (it.receivedAt) { const d = new Date(it.receivedAt); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); }
    return /^\d{4}-\d\d/.test(it.date || '') ? it.date.slice(0, 7) : L.dayKey(it.updated || it.created || Date.now()).slice(0, 7);
  }
  function repaidMonths(rec) {
    const m = new Map();
    for (const it of rec) { const k = repaidMonthKey(it); if (!m.has(k)) m.set(k, []); m.get(k).push(it); }
    return [...m.keys()].sort().reverse().map(k => {
      const d = new Date(+k.slice(0, 4), +k.slice(5, 7) - 1, 1);
      return { key: k, items: m.get(k), sum: m.get(k).reduce((a, i) => a + i.amount, 0),
        en: d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }), th: d.toLocaleDateString('th-TH', { month: 'short', year: 'numeric' }) };
    });
  }
  function toggleRepaidMonth(key) {
    const box = document.querySelector(`.mmmonth[data-mmmonth="${CSS.escape(key)}"]`); if (!box) return;
    const open = !box.classList.contains('open');
    if (open) mmOpenMonths.add(key); else mmOpenMonths.delete(key);
    box.classList.toggle('open', open); $('.mmmonth-h', box).setAttribute('aria-expanded', String(open)); haptic();
  }
  // Mom paid back: where did the money go? 'acct' object, 'only' (no balance change) or null (cancelled).
  async function pickRepaidDest(sum, what) {
    const many = state.ml.accounts.length > 1 || !hasCashAccount();
    const a = await dialog({ title: 'Mom paid back · แม่คืนเงิน', msg: `${what} · ${mlm(sum)}\n\nAdd it to the account the money went into? ` + (many ? 'You’ll choose the account next.' : `It goes to ${acctLabel(state.ml.accounts[0])}.`),
      buttons: [{ label: many ? `Repaid + add ${mlm(sum)} to an account…` : `Repaid + add ${mlm(sum)} to ${acctLabel(state.ml.accounts[0])}`, value: 'bank', bold: true }, { label: 'Repaid only (don’t change balance)', value: 'only' }, { label: 'Cancel', value: null }], stack: true });
    if (!a) return null;
    if (a === 'only') return 'only';
    return (await pickReceiveAccount(sum, { title: 'Mom paid back into which account?', msg: `Add ${mlm(sum)} to the account that got the money.` })) || null;
  }
  async function resetRepaid() {
    const rec = state.mm.items.filter(i => i.status === 'received'); if (!rec.length) { toast('Nothing repaid yet'); return; }
    const sum = rec.reduce((a, i) => a + i.amount, 0);
    const ok = await confirmDlg('Reset repaid? · ล้างรายการคืนแล้ว', `Clears ${entriesWord(rec.length)} repaid · ${mlm(sum)} from Money Mother.\n\nOwed entries stay. Bank and cash balances already updated stay as they are (nothing is subtracted).`, 'Reset', true);
    if (!ok) return;
    const before = rec.map(i => Object.assign({}, i));
    cause(`Reset repaid: ${mlm(sum)} (${entriesWord(rec.length)})`);
    try { for (const it of rec) await deleteBookItem('mm', it.id); }
    catch (e) { await dialog({ title: 'Couldn’t reset', msg: String(e && e.message || e) }); render(); return; }
    mmOpenMonths.clear(); haptic(); render(); requestPersist();
    toast(`Repaid cleared · ${entriesWord(rec.length)}`, { label: 'Undo', run: async () => {
      const back = before.filter(b => !state.mm.items.some(i => i.id === b.id));
      await DB.putMMs(back); for (const x of back) { state.mm.items.push(x); dropThumb(x.id); }
      haptic(); render(); toast('Repaid entries back');
    } });
  }
  // v1.8.9: repaid can add the money to a Main Money account (bank or 💵 Cash). The Mom entry keeps addedToBank + addedToBankAcctId
  // (same fields as Main Money received), so back-to-owed / undo take it out of that same account.
  async function markRepaid(it) {
    const dest = await pickRepaidDest(it.amount, it.name); if (!dest) return;
    const acct = dest === 'only' ? null : dest, now = Date.now(), before = Object.assign({}, it);
    const upd = Object.assign({}, it, { status: 'received', receivedAt: now, addedToBank: !!acct, updated: now });
    if (acct) upd.addedToBankAcctId = acct.id; else delete upd.addedToBankAcctId;
    cause(acct ? `Mom returned: ${it.name} → ${acct.name}` : `Mom returned: ${it.name}`);
    if (acct) await mlAdjustAccount(acct, it.amount, now);
    await putBookItem('mm', upd); haptic(); render(); requestPersist();
    toast(acct ? `Repaid · added to ${acct.name}` : 'Marked repaid · คืนแล้ว', { label: 'Undo', run: async () => {
      const cur = state.mm.items.find(i => i.id === it.id); if (!cur || cur.status !== 'received' || cur.receivedAt !== now) { toast('Nothing to undo'); return; }
      cause(acct ? `Undo: Mom returned ${it.name} (from ${acct.name})` : `Undo: Mom returned ${it.name}`);
      if (acct) await mlAdjustAccount(state.ml.accounts.find(a => a.id === acct.id), -it.amount, Date.now());
      await putBookItem('mm', Object.assign({}, before, { updated: Date.now() })); haptic(); render(); toast('Undone · back to owed');
    } });
  }
  async function markOwed(it) {
    const btns = [];
    if (it.addedToBank) btns.push({ label: `Owed + subtract ${mlm(it.amount)} from ${acctLabel(creditedAccount(it))}`, value: 'bank', bold: true });
    btns.push({ label: 'Back to owed', value: 'only', bold: !it.addedToBank }, { label: 'Cancel', value: null });
    const a = await dialog({ title: 'Move back to owed?', msg: `${it.name} · ${mlm(it.amount)}` + (it.addedToBank ? `\n\nIt was added to ${acctLabel(creditedAccount(it))} when repaid.` : ''), buttons: btns, stack: true });
    if (!a) return;
    const now = Date.now(), from = a === 'bank' ? creditedAccount(it) : null;
    cause(from ? `Back to owed: ${it.name} (taken from ${from.name})` : `Back to owed: ${it.name}`);
    if (from) await mlAdjustAccount(from, -it.amount, now);
    const back = Object.assign({}, it, { status: 'pending', receivedAt: null, addedToBank: false, updated: now }); delete back.addedToBankAcctId;
    await putBookItem('mm', back); toast(from ? `Moved back to owed · taken from ${from.name}` : 'Moved back to owed'); render();
  }

  // ---------- v1.8.5 Mom returned · แม่คืนเงิน (settle all or chosen owed entries in one go) ----------
  // Same effect as "Mark repaid" on each entry (status 'received' + receivedAt, nothing deleted, bank untouched), but written in one
  // batch and rendered once, so the linked Main Money entry recomputes once and Pending history gets ONE row with one cause label.
  let settle = null; // { mode: 'all'|'partial', sel: Set(id) }
  const owedMM = () => L.sortItems(state.mm.items.filter(i => i.status !== 'received'));
  const entriesWord = n => n + (n === 1 ? ' entry' : ' entries');
  function openSettle(mode) {
    const owed = owedMM(); if (!owed.length) { toast('Nothing owed · ไม่มียอดค้าง'); return; }
    settle = { mode: mode === 'partial' ? 'partial' : 'all', sel: new Set() };
    renderSettle(); showSheetEl($('#settlesheet')); haptic();
  }
  function closeSettle() { settle = null; hideSheetEl($('#settlesheet')); }
  function settleChosen() {
    const owed = owedMM();
    const chosen = settle.mode === 'all' ? owed : owed.filter(i => settle.sel.has(i.id));
    return { owed, chosen, sum: chosen.reduce((a, i) => a + i.amount, 0), total: owed.reduce((a, i) => a + i.amount, 0) };
  }
  function renderSettle() {
    if (!settle) return;
    const { owed, chosen, sum, total } = settleChosen();
    for (const id of [...settle.sel]) if (!owed.some(i => i.id === id)) settle.sel.delete(id);
    const all = settle.mode === 'all';
    $('#settle-seg').classList.toggle('income', !all);
    $$('#settle-seg button').forEach(b => b.classList.toggle('on', b.dataset.mode === settle.mode));
    $('#settle-sum-l').textContent = all ? 'Mom returns everything · แม่คืนทั้งหมด' : 'Selected · ที่เลือก';
    $('#settle-total').textContent = mlm(sum);
    $('#settle-count').textContent = all ? `All ${entriesWord(owed.length)}` : `${chosen.length} of ${entriesWord(owed.length)}`;
    $('#settle-left').textContent = mlm(total - sum);
    $('#settle-tools').hidden = all;
    const list = $('#settle-list'); list.classList.toggle('allmode', all);
    list.innerHTML = owed.map(it => {
      const on = all || settle.sel.has(it.id);
      return `<button type="button" class="srow" role="checkbox" aria-checked="${on}" data-sid="${esc(it.id)}"><span class="ck">${on ? '✓' : ''}</span>
        <span class="sr-t"><div class="sr-n">${esc(it.name)}</div><div class="sr-d">${it.date ? esc(fmtDate(it.date)) : 'no date'}${it.tag ? ' · ' + esc(it.tag) : ''}</div></span><span class="sr-a">${mlm(it.amount)}</span></button>`;
    }).join('');
    const ok = $('#settle-ok'); ok.disabled = !chosen.length;
    ok.textContent = all ? 'Return all' : (chosen.length ? `Return ${chosen.length}` : 'Return');
  }
  async function confirmSettle() {
    if (!settle) return;
    const { chosen, sum } = settleChosen();
    if (!chosen.length) { toast('Choose at least one entry · เลือกรายการ'); haptic(); return; }
    const dest = await pickRepaidDest(sum, settle.mode === 'all' ? `All ${entriesWord(chosen.length)}` : entriesWord(chosen.length)); if (!dest || !settle) return;
    const acct = dest === 'only' ? null : dest;
    const ts = Date.now(), batch = 'settle-' + ts.toString(36);
    const before = chosen.map(i => Object.assign({}, i));
    const upd = chosen.map(i => { const x = Object.assign({}, i, { status: 'received', receivedAt: ts, updated: ts, settledAt: ts, settleBatch: batch, addedToBank: !!acct }); if (acct) x.addedToBankAcctId = acct.id; else delete x.addedToBankAcctId; return x; });
    const label = `Mom returned ${mlm(sum)} (${entriesWord(upd.length)})` + (acct ? ' → ' + acct.name : '');
    try { cause(label); if (acct) await mlAdjustAccount(acct, sum, ts); cause(label); await DB.putMMs(upd); }
    catch (e) { await dialog({ title: 'Couldn’t save', msg: String(e && e.message || e) }); return; }
    for (const x of upd) { const i = state.mm.items.findIndex(y => y.id === x.id); if (i >= 0) state.mm.items[i] = x; dropThumb(x.id); }
    cause(label); closeSettle(); haptic(); render(); requestPersist();
    toast(`Marked ${entriesWord(upd.length)} returned · ${mlm(sum)}` + (acct ? ' → ' + acct.name : ''), { label: 'Undo', run: () => undoSettle(batch, before, sum, acct && acct.id) });
  }
  async function undoSettle(batch, before, sum, acctId) {
    const back = before.filter(b => { const cur = state.mm.items.find(i => i.id === b.id); return cur && cur.settleBatch === batch && cur.status === 'received'; })
      .map(b => Object.assign({}, b, { updated: Date.now() }));
    if (!back.length) { toast('Nothing to undo'); return; }
    const acct = acctId && state.ml.accounts.find(a => a.id === acctId), amt = back.reduce((a, i) => a + i.amount, 0);
    cause(`Undo: Mom returned ${mlm(amt)}` + (acct ? ` (from ${acct.name})` : ''));
    if (acct) await mlAdjustAccount(acct, -amt, Date.now());
    await DB.putMMs(back);
    for (const x of back) { const i = state.mm.items.findIndex(y => y.id === x.id); if (i >= 0) state.mm.items[i] = x; dropThumb(x.id); }
    haptic(); render(); toast(`Undone · ${entriesWord(back.length)} back to owed`);
  }
  // ---------- designed report export (PNG via canvas + real PDF file, on-device; v1.8.4: PDF is shared/saved, not printed) ----------
  let lastExport = null;
  function fullStamp(ts) { return new Date(ts).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); }
  function cardOf(it, book, rec) {
    const when = [it.date ? fmtDate(it.date) : null, rec && it.receivedAt ? (book === 'mm' ? 'repaid ' : 'received ') + fullStamp(it.receivedAt) : 'added ' + fullStamp(it.created || it.updated || Date.now())].filter(Boolean).join(' · ');
    if (book !== 'mm' && isSalary(it)) return { name: '💰 ' + it.name, amount: mlm(it.amount), when: (it.on !== false ? 'On · counts in Total' : 'Off · not in Total') + (it.date ? ' · ' + fmtDate(it.date) : ''), tag: '', note: it.note || '', photo: it.photo || null, muted: it.on === false, badge: it.on !== false ? 'Salary · เงินเดือน' : 'Salary off', badgeBg: it.on !== false ? '#ECFDF3' : '#F3F4F6', badgeColor: it.on !== false ? '#15803D' : '#6B7280' };
    if (book !== 'mm' && isLinked(it)) return { name: '🔗 ' + it.name, amount: mlm(it.amount), when: 'Auto · = Money Mother owed (แม่ค้าง)', tag: '', note: it.note || '', photo: it.photo || null, muted: false, badge: 'Linked · Money Mother', badgeBg: '#EEF2FF', badgeColor: '#4338CA' };
    const badge = book === 'mm' ? (rec ? { badge: 'Repaid · คืนแล้ว' } : { badge: 'Owed · ค้าง', badgeBg: '#FFF7ED', badgeColor: '#C2410C' }) : (rec ? { badge: 'Received' } : {});
    return Object.assign({ name: it.name, amount: mlm(it.amount), when, tag: it.tag || '', note: it.note || '', photo: it.photo || null, muted: !!rec }, badge);
  }
  function cardsOf(it, book, rec) { // main card + one photo card per extra photo (keeps report pages small for iOS)
    const more = it.photo ? morePhotosOf(it) : [], n = more.length + 1;
    return [cardOf(it, book, rec)].concat(more.map((p, i) => ({ cont: true, name: it.name, caption: `${it.name} · รูป ${i + 2}/${n}`, amount: '', when: '', photo: p, muted: !!rec })));
  }
  function mlReportModel() {
    const ml = state.ml, t = L.mlTotals(ml.accounts, ml.items), now = Date.now();
    const pend = L.sortItems(ml.items.filter(i => i.status !== 'received'));
    const rec = ml.items.filter(i => i.status === 'received').sort((a, b) => (b.receivedAt || 0) - (a.receivedAt || 0)).slice(0, 50);
    return { theme: 'main', title: 'Main Money', subtitle: 'เงินคงเหลือ', stamp: fullStamp(now), updated: stampLines('ml'), hero: { label: 'Total · รวม', value: mlm(t.total) },
      stats: [{ label: 'Accounts · บัญชี', value: mlm(t.bank), sub: ml.accounts.length + (ml.accounts.length === 1 ? ' account' : ' accounts') },
        { label: 'Pending · รอรับ', value: mlm(t.pending), sub: t.pendingCount + (t.pendingCount === 1 ? ' entry' : ' entries') }],
      rows: ml.accounts.map(x => ({ icon: ACCT_ICON[x.type], label: x.name, sub: acctTypeLabel(x.type) + (x.updated ? ' · updated ' + fullStamp(x.updated) : ''), value: mlm(x.balance) }))
        .concat([{ icon: '⏳', label: 'Entries · รายการ', sub: t.pendingCount + ' pending', value: mlm(t.pending) }, { icon: '🧮', label: 'รวม · Total', sub: 'accounts + entries', value: mlm(t.total), bold: true }]),
      sections: [{ title: 'Entries · รายการ', total: mlm(t.pending), cards: pend.flatMap(it => cardsOf(it, 'ml', false)), empty: 'No pending entries' }]
        .concat(rec.length ? [{ title: 'Received · ได้รับแล้ว', cards: rec.flatMap(it => cardsOf(it, 'ml', true)) }] : []),
      footer: 'My Money · made on this device · ' + fullStamp(now) };
  }
  function mmReportModel() {
    const items = state.mm.items, t = L.mmTotals(items), now = Date.now();
    const owed = L.sortItems(items.filter(i => i.status !== 'received'));
    const rec = items.filter(i => i.status === 'received').sort((a, b) => (b.receivedAt || 0) - (a.receivedAt || 0));
    return { theme: 'mother', title: 'Money Mother', subtitle: 'เงินที่แม่ต้องคืน', stamp: fullStamp(now), updated: stampLines('mm'), hero: { label: 'Mom owes · แม่ค้าง', value: mlm(t.owed) },
      stats: [{ label: 'Outstanding · ค้าง', value: mlm(t.owed), sub: t.owedCount + (t.owedCount === 1 ? ' item' : ' items') },
        { label: 'Repaid · คืนแล้ว', value: mlm(t.repaid), sub: t.repaidCount + (t.repaidCount === 1 ? ' item' : ' items') }],
      rows: [],
      sections: [{ title: 'Owed · แม่ค้าง', total: mlm(t.owed), cards: owed.flatMap(it => cardsOf(it, 'mm', false)), empty: 'Nothing owed 🎉' }]
        .concat(rec.length ? [{ title: 'Repaid · คืนแล้ว', total: mlm(t.repaid), cards: rec.flatMap(it => cardsOf(it, 'mm', true)) }] : []),
      footer: 'My Money · made on this device · ' + fullStamp(now) };
  }
  let exporting = false;
  async function exportReport(kind) {
    if (exporting) return; exporting = true;
    const label = kind === 'mother' ? 'Money Mother' : 'Main Money';
    let cancelled = false;
    // show the loading state immediately so a tap is never "nothing happens"
    const prog = document.createElement('div'); prog.className = 'dlg-sub'; prog.id = 'export-progress'; prog.textContent = 'Starting…';
    dialog({ title: 'Creating ' + label + ' report…', msg: 'Drawing on this device. Nothing is uploaded.', extra: prog, buttons: [{ label: 'Cancel', value: () => { cancelled = true; } }] });
    try {
      if (typeof window.Report === 'undefined' || !window.Report.render) throw new Error('The export module didn’t load (the app may be mid-update). Close the app completely and open it again.');
      if (window.Report.VERSION && window.Report.VERSION !== APP_VERSION) throw new Error(`App files are out of sync (${APP_VERSION} / export ${window.Report.VERSION}). Close the app completely and open it again.`);
      await new Promise(r => setTimeout(r, 30)); // let the loading dialog paint
      const r = await window.Report.render(kind === 'mother' ? mmReportModel() : mlReportModel(), t => { prog.textContent = t; });
      if (cancelled) return;
      const day = L.dayKey(Date.now()), base = `${kind === 'mother' ? 'money-mother' : 'main-money'}-report-${day}`;
      const files = r.pages.map((p, i) => new File([p.blob], r.pages.length > 1 ? `${base}-p${i + 1}.png` : `${base}.png`, { type: 'image/png' }));
      // v1.8.4: build a real PDF now, BEFORE the buttons appear, so "Save / Share PDF" can call navigator.share inside the tap
      // (iOS rejects share after an await, and window.print() does nothing in a Home Screen app — that was the "nothing happens" bug)
      let pdfFile = null, pdfError = '';
      try {
        if (!window.Report.toPDF) throw new Error('PDF maker missing (app mid-update)');
        const pdfBlob = await window.Report.toPDF(r.pages, { title: label + ' report ' + day, onProgress: t => { prog.textContent = t; } });
        pdfFile = new File([pdfBlob], `${base}.pdf`, { type: 'application/pdf' });
      } catch (e) { console.warn('pdf failed', e); pdfError = String(e && e.message || e); }
      if (cancelled) return;
      const urls = r.pages.map(p => URL.createObjectURL(p.blob));
      lastExport = { kind, name: files[0].name, names: files.map(f => f.name), pages: r.pages.length, width: r.pages[0].width, height: r.height, blob: r.pages[0].blob, blobs: r.pages.map(p => p.blob), pdf: pdfFile, pdfName: pdfFile ? pdfFile.name : null, pdfError, action: null };
      const box = document.createElement('div'); box.className = 'exportprev';
      box.innerHTML = urls.map((u, i) => `<img ${i ? '' : 'id="export-img"'} class="export-page" alt="Report page ${i + 1}" src="${u}">`).join('');
      const canShare = list => { try { return !!(navigator.share && navigator.canShare && navigator.canShare({ files: list })); } catch (_) { return false; } };
      const canShareFiles = canShare(files), canSharePdf = !!pdfFile && canShare([pdfFile]);
      const standalone = navigator.standalone === true || (window.matchMedia && matchMedia('(display-mode: standalone)').matches);
      const saveFile = (f, url) => { const own = !url; const u = url || URL.createObjectURL(f); const el = document.createElement('a'); el.href = u; el.download = f.name; el.rel = 'noopener'; document.body.appendChild(el); el.click(); el.remove(); if (own) setTimeout(() => URL.revokeObjectURL(u), 60000); };
      const download = () => { files.forEach((f, i) => saveFile(f, urls[i])); toast(files.length > 1 ? `Saved ${files.length} images` : 'Image saved · ' + files[0].name); };
      const downloadPdf = why => { saveFile(pdfFile); lastExport.action = 'pdf-download'; toast((why ? why + ' · ' : '') + 'PDF saved · ' + pdfFile.name + (standalone ? ' (Files › Downloads)' : '')); };
      // navigator.share must run synchronously inside the tap (iOS rejects it after an await), so it is called from the button handler itself
      const shareNow = () => {
        try { navigator.share({ files, title: label + ' report' }).catch(e => { if (e && e.name !== 'AbortError') { toast('Share failed: ' + (e.message || e.name) + ' · downloading instead'); download(); } }); }
        catch (e) { toast('Share failed · downloading instead'); download(); }
        return 'share';
      };
      const pdfNow = () => {
        if (!canSharePdf) { downloadPdf(); return 'pdf'; }
        lastExport.action = 'pdf-share';
        try {
          navigator.share({ files: [pdfFile], title: label + ' report' })
            .then(() => toast('PDF ready · ' + pdfFile.name))
            .catch(e => { if (e && e.name === 'AbortError') return; downloadPdf('Share didn’t open (' + (e.message || e.name) + ')'); });
        } catch (e) { downloadPdf('Share didn’t open'); }
        return 'pdf';
      };
      // printing only where it actually works: a normal browser tab (iOS Home Screen apps silently ignore window.print())
      const pa = $('#printarea'); pa.innerHTML = '';
      if (!standalone) {
        pa.innerHTML = urls.map(u => `<img class="printimg" alt="" src="${u}">`).join('');
        await Promise.all($$('img', pa).map(im => (im.complete ? 0 : new Promise(res => { im.onload = im.onerror = res; }))));
      }
      const printNow = () => { lastExport.action = 'print'; try { window.print(); } catch (e) { toast('Print isn’t available here · use Save / Share PDF'); } return 'print'; };
      const btns = [];
      if (pdfFile) btns.push({ label: canSharePdf ? 'Save / Share PDF…' : 'Download PDF', value: pdfNow, bold: true });
      if (canShareFiles) btns.push({ label: 'Share / Save Image…', value: shareNow, bold: !pdfFile });
      btns.push({ label: r.pages.length > 1 ? 'Download PNGs' : 'Download PNG', value: 'dl', bold: !pdfFile && !canShareFiles });
      if (!standalone) btns.push({ label: 'Print…', value: printNow });
      btns.push({ label: 'Close', value: null });
      const msg = `${r.pages.length > 1 ? r.pages.length + ' pages · ' : ''}Made on this device. Nothing is uploaded.` + (pdfFile ? '' : ` PDF couldn’t be made (${pdfError}) — save the image instead.`);
      const a = await dialog({ title: label + ' report', msg, extra: box, stack: true, buttons: btns });
      if (a === 'dl') download();
      if (a !== 'print') pa.innerHTML = '';
      setTimeout(() => { if (!$('#printarea img')) urls.forEach(u => URL.revokeObjectURL(u)); }, 120000);
    } catch (e) {
      console.warn('export failed', e);
      if (!cancelled) await dialog({ title: 'Couldn’t create the report', msg: String(e && e.message || e) });
    } finally { exporting = false; }
  }
  function mmCurrentText() { return L.mmText(state.mm.items, Date.now()); }
  function renderMoneyLeft() {
    const ml = state.ml;
    const t = L.mlTotals(ml.accounts, ml.items);
    $('#ml-total').textContent = mlm(t.total);
    const ac = ml.accounts, one = ac.length === 1 ? ac[0] : null;
    if (!bankEditing) { $('#ml-bank').textContent = mlm(t.bank); $('#ml-bank-val').classList.toggle('inl', ac.length === 1); }
    $('#ml-bank-lbl').textContent = one ? `${ACCT_ICON[one.type]} ${acctTypeLabel(one.type)} · ${one.name}` : '🏦 Accounts · บัญชี';
    $('#ml-bank-upd').textContent = one ? (one.updated ? 'Updated ' + fmtStamp(one.updated) : 'Tap to set · แตะเพื่อใส่ยอด') : `${ac.length} accounts`;
    $('#ml-accts').hidden = !!one;
    $('#ml-accts').innerHTML = one ? '' : ac.map(acctRowHTML).join('') + `<div class="acct-sub"><span>Accounts subtotal · รวมบัญชี</span><b id="ml-acct-sub">${mlm(t.bank)}</b></div>`;
    $('#ml-pending').textContent = mlm(t.pending);
    $('#ml-pending-n').textContent = t.pendingCount + (t.pendingCount === 1 ? ' entry' : ' entries');
    const pend = L.sortItems(ml.items.filter(i => i.status !== 'received'));
    const pinned = pend.filter(i => i.link === 'salary' || i.link === 'mm').sort((a, b) => (a.link === 'salary' ? 0 : 1) - (b.link === 'salary' ? 0 : 1));
    const rest = pend.filter(i => i.link !== 'salary' && i.link !== 'mm');
    const shown = pinned.concat(rest);
    $('#ml-groups').innerHTML = `<div class="flabel">Entries · รายการ ${selToolsHTML('ml')}</div><div class="items">${shown.map(it => mlItemHTML(it, false)).join('')}<button class="mladd" data-additem="1">＋ Add entry · เพิ่มรายการ</button></div>
      <div class="mltotal"><div><div class="mlt-l">รวม · Total</div><div class="mlt-s">${ac.length === 1 ? esc(ac[0].name) : 'บัญชี'} ${mlm(t.bank)} + รายการ ${mlm(t.pending)}</div></div><div class="mlt-v" id="ml-total-foot">${mlm(t.total)}</div></div>`;
    $('#ml-empty').hidden = !!(ml.items.length || ml.bankUpdated);

    const rec = ml.items.filter(i => i.status === 'received').sort((a, b) => (b.receivedAt || 0) - (a.receivedAt || 0));
    $('#ml-rec-h').hidden = $('#ml-received').hidden = !rec.length;
    $('#ml-received').innerHTML = rec.slice(0, 100).map(it => mlItemHTML(it, true)).join('');

    const snaps = ml.snaps.slice().sort((a, b) => b.ts - a.ts);
    $('#ml-snap-h').hidden = $('#ml-snaps').hidden = !snaps.length;
    $('#ml-snaps').innerHTML = snaps.map((s, i) => {
      const prev = snaps[i + 1]; const dlt = prev ? s.total - prev.total : 0;
      return `<button class="snaprow" data-snap="${esc(s.id)}"><div class="it-main"><div class="it-title">${esc(fmtStamp(s.ts))}</div><div class="it-sub">${s.accounts && s.accounts.length > 1 ? 'Accounts' : 'Bank'} ${mlm(s.bank)} · Pending ${mlm(s.pending)}</div></div>
        <div style="text-align:right"><div class="it-amt">${mlm(s.total)}</div>${prev && dlt ? `<div class="delta ${dlt > 0 ? 'up' : 'down'}">${mlm(dlt, { sign: true })}</div>` : ''}</div></button>`;
    }).join('');
  }
  function amountInput(val) {
    const box = document.createElement('div');
    box.innerHTML = `<input class="dlg-input dlg-amount" inputmode="decimal" placeholder="0" value="${val}">`;
    const inp = $('input', box);
    inp.addEventListener('input', () => { let v = inp.value.replace(/,/g, '').replace(/[^\d.]/g, ''); const i = v.indexOf('.'); if (i >= 0) v = v.slice(0, i + 1) + v.slice(i + 1).replace(/\./g, '').slice(0, 2); if (v !== inp.value) inp.value = v; });
    return { box, inp };
  }
  // ---------- KBank SMS balance updates (v1.5.0) ----------
  // ?setbal=1234.56&acct=<name>&src=kbank-sms  or  ?sms=<full SMS text>. Queued until data is unlocked; never applied without confirm.
  let pendingSMS = (() => {
    const q = new URLSearchParams(location.search);
    if (!q.has('setbal') && !q.has('sms')) return null;
    return { setbal: q.get('setbal'), sms: q.get('sms'), acct: q.get('acct') || '', src: q.get('src') || '' };
  })();
  function clearQuery() { try { history.replaceState(null, '', location.pathname + location.hash); } catch (_) {} }
  function findAccount(name) { const n = String(name || '').trim().toLowerCase(); return n ? state.ml.accounts.find(x => x.name.trim().toLowerCase() === n) || null : null; }
  async function processPendingSMS() {
    const p = pendingSMS; if (!p) return; pendingSMS = null;
    if (state.view !== 'moneyleft') setView('moneyleft');
    const r = p.setbal != null ? (v => (v == null ? null : { balance: v, time: null }))(L.parseBaht(p.setbal)) : L.parseKBankSMS(p.sms);
    if (!r) { clearQuery(); toast('Couldn’t read a balance from the SMS · ไม่พบยอดเงิน'); return; }
    await confirmBalanceUpdate(r, p.acct, p.src === 'kbank-sms' || p.sms != null ? 'KBank SMS' : 'link');
    clearQuery();
  }
  async function confirmBalanceUpdate(r, acctName, srcLabel) {
    let acct = findAccount(acctName), note = '';
    if (!acct) { acct = primaryAccount(); if (acctName && acct) note = `\n“${acctName}” not found, so ${acct.name} is used.`; }
    if (!acct) return false;
    const ok = await dialog({ title: `Update ${acct.name} to ${mlm(r.balance)}?`,
      msg: `(from ${srcLabel}${r.time ? ' ' + r.time : ''})\nNow ${mlm(acct.balance)}${acct.updated ? ' · updated ' + fmtStamp(acct.updated) : ''}${note}`,
      buttons: [{ label: 'Cancel', value: false }, { label: 'Update', value: true, bold: true }] });
    if (!ok) return false;
    const x = state.ml.accounts.find(a => a.id === acct.id); if (!x) return false;
    cause(srcLabel === 'KBank SMS' ? 'KBank SMS' : 'SMS link'); x.balance = r.balance; x.updated = Date.now(); await saveAccounts(); haptic(); toast(`${x.name} updated · ${mlm(r.balance)}`); render();
    return true;
  }
  async function readClipboard() { try { return await navigator.clipboard.readText(); } catch (_) { return null; } }
  async function pasteFromSMS() {
    const t = await readClipboard();
    if (t == null) { toast('Couldn’t read the clipboard. Tap Paste when iOS asks.'); return; }
    const r = L.parseBalanceText(t);
    if (!r) { toast('No balance in clipboard (needs “เหลือ …บ”)'); return; }
    await confirmBalanceUpdate(r, '', 'KBank SMS');
  }
  async function pasteIntoAcctSheet() {
    const t = await readClipboard(); const r = t == null ? null : L.parseBalanceText(t);
    if (!r) { toast(t == null ? 'Couldn’t read the clipboard' : 'No balance in clipboard (needs “เหลือ …บ”)'); return; }
    $('#ac-amount').value = (r.balance / 100).toFixed(2).replace(/\.00$/, ''); toast('Pasted ' + mlm(r.balance) + (r.time ? ' · SMS ' + r.time : '') + '. Tap Save.');
  }
  function appBaseURL() { return location.origin + location.pathname.replace(/index\.html$/, ''); }
  function smsPrefix(name) { return `${appBaseURL()}?src=kbank-sms&acct=${encodeURIComponent(name)}&setbal=`; }
  async function openSMSHelper() {
    const box = document.createElement('div'); box.className = 'smshelp';
    const ac = state.ml.accounts, def = primaryAccount();
    box.innerHTML = `<label class="dlg-sub">Account · บัญชี</label><select class="dlg-input" id="sms-acct">${ac.map(x => `<option value="${esc(x.id)}"${def && x.id === def.id ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select>
      <div class="dlg-sub">URL template</div><div class="dlg-pre" id="sms-tpl"></div>
      <div class="dlg-sub">Copy this prefix and add the balance number to the end:</div><div class="dlg-pre" id="sms-url"></div>
      <div class="dlg-sub">Recommended on iPhone: the Shortcut copies the SMS, then you tap 📋 Paste KBank SMS on the balance card. The Safari URL only updates the Safari copy of the app, because the home-screen app keeps separate storage. See SHORTCUT.md.</div>`;
    const sel = $('#sms-acct', box);
    const upd = () => { const x = ac.find(a => a.id === sel.value) || def; $('#sms-url', box).textContent = smsPrefix(x.name); $('#sms-tpl', box).textContent = `${appBaseURL()}?setbal=<amount>&acct=${x.name}&src=kbank-sms`; };
    sel.addEventListener('change', upd); upd();
    const a = await dialog({ title: 'SMS auto-update · อัปเดตจาก SMS', msg: 'Update a balance from a KBank SMS (“… เหลือ 12,345.67บ”).', extra: box, stack: true,
      buttons: [{ label: 'Copy URL prefix', value: 'copy', bold: true }, { label: 'Close', value: null }] });
    if (a === 'copy') { const x = ac.find(q => q.id === sel.value) || def; toast((await copyText(smsPrefix(x.name))) ? 'URL prefix copied' : 'Copy failed'); }
  }

  // account sheet
  let acform = null;
  function openAcctSheet(acct) {
    acform = { editing: acct || null, type: acct ? acct.type : 'bank' };
    $('#ac-sheet-title').textContent = acct ? 'Edit Account' : 'New Account';
    $('#ac-amount').value = acct && (acct.updated || acct.balance) ? (acct.balance / 100).toFixed(2).replace(/\.00$/, '') : '';
    $('#ac-name').value = acct ? acct.name : '';
    const canDel = !!acct && state.ml.accounts.length > 1;
    $('#ac-delete-top').hidden = !canDel; $('#ac-err').hidden = true;
    $('#ac-meta').textContent = acct ? (acct.updated ? 'Balance updated ' + fmtStamp(acct.updated) : 'Not set yet') + (state.ml.accounts.length === 1 ? ' · The last account can’t be deleted.' : '') : 'The updated time is set to now when you save.';
    $('.ac-sym').textContent = state.settings.symbol;
    acSetType(acform.type); showSheetEl($('#acctsheet'));
    if (!acct) $('#ac-name').focus({ preventScroll: true });
  }
  function closeAcctSheet() { hideSheetEl($('#acctsheet')); acform = null; }
  function acSetType(t) { if (acform) acform.type = t; $$('#ac-seg button').forEach(b => b.classList.toggle('on', b.dataset.type === t)); $('#ac-seg').classList.toggle('income', t === 'cash'); }
  // One save path for an existing account's balance: the account sheet and the inline Bank amount (v1.8.2) both use it.
  // Sets the balance, bumps 'updated' when the balance changed, logs "Manual edit" in balance history, saves; render() then recomputes Total/Pending and stamps.
  async function saveAcctEdit(id, f) {
    const x = state.ml.accounts.find(a => a.id === id); if (!x) return false;
    const changed = x.balance !== f.balance || (!x.updated && f.raw !== '');
    Object.assign(x, { name: f.name != null ? f.name : x.name, type: f.type || x.type, balance: f.balance }); if (changed) x.updated = Date.now();
    cause('Manual edit'); await saveAccounts(); return true;
  }
  // ---------- v1.8.2 inline edit of the Bank amount (single account only) ----------
  let bankEditing = false;
  function bankInlineStart(ev) {
    if (state.ml.accounts.length !== 1) return; // several accounts: the card shows a sum, so a tap keeps going to the accounts list
    ev.stopPropagation(); ev.preventDefault();
    if (bankEditing) return;
    const x = state.ml.accounts[0]; bankEditing = true;
    const wrap = $('#ml-bank-val'); wrap.classList.add('editing');
    const cur = x.updated || x.balance ? (x.balance / 100).toFixed(2).replace(/\.00$/, '') : '';
    wrap.innerHTML = `<form class="bankedit" id="ml-bank-form" novalidate><span class="be-sym">${esc(state.settings.symbol)}</span><input id="ml-bank-input" class="be-in" inputmode="decimal" enterkeyhint="done" autocomplete="off" aria-label="Bank balance" value="${esc(cur)}"><button type="submit" class="be-ok" id="ml-bank-ok" aria-label="Save">✓</button></form>`;
    const inp = $('#ml-bank-input'), form = $('#ml-bank-form');
    ['click', 'pointerdown', 'pointerup', 'touchstart', 'keydown'].forEach(t => form.addEventListener(t, e => { e.stopPropagation(); if (t === 'click' && e.target.id !== 'ml-bank-ok') e.preventDefault(); }));
    inp.addEventListener('input', () => { let v = inp.value.replace(/,/g, '').replace(/[^\d.-]/g, ''); v = v.replace(/(?!^)-/g, ''); const i = v.indexOf('.'); if (i >= 0) v = v.slice(0, i + 1) + v.slice(i + 1).replace(/\./g, '').slice(0, 2); if (v !== inp.value) inp.value = v; });
    let done = false;
    const finish = async save => {
      if (done) return; done = true;
      const raw = inp.value.trim(), v = L.toCents(raw);
      if (save && raw !== cur) {
        if (raw === '' || !isFinite(v) || !Number.isInteger(v)) { toast('Enter a valid balance · ใส่ยอดให้ถูกต้อง'); }
        else if (await saveAcctEdit(x.id, { balance: v, raw })) { haptic(); toast(`${x.name} · ${mlm(v)}`); }
      }
      bankEditing = false; wrap.classList.remove('editing');
      wrap.innerHTML = '<span id="ml-bank"></span><span class="bankpen" id="ml-bank-pen" aria-hidden="true">✎</span>'; render();
    };
    form.addEventListener('submit', e => { e.preventDefault(); finish(true); });
    inp.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); finish(false); } });
    inp.addEventListener('blur', () => setTimeout(() => finish(true), 0)); // tapping away saves a changed value; unchanged = nothing happens
    inp.focus(); inp.select();
  }
  async function saveAcct() {
    if (!acform) return;
    const raw = $('#ac-amount').value.trim(); const v = raw === '' ? 0 : L.toCents(raw);
    const name = $('#ac-name').value.trim();
    const err = m => { $('#ac-err').textContent = m; $('#ac-err').hidden = false; };
    if (!isFinite(v) || !Number.isInteger(v)) return err('Enter a valid balance.');
    if (!name) return err('Enter a name · ใส่ชื่อบัญชี');
    const now = Date.now(); const ed = acform.editing;
    if (ed) {
      if (!(await saveAcctEdit(ed.id, { name, type: acform.type, balance: v, raw }))) return closeAcctSheet();
      closeAcctSheet(); haptic(); toast('Account saved'); render(); return;
    } else {
      const order = state.ml.accounts.reduce((m, a) => Math.max(m, a.order || 0), -1) + 1;
      state.ml.accounts.push({ id: 'acct-' + L.uid(), name, type: acform.type, balance: v, updated: now, order, created: now });
    }
    cause(ed ? 'Manual edit' : 'Account added'); await saveAccounts(); closeAcctSheet(); haptic(); toast(ed ? 'Account saved' : 'Account added · เพิ่มบัญชีแล้ว'); render();
  }
  async function deleteAcctById(id) {
    const x = state.ml.accounts.find(a => a.id === id); if (!x) return;
    if (state.ml.accounts.length <= 1) { closeOpenRow(); await dialog({ title: 'Keep one account', msg: 'You need at least one account. Set its balance to 0 instead.' }); return; }
    if (!(await confirmDlg('Delete this account? · ลบบัญชี', `${x.name} · ${mlm(x.balance)}\nIts balance is removed from รวม. This can't be undone.`, 'Delete', true))) { closeOpenRow(); return; }
    cause('Account deleted'); state.ml.accounts = state.ml.accounts.filter(a => a.id !== id); await saveAccounts();
    openRow = null; if (acform) closeAcctSheet(); haptic(); toast('Account deleted'); render();
  }
  async function markReceived(it) {
    if (isSalary(it)) { await salaryCantMsg('marked received'); return; }
    if (isLinked(it)) { await linkCantMsg('marked received'); return; }
    const many = state.ml.accounts.length > 1 || !hasCashAccount();
    const a = await dialog({ title: 'Mark as received? · ได้รับแล้ว', msg: `${it.name} · ${mlm(it.amount)}\n\n` + (many ? 'Add it to an account so the total stays the same? You’ll choose which account next.' : `Add it to ${primaryAccount().name} so the total stays the same?`),
      buttons: [{ label: many ? `Received + add ${mlm(it.amount)} to an account…` : `Received + add ${mlm(it.amount)} to bank`, value: 'bank', bold: true }, { label: 'Received only', value: 'only' }, { label: 'Cancel', value: null }] });
    if (!a) return;
    let acct = null;
    if (a === 'bank') { acct = await pickReceiveAccount(it.amount); if (!acct) return; }
    const now = Date.now();
    const upd = Object.assign({}, it, { status: 'received', receivedAt: now, addedToBank: a === 'bank', updated: now });
    if (acct) upd.addedToBankAcctId = acct.id; else delete upd.addedToBankAcctId;
    cause(acct ? `Received: ${it.name} (added to ${acct.name})` : `Received: ${it.name}`);
    if (acct) await mlAdjustAccount(acct, it.amount, now);
    await mlPutItem(upd); haptic();
    toast(acct ? `Received · added to ${acct.name}` : 'Marked received'); render();
  }
  async function markPending(it) {
    const btns = [];
    if (it.addedToBank) btns.push({ label: `Pending + subtract ${mlm(it.amount)} from ${acctLabel(creditedAccount(it))}`, value: 'bank', bold: true });
    btns.push({ label: 'Back to pending', value: 'only', bold: !it.addedToBank }, { label: 'Cancel', value: null });
    const a = await dialog({ title: 'Move back to pending?', msg: `${it.name} · ${mlm(it.amount)}`, buttons: btns, stack: true });
    if (!a) return;
    const now = Date.now();
    const from = a === 'bank' ? creditedAccount(it) : null;
    cause(from ? `Back to pending: ${it.name} (taken from ${from.name})` : `Back to pending: ${it.name}`);
    if (from) await mlAdjustAccount(from, -it.amount, now);
    const back = Object.assign({}, it, { status: 'pending', receivedAt: null, addedToBank: false, updated: now }); delete back.addedToBankAcctId;
    await mlPutItem(back);
    toast(from ? `Moved to pending · taken from ${from.name}` : 'Moved to pending'); render();
  }
  function mlCurrentText(ts) { return L.mlText(state.ml.accounts, state.ml.items, ts == null ? Date.now() : ts); }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; }
    catch (_) {
      const ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, text.length);
      let ok = false; try { ok = document.execCommand('copy'); } catch (_) {} ta.remove(); return ok;
    }
  }
  async function showTextDialog(title, text, extraBtns) {
    const pre = document.createElement('div'); pre.className = 'dlg-pre'; pre.id = 'ml-text-preview'; pre.textContent = text;
    const btns = [{ label: 'Copy · คัดลอก', value: 'copy', bold: true }];
    if (navigator.share) btns.push({ label: 'Share…', value: 'share' });
    const a = await dialog({ title, extra: pre, buttons: btns.concat(extraBtns || []).concat([{ label: 'Close', value: null }]), stack: true });
    if (a === 'copy') toast((await copyText(text)) ? 'Copied · วางใน Notes หรือ LINE ได้เลย' : 'Copy failed — select the text and copy');
    else if (a === 'share') { try { await navigator.share({ text }); } catch (_) {} }
    return a;
  }
  async function saveSnapshot() {
    const now = Date.now(); const t = L.mlTotals(state.ml.accounts, state.ml.items);
    const snap = { id: 's-' + L.uid(), ts: now, bank: t.bank, pending: t.pending, total: t.total, accounts: state.ml.accounts.map(x => ({ name: x.name, type: x.type, balance: x.balance })),
      text: mlCurrentText(now) };
    await DB.putSnap(snap); state.ml.snaps.push(snap); haptic(); toast('Snapshot saved · ' + mlm(t.total)); render();
  }
  async function openSnapshot(id) {
    const s = state.ml.snaps.find(x => x.id === id); if (!s) return;
    const a = await showTextDialog('Snapshot · ' + fmtStamp(s.ts), s.text || '', [{ label: 'Delete snapshot', value: 'del', danger: true }]);
    if (a === 'del' && (await confirmDlg('Delete this snapshot?', fmtStamp(s.ts) + ' · ' + mlm(s.total), 'Delete', true))) {
      await DB.deleteSnap(id); state.ml.snaps = state.ml.snaps.filter(x => x.id !== id); render();
    }
  }
  // item sheet
  function openMLSheet(item, book) {
    book = book || (item ? bookOf(item.id) : 'ml'); const mm = book === 'mm';
    $('#ml-seg [data-status="pending"]').textContent = mm ? 'Owed · แม่ค้าง' : 'Pending · รอรับ';
    $('#ml-seg [data-status="received"]').textContent = mm ? 'Repaid · คืนแล้ว' : 'Received · ได้รับแล้ว';
    $('#ml-name').placeholder = mm ? 'What did you pay for Mom? · จ่ายอะไรให้แม่' : 'Name · ชื่อรายการ (e.g. Savings Acc, AIA)';
    $('#mlsheet').classList.toggle('mmsheet', mm);
    mlform = { book, editing: item || null, status: item ? item.status || 'pending' : 'pending', photo: item ? item.photo || null : null, thumb: item ? item.thumb || null : null, more: item && item.photo ? morePhotosOf(item).slice() : [] };
    $('#ml-sheet-title').textContent = mm ? (item ? 'Edit Mom Item' : 'New Mom Item') : (item ? 'Edit Item' : 'New Item');
    $('#ml-amount').value = item ? (item.amount / 100).toFixed(2).replace(/\.00$/, '') : '';
    $('#ml-name').value = item ? item.name : '';
    $('#ml-tag').value = item ? item.tag || '' : '';
    $('#ml-note').value = item ? item.note || '' : '';
    $('#ml-date').value = item ? item.date || '' : '';
    $('#ml-err').hidden = true; $('#ml-delete').hidden = !item; $('#ml-delete-top').hidden = !item;
    const lk = !mm && isLinked(item); const sal = !mm && isSalary(item);
    mlform.linked = lk; mlform.salary = sal;
    $('#mlsheet').classList.toggle('linksheet', lk); $('#mlsheet').classList.toggle('salsheet', sal);
    $('#ml-link-box').hidden = !lk; $('#ml-sal-box').hidden = !sal;
    $('#ml-amount').readOnly = lk; $('#ml-seg').hidden = lk || sal;
    if (lk) { $('#ml-delete').hidden = true; $('#ml-delete-top').hidden = true; $('#ml-sheet-title').textContent = '🔗 Linked entry';
      const t = L.mmTotals(state.mm.items); $('#ml-link-sum').textContent = `= Mom owes · แม่ค้าง ${mlm(t.owed)} (${t.owedCount} ${t.owedCount === 1 ? 'item' : 'items'})`; }
    if (sal) {
      $('#ml-delete').hidden = true; $('#ml-delete-top').hidden = true; $('#ml-sheet-title').textContent = '💰 Salary · เงินเดือน';
      renderSalaryBox();
    }
    $('#ml-relink').hidden = !(item && !mm && !lk && !sal && !linkedItem() && item.status !== 'received');
    $('#ml-move').hidden = !item || lk || sal; $('#ml-move').textContent = mm ? '↔ Move to Main Money · ย้ายไปเงินหลัก' : '↔ Move to Money Mother · ย้ายไปเงินแม่';
    $('#ml-meta').textContent = item ? 'Added ' + fmtStamp(item.created || Date.now()) + (item.receivedAt ? (mm ? ' · Repaid ' : ' · Received ') + fmtStamp(item.receivedAt) : '') : '';
    if (mm && !item) $('#ml-date').value = L.dayKey ? L.dayKey(Date.now()) : '';
    $('.ml-sym').textContent = state.settings.symbol;
    mlSetStatus(mlform.status); mlRenderTagChips(); mlRenderPhoto();
    showSheetEl($('#mlsheet'));
    if (!item) $('#ml-amount').focus({ preventScroll: true });
  }
  function closeMLSheet() {
    hideSheetEl($('#mlsheet'));
    if (pendReturn) { pendReturn = false; setTimeout(() => { if (!mlform && DB.isUnlocked() && $('#pendsheet').hidden) openPending(); }, 360); } // v1.8.6: back to the Pending list
    if (mlPhotoURL) { URL.revokeObjectURL(mlPhotoURL); mlPhotoURL = null; }
    mlform = null;
  }
  function mlSetStatus(s) {
    mlform.status = s;
    $('#ml-seg').classList.toggle('income', s === 'received');
    $$('#ml-seg button').forEach(b => b.classList.toggle('on', b.dataset.status === s));
    $('#mlsheet').classList.toggle('mlrec', s === 'received');
  }
  function mlRenderTagChips() {
    const tags = new Set(mlform && mlform.book === 'mm' ? [] : ['etax']); bookItems(mlform ? mlform.book : 'ml').forEach(i => i.tag && tags.add(i.tag));
    const cur = $('#ml-tag').value.trim();
    $('#ml-tagchips').innerHTML = [...tags].map(t => `<button type="button" class="chip ${t === cur ? 'on' : ''}" data-tag="${esc(t)}">${esc(t)}</button>`).join('');
  }
  let mlMoreURLs = [];
  function mlRenderPhoto() {
    if (mlPhotoURL) { URL.revokeObjectURL(mlPhotoURL); mlPhotoURL = null; }
    mlMoreURLs.forEach(u => URL.revokeObjectURL(u)); mlMoreURLs = [];
    const has = !!(mlform && mlform.photo);
    $('#ml-photo-add').hidden = has; $('#ml-photo-prev').hidden = !has;
    if (has) { mlPhotoURL = URL.createObjectURL(mlform.photo); $('#ml-photo-img').src = mlPhotoURL; } else $('#ml-photo-img').removeAttribute('src');
    const more = has ? mlform.more : [], box = $('#ml-photo-more');
    box.hidden = !has;
    box.innerHTML = more.map((b, i) => { const u = URL.createObjectURL(b); mlMoreURLs.push(u);
      return `<div class="pm"><img src="${u}" alt="Photo ${i + 2}" data-pmview="${i}"><button type="button" class="pm-x" data-pmdel="${i}" aria-label="Remove photo ${i + 2}">×</button></div>`; }).join('') +
      (has ? `<label class="pm pm-add" for="ml-photo" id="ml-photo-addmore"><span>+</span><small>Add photo</small></label>` : '');
    $('#ml-photo-count').textContent = has ? '(' + (1 + more.length) + ')' : '';
  }
  async function saveMLForm() {
    if (!mlform) return;
    const err = $('#ml-err'); const show = m => { err.textContent = m; err.hidden = false; haptic(); };
    const amount = mlform.linked ? L.linkAmount(state.mm.items) : L.toCents($('#ml-amount').value);
    if (mlform.salary) {
      if (!isFinite(amount) || amount <= 0 || !Number.isInteger(amount)) { show('Enter a salary greater than 0 · ใส่จำนวนเงินเดือน'); $('#ml-amount').focus(); return; }
      const btn = $('#ml-save'); btn.disabled = true;
      try {
        const name = $('#ml-name').value.trim() || L.salaryName(salaryCfg.month);
        const day = parseInt($('#ml-sal-day').value, 10) || salaryCfg.day || 1;
        const nowTs = now();
        salaryCfg = L.normSalary(Object.assign({}, salaryCfg, { amount, day, on: salaryCfg.on !== false }), nowTs);
        const note = $('#ml-note').value.trim();
        cause('Salary · เงินเดือน');
        await salarySave; // don't let an earlier create overwrite this save
        await saveSalaryCfg(salaryCfg);
        const it = Object.assign({}, mlform.editing, { name, note, amount: salaryCfg.amount, salaryDay: salaryCfg.day, date: L.salaryDate(salaryCfg.month, salaryCfg.day), updated: nowTs, status: 'pending' });
        await putBookItem('ml', it);
        closeMLSheet(); haptic(); toast('Salary saved · ' + mlm(salaryCfg.amount)); requestPersist(); render();
      } catch (e) { console.error(e); show('Could not save: ' + (e && e.message || e)); }
      finally { btn.disabled = false; }
      return;
    }
    if (!mlform.linked && (!isFinite(amount) || amount <= 0)) { show('Enter an amount greater than 0'); $('#ml-amount').focus(); return; }
    const name = $('#ml-name').value.trim();
    if (!name) { show('Enter a name · ใส่ชื่อรายการ'); $('#ml-name').focus(); return; }
    const ts = Date.now(); const prev = mlform.editing; const book = mlform.book || 'ml', list = bookItems(book);
    const base = prev || { id: (book === 'mm' ? 'm-' : 'i-') + L.uid(), created: ts, order: list.length ? Math.max(...list.map(i => i.order || 0)) + 1 : 0 };
    if (mlform.linked) mlform.status = 'pending';
    const it = Object.assign({}, base, { name, amount, groupId: null, date: $('#ml-date').value || '', tag: $('#ml-tag').value.trim(), note: $('#ml-note').value.trim(), status: mlform.status,
      photo: mlform.photo || null, thumb: mlform.thumb || null, morePhotos: mlform.photo ? mlform.more.slice() : [], updated: ts });
    if (it.photo && !it.thumb) { try { it.thumb = (await processPhoto(it.photo, 1600, 192)).thumb; } catch (_) {} }
    const wasRec = prev && prev.status === 'received';
    if (it.status === 'received' && !wasRec) { it.receivedAt = ts; it.addedToBank = false; }
    if (it.status !== 'received') { it.receivedAt = null; }
    const btn = $('#ml-save'); btn.disabled = true;
    try {
      // keep the bank consistent when status changes inside the sheet
      if (book === 'mm' && it.status === 'received' && !wasRec) { // v1.8.9
        const dest = await pickRepaidDest(amount, name);
        if (!dest) return; // cancelled: sheet stays open, nothing saved
        if (dest !== 'only') { cause(`Mom returned: ${name} → ${dest.name}`); await mlAdjustAccount(dest, amount, ts); it.addedToBank = true; it.addedToBankAcctId = dest.id; }
        else cause(`Mom returned: ${name}`);
      } else if (book === 'mm' && wasRec && it.status !== 'received' && prev.addedToBank) {
        const from = creditedAccount(prev);
        const sub = await confirmDlg('Subtract from bank?', `${name} was added to ${acctLabel(from)} when repaid. Subtract ${mlm(prev.amount)} from ${acctLabel(from)} again?`, 'Subtract');
        if (sub) { cause(`Back to owed: ${name} (taken from ${acctLabel(from)})`); await mlAdjustAccount(from, -prev.amount, ts); }
        it.addedToBank = false; delete it.addedToBankAcctId;
      }
      else if (book === 'mm') { /* other Money Mother edits never touch accounts */ }
      else if (it.status === 'received' && !wasRec) {
        const many = state.ml.accounts.length > 1 || !hasCashAccount();
        const add = await confirmDlg('Add to bank balance?', `${name} · ${mlm(amount)} received.\nAdd it to ${many ? 'an account' : primaryAccount().name} so the total stays the same?` + (many ? ' You’ll choose which account next.' : ''), 'Add to bank');
        if (add) {
          const acct = await pickReceiveAccount(amount);
          if (!acct) return; // picker cancelled: leave the sheet open, nothing saved
          cause(`Received: ${name} (added to ${acct.name})`); await mlAdjustAccount(acct, amount, ts); it.addedToBank = true; it.addedToBankAcctId = acct.id;
        }
      } else if (wasRec && it.status !== 'received' && prev.addedToBank) {
        const from = creditedAccount(prev);
        const sub = await confirmDlg('Subtract from bank?', `${name} was added to ${acctLabel(from)} when received. Subtract ${mlm(prev.amount)} from ${acctLabel(from)} again?`, 'Subtract');
        if (sub) { cause(`Back to pending: ${name} (taken from ${acctLabel(from)})`); await mlAdjustAccount(from, -prev.amount, ts); }
        it.addedToBank = false; delete it.addedToBankAcctId;
      }
      if (!histCause || Date.now() - histCause.at > 1000) cause(it.status === 'received' && !wasRec ? (book === 'mm' ? `Mom returned: ${name}` : `Received: ${name}`) : wasRec && it.status !== 'received' ? (book === 'mm' ? `Back to owed: ${name}` : `Back to pending: ${name}`) : (prev ? `Edited: ${name}` : `Added: ${name}`));
      await putBookItem(book, it);
      closeMLSheet(); haptic(); toast(prev ? 'Saved' : 'Item added'); requestPersist(); render();
    } catch (e) { console.error(e); show('Could not save: ' + (e && e.message || e)); }
    finally { btn.disabled = false; }
  }
  async function salaryCantMsg(what) {
    await dialog({ title: 'Salary · เงินเดือน', msg: `This is your monthly salary entry, so it can’t be ${what}.\nTurn it off if you don’t want it in the Total this month. The amount is kept.` });
  }
  async function linkCantMsg(what) {
    await dialog({ title: 'Linked to Money Mother · เชื่อมกับเงินแม่', msg: `This entry follows the Money Mother total automatically, so it can’t be ${what}.\nTo ${what === 'moved' ? 'move' : 'delete'} it, open it and tap “Unlink” first.` });
  }
  async function deleteMLItem() {
    if (!mlform || !mlform.editing) return; const it = mlform.editing;
    if (isSalary(it) && (mlform.book || 'ml') === 'ml') { await salaryCantMsg('deleted'); return; }
    if (isLinked(it) && (mlform.book || 'ml') === 'ml') { await linkCantMsg('deleted'); return; }
    if (!(await confirmDlg('Delete this item?', `${it.name} · ${mlm(it.amount)}\nThis can't be undone.`, 'Delete', true))) return;
    cause(`Deleted: ${it.name}`); await deleteBookItem(mlform.book || 'ml', it.id);
    closeMLSheet(); toast('Deleted'); render();
  }

  // ---------- long-press photo peek ----------
  let peekURL = null;
  function openPeek(it) {
    if (!it || !it.photo) return;
    if (peekURL) URL.revokeObjectURL(peekURL);
    peekURL = URL.createObjectURL(it.photo);
    $('#peek-img').src = peekURL;
    $('#peek-name').textContent = it.name + (it.tag ? ' · ' + it.tag : '');
    $('#peek-amt').textContent = mlm(it.amount);
    const p = $('#peek'); p.hidden = false; p.classList.remove('show'); void p.offsetWidth; p.classList.add('show');
    haptic(); // navigator.vibrate is unsupported on iOS: silently skipped
  }
  function closePeek() {
    const p = $('#peek'); if (p.hidden) return;
    p.classList.remove('show');
    setTimeout(() => { if (!p.classList.contains('show')) { p.hidden = true; $('#peek-img').removeAttribute('src'); if (peekURL) { URL.revokeObjectURL(peekURL); peekURL = null; } } }, 180);
  }
  // row gestures: tap = edit, hold 400ms = photo peek, swipe left = reveal Delete
  const DEL_W = 96;
  let openRow = null;
  function setSlide(row, x, animate) { const s = $('.mlslide', row); if (!s) return; s.style.transition = animate ? '' : 'none'; s.style.transform = x ? `translateX(${x}px)` : ''; row.style.setProperty('--sw', Math.max(0, -x) + 'px'); row.classList.toggle('open', x < 0); }
  function closeOpenRow() { if (openRow) { setSlide(openRow, 0, true); openRow = null; } }
  async function deleteMLById(id) {
    const it = findItem(id); if (!it) return;
    if (isSalary(it) && bookOf(id) === 'ml') { closeOpenRow(); await salaryCantMsg('deleted'); return; }
    if (isLinked(it) && bookOf(id) === 'ml') { closeOpenRow(); await linkCantMsg('deleted'); return; }
    if (!(await confirmDlg('Delete this item? · ลบรายการ', `${it.name} · ${mlm(it.amount)}\nThis can't be undone.`, 'Delete', true))) { closeOpenRow(); return; }
    cause(`Deleted: ${it.name}`); await deleteBookItem(bookOf(id), it.id);
    openRow = null; haptic(); toast('Deleted · ลบแล้ว'); render();
  }
  function bindPeek() {
    const roots = [$('#view-moneyleft'), $('#view-mother')];
    const root = { contains: el => roots.some(r => r.contains(el)) };
    let timer = null, g = null, suppressClick = false, peeking = false;
    const cancel = () => { clearTimeout(timer); timer = null; };
    const suppress = () => { suppressClick = true; setTimeout(() => { suppressClick = false; }, 400); };
    document.addEventListener('pointerdown', ev => {
      if (ev.pointerType === 'mouse' && ev.button !== 0) return;
      if (sel) return;
      if (ev.target.closest('#dlg, .sheet, #peek, #viewer, #lock, #selbar')) return;
      const inRoot = root.contains(ev.target);
      const row = inRoot ? ev.target.closest('.mlitem') : null;
      if (openRow && row !== openRow) { closeOpenRow(); if (inRoot) suppress(); g = null; return; } // tap elsewhere just closes the open row
      if (!row || ev.target.closest('.mldel')) { g = null; return; }
      const base = row === openRow ? -DEL_W : 0;
      g = { row, x0: ev.clientX, y0: ev.clientY, base, x: base, mode: null };
      cancel();
      if (!ev.target.closest('.mlcheck, .mldel, .selck') && !base) {
        timer = setTimeout(() => {
          timer = null; if (!g || g.mode) return;
          const book = $('#view-mother').contains(g.row) ? 'mm' : 'ml';
          g.mode = 'select'; suppress();
          if (sel) toggleSel(g.row.dataset.id); else startSelect(book, g.row.dataset.id);
        }, 480);
      }
    });
    window.addEventListener('pointermove', ev => {
      if (!g || g.mode === 'peek') return;
      const dx = ev.clientX - g.x0, dy = ev.clientY - g.y0;
      if (!g.mode) {
        if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) { cancel(); if (g.row.classList.contains('linked') || g.row.classList.contains('salary')) { g.mode = 'scroll'; if (dx < 0) { suppress(); toast(g.row.classList.contains('salary') ? '💰 Salary entry · can’t be deleted (turn it off instead)' : '🔗 Linked to Money Mother · can’t be deleted (Unlink first)'); } return; } g.mode = 'swipe'; }
        else if (Math.abs(dy) > 10) { g.mode = 'scroll'; cancel(); return; }
        else return;
      }
      if (g.mode === 'swipe') { g.x = Math.max(-DEL_W - 30, Math.min(0, g.base + dx)); setSlide(g.row, g.x, false); }
    }, { passive: true });
    const end = cancelled => {
      cancel(); if (!g) return;
      if (g.mode === 'swipe') {
        const open = g.x < -DEL_W / 2;
        setSlide(g.row, open ? -DEL_W : 0, true); openRow = open ? g.row : null; suppress(); haptic();
      } else if (g.mode === 'peek') { if (!cancelled) closePeek(); peeking = false; }
      else if (!g.mode && g.row === openRow) { closeOpenRow(); suppress(); }
      g = null;
    };
    window.addEventListener('pointerup', () => end(false));
    window.addEventListener('pointercancel', () => end(true)); // peek stays; tap outside closes
    document.addEventListener('click', ev => {
      const d = root.contains(ev.target) && ev.target.closest('[data-del]');
      if (d) { ev.stopPropagation(); ev.preventDefault(); deleteMLById(d.dataset.del); return; }
      const da = root.contains(ev.target) && ev.target.closest('[data-delacct]');
      if (da) { ev.stopPropagation(); ev.preventDefault(); deleteAcctById(da.dataset.delacct); return; }
      if (suppressClick && root.contains(ev.target)) { suppressClick = false; ev.stopPropagation(); ev.preventDefault(); }
    }, true);
    roots.forEach(r => r.addEventListener('contextmenu', ev => { if (ev.target.closest('.mlitem')) ev.preventDefault(); }));
    $('#peek').addEventListener('click', closePeek);
  }
  function handleSelectClick(ev, book) {
    const t = ev.target;
    const start = t.closest('[data-selstart]');
    if (start) { ev.preventDefault(); ev.stopPropagation(); startSelect(start.dataset.selstart); return true; }
    const all = t.closest('[data-selall]'); if (all) { ev.preventDefault(); ev.stopPropagation(); selectAll(all.dataset.selall); return true; }
    const clr = t.closest('[data-selclear]'); if (clr) { ev.preventDefault(); ev.stopPropagation(); if (sel) { sel.ids.clear(); render(); } return true; }
    const done = t.closest('[data-seldone]'); if (done) { ev.preventDefault(); ev.stopPropagation(); endSelect(); return true; }
    if (sel && sel.book === book) {
      const row = t.closest('.mlitem');
      if (row) { ev.preventDefault(); ev.stopPropagation(); toggleSel(row.dataset.id); return true; }
    }
    return false;
  }
  function bindMoneyLeft() {
    bindPeek();
    $('#ml-bank-btn').addEventListener('keydown', ev => { if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.id === 'ml-bank-btn') { ev.preventDefault(); ev.currentTarget.click(); } });
    // One listener for the whole card; the tapped element decides: on the amount itself (single account) = inline edit, anywhere else = open as before.
    // (A separate listener on the amount made browsers snap nearby taps, e.g. on the "Updated" line, onto the amount.)
    const onBankAmount = ev => !!(ev.target && ev.target.closest && ev.target.closest('#ml-bank-val'));
    $('#ml-bank-btn').addEventListener('click', ev => { if (bankEditing || ev.target.closest('#ml-bank-form')) return;
      if (state.ml.accounts.length === 1 && onBankAmount(ev)) { bankInlineStart(ev); return; } if (state.ml.accounts.length === 1) openAcctSheet(state.ml.accounts[0]); else $('#ml-accts').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); });
    $('#ml-add-acct').addEventListener('click', () => openAcctSheet(null));
    $('#ml-paste-sms').addEventListener('click', pasteFromSMS);
    $('#ac-paste').addEventListener('click', pasteIntoAcctSheet);
    $('#btn-sms').addEventListener('click', openSMSHelper);
    $('#ac-cancel').addEventListener('click', closeAcctSheet);
    $('#ac-save').addEventListener('click', saveAcct);
    $('#acform').addEventListener('submit', ev => { ev.preventDefault(); saveAcct(); });
    $('#ac-delete-top').addEventListener('click', () => { if (acform && acform.editing) deleteAcctById(acform.editing.id); });
    $('#ac-seg').addEventListener('click', ev => { const b = ev.target.closest('[data-type]'); if (b) acSetType(b.dataset.type); });
    $('#ac-amount').addEventListener('input', () => { const inp = $('#ac-amount'); let v = inp.value.replace(/,/g, '').replace(/[^\d.-]/g, ''); const i = v.indexOf('.'); if (i >= 0) v = v.slice(0, i + 1) + v.slice(i + 1).replace(/\./g, '').slice(0, 2); if (v !== inp.value) inp.value = v; });
    $('#ml-snap').addEventListener('click', saveSnapshot);
    const doCopy = () => showTextDialog('Copy as text · คัดลอก', mlCurrentText());
    $('#ml-copy').addEventListener('click', doCopy); $('#ml-copy-top').addEventListener('click', doCopy);
    $('#view-moneyleft').addEventListener('click', ev => {
      const t = ev.target;
      if (handleSelectClick(ev, 'ml')) return;
      let b;
      if (t.closest('.ico') && !sel) { const row = t.closest('.mlitem'); const it = row && findItem(row.dataset.id); if (it && it.photo) { openPeek(it); ev.preventDefault(); return; } }
      if ((b = t.closest('[data-acct]'))) { const x = state.ml.accounts.find(a => a.id === b.dataset.acct); if (x) openAcctSheet(x); return; }
      if ((b = t.closest('[data-recv]'))) { const it = state.ml.items.find(i => i.id === b.dataset.recv); if (it) markReceived(it); return; }
      if ((b = t.closest('[data-unrecv]'))) { const it = state.ml.items.find(i => i.id === b.dataset.unrecv); if (it) markPending(it); return; }
      if ((b = t.closest('[data-mlitem]'))) { const it = state.ml.items.find(i => i.id === b.dataset.mlitem); if (it) openMLSheet(it, 'ml'); return; }
      if ((b = t.closest('[data-additem]'))) { openAddChooser('ml'); return; }
      if ((b = t.closest('[data-snap]'))) { openSnapshot(b.dataset.snap); return; }
    });
    $('#view-mother').addEventListener('click', ev => {
      const t = ev.target; let b;
      if (handleSelectClick(ev, 'mm')) return;
      if (t.closest('.ico') && !sel) { const row = t.closest('.mlitem'); const it = row && findItem(row.dataset.id); if (it && it.photo) { openPeek(it); ev.preventDefault(); return; } }
      if ((b = t.closest('[data-mmmonth-t]'))) { toggleRepaidMonth(b.dataset.mmmonthT); return; }
      if ((b = t.closest('[data-recv]'))) { const it = state.mm.items.find(i => i.id === b.dataset.recv); if (it) markRepaid(it); return; }
      if ((b = t.closest('[data-unrecv]'))) { const it = state.mm.items.find(i => i.id === b.dataset.unrecv); if (it) markOwed(it); return; }
      if ((b = t.closest('[data-mlitem]'))) { const it = state.mm.items.find(i => i.id === b.dataset.mlitem); if (it) openMLSheet(it, 'mm'); return; }
      if ((b = t.closest('[data-additem]'))) { openAddChooser('mm'); return; }
    });
    const mmCopy = () => showTextDialog('Copy as text · คัดลอก', mmCurrentText());
    $('#mm-copy').addEventListener('click', mmCopy);
    $('#mm-export').addEventListener('click', () => exportReport('mother'));
    $('#mm-settle').addEventListener('click', () => openSettle('all'));
    $('#mm-rec-reset').addEventListener('click', resetRepaid);
    $('#settle-cancel').addEventListener('click', closeSettle);
    $('#settle-ok').addEventListener('click', confirmSettle);
    $('#settle-seg').addEventListener('click', ev => { const b = ev.target.closest('[data-mode]'); if (b && settle) { settle.mode = b.dataset.mode; renderSettle(); haptic(); } });
    $('#settle-list').addEventListener('click', ev => { const r = ev.target.closest('[data-sid]'); if (!r || !settle || settle.mode !== 'partial') return; const id = r.dataset.sid; if (settle.sel.has(id)) settle.sel.delete(id); else settle.sel.add(id); renderSettle(); });
    $('#settle-selall').addEventListener('click', () => { if (!settle) return; owedMM().forEach(i => settle.sel.add(i.id)); renderSettle(); });
    $('#settle-clear').addEventListener('click', () => { if (!settle) return; settle.sel.clear(); renderSettle(); });
    $('#ml-export').addEventListener('click', () => exportReport('main')); $('#mm-copy-top').addEventListener('click', mmCopy);
    $('#ml-cancel').addEventListener('click', closeMLSheet);
    $('#ml-save').addEventListener('click', saveMLForm);
    $('#mlform').addEventListener('submit', ev => { ev.preventDefault(); saveMLForm(); });
    $('#ml-amount').addEventListener('input', ev => {
      let v = ev.target.value.replace(/,/g, '').replace(/[^\d.]/g, '');
      const i = v.indexOf('.'); if (i >= 0) v = v.slice(0, i + 1) + v.slice(i + 1).replace(/\./g, '').slice(0, 2);
      if (v !== ev.target.value) ev.target.value = v; $('#ml-err').hidden = true;
    });
    $('#ml-seg').addEventListener('click', ev => { const b = ev.target.closest('[data-status]'); if (b && mlform) { mlSetStatus(b.dataset.status); haptic(); } });
    $('#ml-tagchips').addEventListener('click', ev => { const b = ev.target.closest('[data-tag]'); if (!b) return; const inp = $('#ml-tag'); inp.value = inp.value.trim() === b.dataset.tag ? '' : b.dataset.tag; mlRenderTagChips(); });
    $('#ml-tag').addEventListener('input', mlRenderTagChips);
    let mlPhotoMode = 'add'; // 'replace' = swap the first photo, 'add' = append (first file becomes the main photo if none)
    $('#ml-photo-replace').addEventListener('click', () => { mlPhotoMode = 'replace'; });
    $('#ml-photo-add').addEventListener('click', () => { mlPhotoMode = 'add'; });
    $('#ml-photo-more').addEventListener('click', ev => {
      if (!mlform) return;
      if (ev.target.closest('#ml-photo-addmore')) { mlPhotoMode = 'add'; return; }
      const d = ev.target.closest('[data-pmdel]'); if (d) { mlform.more.splice(+d.dataset.pmdel, 1); mlRenderPhoto(); return; }
      const v = ev.target.closest('[data-pmview]'); if (v) openViewer(mlform.more[+v.dataset.pmview]);
    });
    $('#ml-photo').addEventListener('change', async ev => {
      const files = Array.from(ev.target.files || []); ev.target.value = '';
      const mode = mlPhotoMode; mlPhotoMode = 'add';
      if (!files.length || !mlform) return;
      const add = $('#ml-photo-add span'); const old = add.textContent; add.textContent = 'Processing…';
      try {
        let n = 0, bytes = 0;
        for (const f of mode === 'replace' ? files.slice(0, 1) : files) {
          const p = await processPhoto(f); if (!mlform) return;
          if (mode === 'replace' || !mlform.photo) { mlform.photo = p.photo; mlform.thumb = p.thumb; } else mlform.more.push(p.photo);
          n++; bytes += p.photo.size;
        }
        mlRenderPhoto(); toast((n > 1 ? n + ' photos attached · ' : 'Photo attached · ') + fmtBytes(bytes));
      } catch (e) { mlRenderPhoto(); dialog({ title: 'Photo problem', msg: (e && e.message) || 'Could not use that photo.' }); }
      finally { add.textContent = old; }
    });
    $('#ml-photo-remove').addEventListener('click', () => { // removing the main photo promotes the next one
      if (!mlform) return;
      if (mlform.more.length) { mlform.photo = mlform.more.shift(); mlform.thumb = null; } else { mlform.photo = null; mlform.thumb = null; }
      mlRenderPhoto();
    });
    $('#ml-photo-view').addEventListener('click', () => { if (mlform && mlform.photo) openViewer(mlform.photo); });
    $('#ml-photo-img').addEventListener('click', () => { if (mlform && mlform.photo) openViewer(mlform.photo); });
    $('#ml-delete').addEventListener('click', deleteMLItem);
    $('#ml-unlink').addEventListener('click', () => unlinkItem().catch(e => dialog({ title: 'Error', msg: String(e && e.message || e) })));
    $('#ml-relink').addEventListener('click', () => relinkItem().catch(e => dialog({ title: 'Error', msg: String(e && e.message || e) })));
    $('#ml-link-open').addEventListener('click', () => { closeMLSheet(); setView('mother'); });
    $('#ml-link-cant').addEventListener('click', () => linkCantMsg('moved'));
    $('#ml-sal-toggle').addEventListener('click', () => toggleSalary().catch(e => dialog({ title: 'Error', msg: String(e && e.message || e) })));
    $('#ml-move').addEventListener('click', () => moveItem().catch(e => dialog({ title: 'Move failed', msg: String(e && e.message || e) })));
    $('#hist-close').addEventListener('click', closeHistory);
    $('#hist-filter').addEventListener('change', ev => { histKey = ev.target.value; renderHistory(); });
    $('#ml-stamps').addEventListener('click', ev => openHistory(ev.target.closest('#ml-pend-stamp') ? 'pending' : 'total'));
    $('#ml-total').addEventListener('click', () => openHistory('total'));
    $('#ml-pending-col').addEventListener('click', openPending);
    $('#pend-close').addEventListener('click', closePending);
    $('#pend-add').addEventListener('click', () => { hideSheetEl($('#pendsheet')); openAddChooser('ml', true); });
    $('#pend-history').addEventListener('click', () => { closePending(); setTimeout(() => openHistory('pending'), 200); });
    $('#pendsheet').addEventListener('click', ev => { const r = ev.target.closest('[data-pid]'); if (!r) return; const it = state.ml.items.find(i => i.id === r.dataset.pid); if (it) pendOpenEntry(it); else renderPending(); });
    $('#ml-history').addEventListener('click', () => openHistory('total'));
    $('#ml-delete-top').addEventListener('click', deleteMLItem);
    $('#add-cancel').addEventListener('click', closeAddChooser);
    $('#add-manual').addEventListener('click', addManual);
    $('#add-scan').addEventListener('click', addScanPick);
    $('#scan-file').addEventListener('change', ev => {
      const f = ev.target.files && ev.target.files[0]; ev.target.value = '';
      if (f) fillFromReceipt(f, true).catch(e => dialog({ title: 'Scan failed', msg: String(e && e.message || e) }));
    });
    $('#ml-photo-scan').addEventListener('click', () => {
      if (!mlform || !mlform.photo) { toast('Attach a photo first'); return; }
      runOcrIntoForm(mlform.photo);
    });
    $('#sel-cancel').addEventListener('click', endSelect);
    $('#sel-recv').addEventListener('click', () => bulkReceiveOrBack().catch(e => dialog({ title: 'Error', msg: String(e && e.message || e) })));
    $('#sel-move').addEventListener('click', () => bulkMove().catch(e => dialog({ title: 'Error', msg: String(e && e.message || e) })));
    $('#sel-del').addEventListener('click', () => bulkDelete().catch(e => dialog({ title: 'Error', msg: String(e && e.message || e) })));
    $('#sel-copy').addEventListener('click', bulkCopy);
  }

  // ---------- custom categories ----------
  const EMOJIS = ['☕', '🍺', '🛒', '⛽', '🏠', '👶', '🐶', '✈️', '🎁', '📚', '💇', '🏋️', '📱', '🚗', '🧾', '🎓', '🍰', '🧴', '🏥', '💸', '🏦', '🎮', '🙏', '🌱'];
  async function addCategoryDialog(defaultType) {
    const box = document.createElement('div');
    let type = defaultType || 'expense', emoji = EMOJIS[0];
    box.innerHTML = `<input class="dlg-input" maxlength="24" placeholder="Category name">
      <div class="typepick"><button type="button" data-t="expense">Expense</button><button type="button" data-t="income">Income</button></div>
      <div class="emoji-pick">${EMOJIS.map((e, i) => `<button type="button" class="${i ? '' : 'on'}" data-e="${e}">${e}</button>`).join('')}</div>`;
    const syncType = () => $$('.typepick button', box).forEach(b => b.classList.toggle('on', b.dataset.t === type));
    syncType();
    box.addEventListener('click', ev => {
      const t = ev.target.closest('[data-t]'); if (t) { type = t.dataset.t; syncType(); }
      const e = ev.target.closest('[data-e]'); if (e) { emoji = e.dataset.e; $$('.emoji-pick button', box).forEach(b => b.classList.toggle('on', b === e)); }
    });
    const ok = await dialog({ title: 'New category', msg: 'Pick a name and an icon.', extra: box, buttons: [{ label: 'Cancel', value: false }, { label: 'Add', value: true, bold: true }] });
    const name = $('input', box).value.trim();
    if (!ok || !name) return null;
    const all = cats(); const exist = all[type].find(c => c.name.toLowerCase() === name.toLowerCase());
    if (exist) { toast('That category already exists'); return exist; }
    const used = state.settings.customCats.length;
    const c = { id: L.slug(name), name, icon: emoji, color: L.PALETTE[used % L.PALETTE.length], type };
    state.settings.customCats = state.settings.customCats.concat([c]);
    await DB.setKV('customCats', state.settings.customCats);
    toast('Category added');
    return c;
  }
  async function deleteCategory(id) {
    const c = state.settings.customCats.find(x => x.id === id); if (!c) return;
    const n = state.entries.filter(e => e.category === id).length;
    const fallback = c.type === 'income' ? 'other-in' : 'other';
    const ok = await confirmDlg(`Delete “${c.name}”?`, n ? `${n} ${n === 1 ? 'entry' : 'entries'} will move to “${cat(fallback).name}”.` : 'No entries use it.', 'Delete', true);
    if (!ok) return;
    const moved = state.entries.filter(e => e.category === id).map(e => Object.assign({}, e, { category: fallback, updated: Date.now() }));
    if (moved.length) await DB.putEntries(moved);
    state.entries = state.entries.map(e => moved.find(m => m.id === e.id) || e);
    state.settings.customCats = state.settings.customCats.filter(x => x.id !== id);
    await DB.setKV('customCats', state.settings.customCats);
    if (state.filter.category === id) state.filter.category = 'all';
    render();
  }

  // ---------- backup ----------
  function blobToDataURL(b) { return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(b); }); }
  function dataURLToBlob(u) {
    const m = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(u || ''); if (!m) throw new Error('Bad image data');
    const bin = m[2] ? atob(m[3]) : decodeURIComponent(m[3]);
    const arr = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: m[1] || 'image/jpeg' });
  }
  // ---------- v1.8.10 What if · ถ้าซื้อ… : a sandbox purchase planner ----------
  // Stored on its own in kv 'whatif' (encrypted like other data). It only READS real balances; it never changes
  // accounts, entries, Money Mother, history or update stamps.
  // ---------- v1.8.11 installments: every installment amount and month/date is typed by the user ----------
  let wiAsOf = null, wiTimelineOpen = true; // as-of is a view control: null = end of this month, 'all' = every payment
  const wiToday = () => L.dayKey(now());
  const wiValidMonth = m => typeof m === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
  function wiMonthEnd(ym) { const [y, m] = ym.split('-').map(Number); return ym + '-' + String(new Date(y, m, 0).getDate()).padStart(2, '0'); }
  function wiMonthLabel(ym) { const [y, m] = ym.split('-').map(Number); return new Date(y, m - 1, 1).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' }); }
  function wiAsOfDate() { return wiAsOf === 'all' ? 'all' : (wiAsOf || wiMonthEnd(wiToday().slice(0, 7))); }
  function wiMode() { return wi.mode || 'cashflow'; }
  function normInstallment(r) {
    const out = { lines: [] }, seen = new Set();
    const dep = Number(r.deposit);
    if (Number.isSafeInteger(dep) && dep > 0) {
      out.deposit = dep;
      if (wiValidDate(r.depositDate)) out.depositDate = r.depositDate;
    }
    for (const l of Array.isArray(r.lines) ? r.lines : []) {
      if (!l || typeof l !== 'object') continue;
      const amount = Number(l.amount);
      if (!Number.isSafeInteger(amount) || amount <= 0) continue;
      const isDate = wiValidDate(l.date), isMonth = !isDate && wiValidMonth(l.month);
      if (!isDate && !isMonth) continue;
      let id = l.id == null || l.id === '' ? '' : String(l.id);
      if (!id || seen.has(id)) id = 'wl-' + L.uid();
      seen.add(id);
      const line = { id, amount };
      if (isDate) line.date = l.date; else line.month = l.month;
      out.lines.push(line);
    }
    return out;
  }
  function wiDepDate(it) { return (it.inst && it.inst.depositDate) || it.date || wiToday(); }
  // the individual payments of one entry; sortKey '' = no date (counted always)
  function wiPayments(it) {
    if (!it.inst) return [{ id: it.id, entry: it, kind: 'plain', amount: it.amount, key: it.date || '', label: it.date ? fmtDate(it.date) : 'No date · ไม่ระบุวันที่' }];
    const out = [], n = it.inst;
    if (n.deposit) { const d = wiDepDate(it); out.push({ id: it.id, entry: it, kind: 'deposit', amount: n.deposit, key: d, label: fmtDate(d) }); }
    n.lines.forEach((l, i) => out.push({ id: it.id, entry: it, kind: 'line', n: i + 1, amount: l.amount, key: l.date || (l.month + '-01'), label: l.date ? fmtDate(l.date) : wiMonthLabel(l.month) }));
    return out;
  }
  const wiDue = p => { const a = wiAsOfDate(); return !p.key || a === 'all' || p.key <= a; };
  function wiCounted(it) {
    const mode = wiMode();
    if (!it.inst) return mode === 'cashflow' ? (wiDue(wiPayments(it)[0]) ? it.amount : 0) : it.amount;
    if (mode === 'full') return it.amount;
    if (mode === 'owed') return Math.max(0, it.amount - (it.inst.deposit || 0));
    return wiPayments(it).reduce((a, p) => a + (wiDue(p) ? p.amount : 0), 0);
  }
  function wiAllocated(inst) { return (inst.deposit || 0) + inst.lines.reduce((a, l) => a + l.amount, 0); }
  function wiTimelineHTML(base) {
    const pays = [];
    for (const it of wi.items) if (it.on) for (const p of wiPayments(it)) pays.push(Object.assign({ seq: pays.length }, p));
    pays.sort((a, b) => {
      if (!a.key && !b.key) return a.seq - b.seq;
      if (!a.key) return -1; if (!b.key) return 1; // undated payments count now
      return a.key < b.key ? -1 : a.key > b.key ? 1 : a.seq - b.seq;
    });
    if (!pays.length) return '';
    let run = base;
    const rows = pays.map(p => {
      const due = wiDue(p); if (due) run -= p.amount;
      const kind = p.kind === 'deposit' ? 'Deposit · มัดจำ' : p.kind === 'line' ? `Installment ${p.n} · ผ่อน` : 'One-off · ครั้งเดียว';
      return `<button type="button" class="witl-row${due ? '' : ' later'}" data-wiedit="${esc(p.id)}" data-due="${due ? '1' : '0'}">
        <span class="witl-t"><b>${esc(p.entry.name)}</b><small>${esc(p.label)} · ${kind}</small></span>
        <span class="witl-a"><b>−${money(p.amount, { auto: true })}</b><small class="${due && run < 0 ? 'neg' : ''}">${due ? 'Left · เหลือ ' + money(run, { auto: true }) : 'Later · ภายหลัง'}</small></span></button>`;
    }).join('');
    return `<details class="witl" id="wi-timeline"${wiTimelineOpen ? ' open' : ''}><summary>Payment timeline · ลำดับการจ่าย <span>${pays.length}</span></summary><div class="witl-body">${rows}</div></details>`;
  }
  function wiControlsHTML() {
    const mode = wiMode(), a = wiAsOfDate();
    const desc = mode === 'full' ? 'Installment purchases: subtract the full price now. · หักราคาเต็มทันที'
      : mode === 'owed' ? 'Installment purchases: subtract total price minus deposit (what is still owed). · หักยอดที่เหลือหลังหักมัดจำ'
      : 'Payments due up to the as-of date · หักเฉพาะยอดที่ถึงกำหนด';
    return `<div class="wimodes" role="group" aria-label="How to count purchases">
      <button type="button" data-wimode="full" aria-pressed="${mode === 'full'}" class="${mode === 'full' ? 'on' : ''}">Full total<small>ราคาเต็ม</small></button>
      <button type="button" data-wimode="cashflow" aria-pressed="${mode === 'cashflow'}" class="${mode === 'cashflow' ? 'on' : ''}">By date<small>ตามวันที่จ่าย</small></button>
      <button type="button" data-wimode="owed" aria-pressed="${mode === 'owed'}" class="${mode === 'owed' ? 'on' : ''}">Remaining owed<small>ยอดค้างผ่อน</small></button></div>
      ${mode === 'cashflow' ? `<div class="wiasof" id="wi-asof-box">
        <div class="wiasof-r"><button type="button" class="wia-step" data-wistep="-1" aria-label="Previous month">‹</button>
        <label class="wiasof-l"><span>As of · ถึงวันที่</span><input type="date" id="wi-asof" aria-label="As of date" value="${a === 'all' ? '' : esc(a)}"></label>
        <button type="button" class="wia-step" data-wistep="1" aria-label="Next month">›</button></div>
        <div class="wiasof-q"><span id="wi-asof-label">${a === 'all' ? 'All dates · ทุกวันที่' : esc(wiMonthLabel(a.slice(0, 7)))}</span>
        <button type="button" data-wiasof="today" class="${wiAsOf === wiToday() ? 'on' : ''}">Today · วันนี้</button>
        <button type="button" data-wiasof="month" class="${wiAsOf === null ? 'on' : ''}">This month</button>
        <button type="button" data-wiasof="all" class="${wiAsOf === 'all' ? 'on' : ''}">All · ทั้งหมด</button></div></div>` : ''}
      <p class="wimodedesc" id="wi-mode-desc">${desc}</p>`;
  }

  // editor: installment part
  function wiSyncLines() {
    if (!wiForm || !wiForm.lines) return;
    $$('#wi-inst-lines .wiinst').forEach(el => {
      const l = wiForm.lines.find(x => x.id === el.dataset.line); if (!l) return;
      l.amount = $('[data-lf="amount"]', el).value; l.when = $('[data-lf="when"]', el).value;
    });
  }
  function wiRenderLines() {
    if (!wiForm) return;
    const ls = wiForm.lines || [];
    $('#wi-inst-lines').innerHTML = ls.map((l, i) => `<div class="wiinst" data-line="${esc(l.id)}">
      <div class="wiinst-h"><b>Installment ${i + 1} · งวดที่ ${i + 1}</b><span>
        <button type="button" class="wiinst-kind" data-lact="kind" aria-label="${l.kind === 'date' ? 'Use month only' : 'Use exact date'}" title="${l.kind === 'date' ? 'Use month only · ใช้เฉพาะเดือน' : 'Use exact date · ใช้วันที่'}">${l.kind === 'date' ? 'Date · วันที่' : 'Month · เดือน'} ⇄</button>
        <button type="button" data-lact="up" aria-label="Move installment ${i + 1} up" ${i === 0 ? 'disabled' : ''}>↑</button>
        <button type="button" data-lact="down" aria-label="Move installment ${i + 1} down" ${i === ls.length - 1 ? 'disabled' : ''}>↓</button>
        <button type="button" class="wiinst-del" data-lact="del" aria-label="Delete installment ${i + 1}">✕</button></span></div>
      <div class="wiinst-f"><input data-lf="amount" inputmode="decimal" placeholder="Amount · จำนวนเงิน" aria-label="Installment ${i + 1} amount" value="${esc(l.amount)}">
        <input data-lf="when" type="${l.kind === 'date' ? 'date' : 'month'}" aria-label="Installment ${i + 1} ${l.kind === 'date' ? 'date' : 'month'}" value="${esc(l.when)}"></div>
    </div>`).join('');
  }
  function wiDefaultDep() { return $('#wi-date').value || wiToday(); }
  function wiShowInst() {
    if (!wiForm) return;
    const on = !!wiForm.instOn;
    $('#wi-inst-toggle').setAttribute('aria-checked', String(on));
    $('#wi-inst').hidden = !on;
    $('#wi-amount-kind').hidden = !on;
  }
  // reads the editor into an installment object; lenient = true ignores unfinished lines (live preview)
  function wiReadInst(lenient) {
    wiSyncLines();
    const raw = $('#wi-deposit').value.trim(), lines = [];
    let deposit = 0;
    if (raw) {
      deposit = L.toCents(raw);
      if (!Number.isSafeInteger(deposit) || deposit < 0) { if (!lenient) return { error: 'Enter a valid deposit · ใส่มัดจำให้ถูกต้อง', focus: '#wi-deposit' }; deposit = 0; }
    }
    for (let i = 0; i < wiForm.lines.length; i++) {
      const l = wiForm.lines[i], a = L.toCents(l.amount);
      const okA = Number.isSafeInteger(a) && a > 0, okD = l.kind === 'date' ? wiValidDate(l.when) : wiValidMonth(l.when);
      if (!okA || !okD) {
        if (lenient) { if (okA) lines.push({ id: l.id, amount: a, date: '9999-12-31', draft: true }); continue; }
        return { error: `Installment ${i + 1}: enter an amount greater than 0 and a ${l.kind === 'date' ? 'date' : 'month'} · ใส่งวดที่ ${i + 1} ให้ครบ`, line: l.id, field: okA ? 'when' : 'amount' };
      }
      const line = { id: l.id, amount: a }; line[l.kind === 'date' ? 'date' : 'month'] = l.when; lines.push(line);
    }
    const inst = { lines };
    if (deposit > 0) {
      inst.deposit = deposit;
      const d = $('#wi-deposit-date').value;
      if (d && !wiValidDate(d)) { if (!lenient) return { error: 'Enter a valid deposit date · ใส่วันที่มัดจำให้ถูกต้อง', focus: '#wi-deposit-date' }; }
      else if (d && wiForm.depCustom) inst.depositDate = d;
    }
    return { inst };
  }
  function wiInstPreview(total) {
    if (!wiForm || !wiForm.instOn) return;
    const inst = wiReadInst(true).inst, dep = inst.deposit || 0, sum = inst.lines.reduce((a, l) => a + l.amount, 0);
    const rem = total - dep - sum, el = $('#wi-tally');
    const dd = $('#wi-deposit-date').value;
    if (!wiForm.depCustom) $('#wi-deposit-date').value = wiDefaultDep();
    else if (!dd) $('#wi-deposit-help').textContent = 'Default: ' + fmtDate(wiDefaultDep());
    $('#wi-deposit-help').textContent = !wiForm.depCustom ? 'Default: purchase date, or today · ค่าเริ่มต้น' : 'Custom deposit date · วันที่มัดจำที่เลือก';
    el.className = 'witally' + (rem < 0 ? ' over' : rem === 0 && total > 0 ? ' ok' : '');
    el.innerHTML = `<div><span>Total price · ราคาเต็ม</span><b>${money(total, { auto: true })}</b></div><div><span>Deposit · มัดจำ</span><b id="wi-t-dep">${money(dep, { auto: true })}</b></div>
      <div><span>Installments · ผ่อน (${inst.lines.length})</span><b id="wi-t-sum">${money(sum, { auto: true })}</b></div>
      <div class="witally-r"><span>${rem < 0 ? 'Over total · เกินราคา' : rem === 0 && total > 0 ? 'Fully allocated · ครบแล้ว' : 'Unallocated · ยังไม่ได้แบ่ง'}</span><b id="wi-t-rem">${money(rem, { auto: true })}</b></div>
      ${rem < 0 ? `<p>Deposit + installments are ${money(-rem, { auto: true })} more than the total price. You can still save this plan.</p>` : ''}`;
    return inst;
  }

  let wi = { items: [] }, wiForm = null, wiQueue = Promise.resolve(), wiBusy = false;
  function wiValidDate(d) {
    if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
    const [y, m, dd] = d.split('-').map(Number), t = new Date(y, m - 1, dd);
    return t.getFullYear() === y && t.getMonth() === m - 1 && t.getDate() === dd;
  }
  function normWhatIf(raw) {
    const o = raw && typeof raw === 'object' ? raw : {}, out = { items: [] }, seen = new Set();
    for (const r of Array.isArray(o.items) ? o.items : []) {
      if (!r || typeof r !== 'object') continue;
      const id = r.id == null ? '' : String(r.id), name = String(r.name == null ? '' : r.name).trim().slice(0, 80), amount = Number(r.amount);
      if (!id || seen.has(id) || !name || !Number.isSafeInteger(amount) || amount <= 0) continue;
      seen.add(id);
      const it = { id, name, amount, on: r.on !== false }; // optional fields only when set: never undefined keys (encryption verification)
      if (wiValidDate(r.date)) it.date = r.date;
      const note = typeof r.note === 'string' ? r.note.trim().slice(0, 500) : '';
      if (note) it.note = note;
      if (r.inst && typeof r.inst === 'object' && !Array.isArray(r.inst)) it.inst = normInstallment(r.inst);
      out.items.push(it);
    }
    if (o.base === 'total') out.base = 'total';
    if (o.sort === 'manual') out.sort = 'manual';
    if (o.mode === 'full' || o.mode === 'owed') out.mode = o.mode;
    return out;
  }
  async function wiSave(next) {
    const clean = normWhatIf(next), before = wi;
    wi = clean; renderWhatIf();
    const job = wiQueue.catch(() => {}).then(() => DB.setKV('whatif', clean));
    wiQueue = job;
    try { await job; return true; }
    catch (e) {
      if (wi === clean && DB.isUnlocked()) { wi = before; renderWhatIf(); }
      toast('Couldn’t save the plan · บันทึกแผนไม่สำเร็จ: ' + (e && e.message || e));
      return false;
    }
  }
  function wiBase(p) {
    p = p || wi;
    const t = L.mlTotals(state.ml.accounts, state.ml.items);
    return { t, base: p.base === 'total' ? t.total : t.bank };
  }
  function wiOrdered(p) {
    p = p || wi;
    const list = p.items.slice();
    if (p.sort === 'manual') return list;
    // dated purchases first (earliest date first), undated ones last in the order they were added
    return list.map((it, i) => ({ it, i })).sort((a, b) => {
      if (a.it.date && b.it.date) return a.it.date < b.it.date ? -1 : a.it.date > b.it.date ? 1 : a.i - b.i;
      if (a.it.date) return -1; if (b.it.date) return 1;
      return a.i - b.i;
    }).map(x => x.it);
  }
  function wiSpent(items) { return items.reduce((a, i) => a + (i.on !== false ? wiCounted(i) : 0), 0); }
  function renderWhatIf() {
    if (state.view !== 'whatif') return;
    const { t, base } = wiBase(), list = wiOrdered(), spent = wiSpent(list), left = base - spent;
    const inc = list.filter(i => i.on).length, total = wi.base === 'total', manual = wi.sort === 'manual';
    let running = base, shownUndated = false;
    const rows = list.map((it, idx) => {
      const counted = wiCounted(it);
      if (it.on) running -= counted;
      let sep = '';
      if (!manual && !it.date && !shownUndated && list.some(x => x.date)) { sep = '<div class="wisep">No date · ไม่ระบุวันที่</div>'; shownUndated = true; }
      const sub = [it.date ? '📅 ' + esc(fmtDate(it.date)) : 'No date · ไม่ระบุวันที่', it.note ? esc(it.note.split('\n')[0]) : ''].filter(Boolean).join(' · ');
      const moves = manual ? `<span class="wimove"><button type="button" data-wiup="${esc(it.id)}" aria-label="Move up" ${idx === 0 ? 'disabled' : ''}>↑</button><button type="button" data-widown="${esc(it.id)}" aria-label="Move down" ${idx === list.length - 1 ? 'disabled' : ''}>↓</button></span>` : '';
      return `${sep}<div class="wiitem${it.on ? '' : ' off'}" data-wi="${esc(it.id)}">
        <div class="wimain"><button type="button" class="wibody" data-wiedit="${esc(it.id)}"><span class="winame">${esc(it.name)}</span><span class="wisub">${sub}</span></button>
        <span class="wiamt">${it.on && (counted || !it.inst && wiMode() !== 'cashflow') ? '−' : ''}${money(counted, { auto: true })}</span>
        <button type="button" class="switchrow wi-sw" role="switch" aria-checked="${it.on}" aria-label="Include ${esc(it.name)}" data-witoggle="${esc(it.id)}"><span class="sw" aria-hidden="true"><i></i></span></button></div>
        ${it.inst ? `<button type="button" class="wiinst-info" data-wiedit="${esc(it.id)}">💳 Installments · ผ่อน · Total ${money(it.amount, { auto: true })} · ${it.inst.lines.length} payment${it.inst.lines.length === 1 ? '' : 's'}${wiAllocated(it.inst) < it.amount ? `<br><span class="wiunalloc">Unallocated · ยังไม่ได้แบ่ง ${money(it.amount - wiAllocated(it.inst), { auto: true })}</span>` : wiAllocated(it.inst) > it.amount ? `<br><span class="wiunalloc">Over total · เกินราคา ${money(wiAllocated(it.inst) - it.amount, { auto: true })}</span>` : ''}</button>` : (!counted && wiMode() === 'cashflow' ? `<div class="wiinst-info">Later · ภายหลัง · ${money(it.amount, { auto: true })} (not counted yet)</div>` : '')}
        <div class="wifoot"><span class="wirun${it.on && running < 0 ? ' neg' : ''}">${it.on ? `Left · เหลือ <b>${money(running, { auto: true })}</b>` : 'Not included · ไม่นับรวม'}</span>${moves}
        <button type="button" class="widel" data-widel="${esc(it.id)}" aria-label="Delete ${esc(it.name)}">Delete · ลบ</button></div></div>`;
    }).join('');
    // v1.8.12 display only. Full total and Remaining owed already subtract the unallocated part of each installment purchase.
    const unalloc = wiMode() === 'cashflow' ? list.reduce((a, it) => a + (it.on !== false && it.inst ? Math.max(0, it.amount - wiAllocated(it.inst)) : 0), 0) : 0;
    const label = total ? 'Main Money total' : 'bank + cash';
    $('#wi-root').innerHTML = `
      <div class="segmented wi-seg ${total ? 'income' : ''}" aria-label="Starting money"><button type="button" data-wibase="bank" class="${total ? '' : 'on'}">Bank + Cash · มีตอนนี้</button><button type="button" data-wibase="total" class="${total ? 'on' : ''}">Total · รวมรอรับ</button><span class="seg-thumb"></span></div>
      ${wiControlsHTML()}
      <div class="wisum${left < 0 ? ' neg' : ''}" id="wi-sum" aria-live="polite">
        <div class="ss-l">Money left · เงินคงเหลือ</div>
        <div class="wi-left" id="wi-left">${money(left, { auto: true })}</div>
        ${unalloc > 0 ? `<div class="wi-unalloc-hint" id="wi-unalloc-hint"><span>If including unallocated amount, the total amount left would be <b id="wi-unalloc-left">${money(left - unalloc, { auto: true })}</b></span><br><span lang="th">หากรวมยอดที่ยังไม่ได้แบ่ง จะเหลือเงิน <b>${money(left - unalloc, { auto: true })}</b></span></div>` : ''}
        <div class="wi-line"><span>${total ? 'Starting total · ยอดรวม' : 'Bank + cash now · มีตอนนี้'}</span><b id="wi-base">${money(base, { auto: true })}</b></div>
        <div class="wi-line"><span>Planned spending · ยอดที่จะซื้อ (${inc})</span><b id="wi-spent">${spent ? '−' : ''}${money(spent, { auto: true })}</b></div>
        ${left < 0 ? `<div class="wiwarn" id="wi-warn">⚠️ Not enough · ไม่พอ ${money(-left, { auto: true })}</div>` : ''}
      </div>
      <p class="wibasenote" id="wi-basenote">Based on your current ${label}: ${money(base, { auto: true })}. ${total ? `Includes ${money(t.pending, { auto: true })} pending (salary when on, Money Mother).` : `Excludes ${money(t.pending, { auto: true })} pending.`}<br>🔒 Plan only · แผนจำลอง — real money doesn’t change</p>
      <button type="button" class="wiadd" id="wi-add">＋ Add planned purchase · เพิ่มรายการที่จะซื้อ</button>
      ${wiMode() === 'cashflow' && list.some(x => x.inst) ? wiTimelineHTML(base) : ''}
      <div class="flabel wihead"><span>Planned · วางแผน (${list.length})</span>${list.length ? '<button type="button" class="linkbtn" id="wi-clear">Clear all · ล้างทั้งหมด</button>' : ''}</div>
      ${list.length ? `<div class="wisort"><button type="button" data-wisort="date" class="${manual ? '' : 'on'}">By date · ตามวันที่</button><button type="button" data-wisort="manual" class="${manual ? 'on' : ''}">My order · เรียงเอง</button></div>
      <div id="wi-list" class="wilist">${rows}</div>` : '<div class="items wiempty" id="wi-empty"><div>🛍️</div><b>Try a purchase before you buy</b><p>Add the things you’re thinking of buying and see how much money you’d have left.<br>เพิ่มสิ่งที่อยากซื้อ แล้วดูว่าจะเหลือเงินเท่าไหร่</p></div>'}`;
  }
  function openWhatIfForm(it) {
    wiForm = { id: it ? it.id : null, on: it ? it.on : true };
    $('#wi-sheet-title').textContent = it ? 'Edit plan · แก้ไข' : 'New plan · เพิ่มแผน';
    $('#wi-name').value = it ? it.name : '';
    $('#wi-amount').value = it ? String(it.amount / 100) : '';
    $('#wi-date').value = it && it.date ? it.date : '';
    $('#wi-note').value = it && it.note ? it.note : '';
    $('#wi-f-del').hidden = !it;
    $('#wi-fsym').textContent = state.settings.symbol;
    wiForm.instOn = !!(it && it.inst);
    wiForm.depCustom = !!(it && it.inst && it.inst.depositDate);
    wiForm.lines = it && it.inst ? it.inst.lines.map(l => ({ id: l.id, amount: String(l.amount / 100), kind: l.date ? 'date' : 'month', when: l.date || l.month })) : [];
    $('#wi-deposit').value = it && it.inst && it.inst.deposit ? String(it.inst.deposit / 100) : '';
    $('#wi-deposit-date').value = wiForm.depCustom ? it.inst.depositDate : wiDefaultDep();
    $('#wi-deposit-help').textContent = '';
    wiRenderLines(); wiShowInst();
    $('#wi-err').hidden = true;
    wiPreview(); showSheetEl($('#wisheet')); haptic();
  }
  function closeWhatIfForm() { wiForm = null; if (!$('#wisheet').hidden) hideSheetEl($('#wisheet')); }
  function wiPreview() {
    if (!wiForm) return;
    $$('[data-wiform]').forEach(b => b.classList.toggle('on', (b.dataset.wiform === 'on') === wiForm.on));
    $('#wi-form-seg').classList.toggle('income', !wiForm.on);
    $('#wi-date-clear').hidden = !$('#wi-date').value;
    const a = L.toCents($('#wi-amount').value), others = wi.items.filter(i => i.id !== wiForm.id);
    let draft = Number.isSafeInteger(a) && a > 0 && wiForm.on ? a : 0;
    const ins = wiInstPreview(Number.isSafeInteger(a) && a > 0 ? a : 0);
    if (ins && draft) {
      const tmp = { id: wiForm.id || 'draft', amount: a, on: true, inst: ins };
      if ($('#wi-date').value) tmp.date = $('#wi-date').value;
      draft = wiCounted(tmp);
    }
    const left = wiBase().base - wiSpent(others) - draft, el = $('#wi-preview');
    el.classList.toggle('neg', left < 0);
    el.innerHTML = `<span>Money left with this plan · เหลือถ้าซื้อ</span><b>${money(left, { auto: true })}</b>`;
  }
  async function saveWhatIfForm(another) {
    if (!wiForm || wiBusy) return;
    const show = m => { $('#wi-err').textContent = m; $('#wi-err').hidden = false; haptic(); };
    const name = $('#wi-name').value.trim(), amount = L.toCents($('#wi-amount').value), date = $('#wi-date').value, note = $('#wi-note').value.trim();
    if (!name) { show('Enter a name · ใส่ชื่อรายการ'); $('#wi-name').focus(); return; }
    if (!Number.isSafeInteger(amount) || amount <= 0) { show('Enter an amount greater than 0 · ใส่จำนวนเงินมากกว่า 0'); $('#wi-amount').focus(); return; }
    if (date && !wiValidDate(date)) { show('Enter a valid date · ใส่วันที่ให้ถูกต้อง'); return; }
    const it = { id: wiForm.id || 'wi-' + L.uid(), name, amount, on: wiForm.on };
    if (date) it.date = date;
    if (note) it.note = note;
    if (wiForm.instOn) {
      const r = wiReadInst(false);
      if (r.error) {
        show(r.error);
        let el = r.focus ? $(r.focus) : null;
        if (r.line) { const row = $$('#wi-inst-lines .wiinst').find(x => x.dataset.line === r.line); if (row) el = $(`[data-lf="${r.field}"]`, row); }
        if (el) el.focus();
        return;
      }
      it.inst = r.inst;
      // an undated purchase: keep the deposit on the day it was entered, rather than moving it with today
      if (it.inst.deposit && !it.inst.depositDate && !it.date) it.inst.depositDate = wiToday();
    }
    const items = wi.items.slice(), idx = items.findIndex(x => x.id === it.id);
    if (idx >= 0) items[idx] = it; else items.push(it);
    wiBusy = true;
    let ok = false;
    try { ok = await wiSave(Object.assign({}, wi, { items })); } finally { wiBusy = false; }
    if (!ok) return;
    haptic(); closeWhatIfForm();
    if (another) openWhatIfForm(null); else toast('Plan saved · บันทึกแผนแล้ว');
    requestPersist();
  }
  async function wiDelete(ids, closeSheetFirst) {
    const gone = wi.items.map((it, index) => ({ it, index })).filter(x => ids.includes(x.it.id));
    if (!gone.length) return;
    if (!(await wiSave(Object.assign({}, wi, { items: wi.items.filter(i => !ids.includes(i.id)) })))) return;
    if (closeSheetFirst) closeWhatIfForm();
    haptic();
    toast(gone.length === 1 ? 'Removed from plan · ลบออกจากแผนแล้ว' : 'Plan cleared · ล้างแผนแล้ว', { label: 'Undo', run: async () => {
      if (!DB.isUnlocked()) return;
      const items = wi.items.slice();
      for (const g of gone) if (!items.some(x => x.id === g.it.id)) items.splice(Math.min(g.index, items.length), 0, g.it);
      await wiSave(Object.assign({}, wi, { items }));
    } });
  }
  async function wiMove(id, dir) {
    const items = wi.items.slice(), i = items.findIndex(x => x.id === id), j = i + dir;
    if (i < 0 || j < 0 || j >= items.length) return;
    [items[i], items[j]] = [items[j], items[i]];
    haptic(); await wiSave(Object.assign({}, wi, { items }));
  }
  async function applyWhatIf(parsed, replace) {
    await wiQueue.catch(() => {});
    if (!parsed.whatif) return; // older backup without a planner: keep the current plan
    const inc = normWhatIf(parsed.whatif);
    if (replace) { await DB.setKV('whatif', inc); return; }
    const cur = normWhatIf(await DB.getKV('whatif', null)), items = cur.items.slice();
    for (const it of inc.items) { const i = items.findIndex(x => x.id === it.id); if (i >= 0) items[i] = it; else items.push(it); }
    const next = cur.items.length ? Object.assign({}, cur, { items }) : Object.assign({}, inc, { items });
    await DB.setKV('whatif', next);
  }
  function bindWhatIf() {
    const v = $('#view-whatif');
    v.addEventListener('click', async ev => {
      const t = ev.target; let b;
      if (t.closest('#wi-add')) return openWhatIfForm(null);
      if ((b = t.closest('[data-wimode]'))) { const n = Object.assign({}, wi), m = b.dataset.wimode; if (m === 'full' || m === 'owed') n.mode = m; else delete n.mode; haptic(); return wiSave(n); }
      if ((b = t.closest('[data-wistep]'))) {
        const cur = wiAsOfDate(), baseM = (cur === 'all' ? wiToday() : cur).slice(0, 7), [y, m] = baseM.split('-').map(Number);
        const d = new Date(y, m - 1 + Number(b.dataset.wistep), 1);
        wiAsOf = wiMonthEnd(d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'));
        if (wiAsOf === wiMonthEnd(wiToday().slice(0, 7))) wiAsOf = null;
        haptic(); renderWhatIf(); return;
      }
      if ((b = t.closest('[data-wiasof]'))) { const k = b.dataset.wiasof; wiAsOf = k === 'today' ? wiToday() : k === 'all' ? 'all' : null; haptic(); renderWhatIf(); return; }
      if ((b = t.closest('[data-wibase]'))) { const n = Object.assign({}, wi); if (b.dataset.wibase === 'total') n.base = 'total'; else delete n.base; haptic(); return wiSave(n); }
      if ((b = t.closest('[data-wisort]'))) { const n = Object.assign({}, wi); if (b.dataset.wisort === 'manual') n.sort = 'manual'; else delete n.sort; haptic(); return wiSave(n); }
      if ((b = t.closest('[data-witoggle]'))) { const id = b.dataset.witoggle; haptic(); return wiSave(Object.assign({}, wi, { items: wi.items.map(x => x.id === id ? Object.assign({}, x, { on: !x.on }) : x) })); }
      if ((b = t.closest('[data-wiup]'))) return wiMove(b.dataset.wiup, -1);
      if ((b = t.closest('[data-widown]'))) return wiMove(b.dataset.widown, 1);
      if ((b = t.closest('[data-widel]'))) return wiDelete([b.dataset.widel]);
      if ((b = t.closest('[data-wiedit]'))) { const it = wi.items.find(x => x.id === b.dataset.wiedit); if (it) openWhatIfForm(it); return; }
      if (t.closest('#wi-clear')) {
        if (await confirmDlg('Clear plan? · ล้างแผน', `Remove all ${entriesWord(wi.items.length)} from your What if plan? Your real money doesn’t change.`, 'Clear all', true)) await wiDelete(wi.items.map(x => x.id));
      }
    });
    v.addEventListener('change', ev => {
      if (ev.target.id === 'wi-asof') { const d = ev.target.value; wiAsOf = wiValidDate(d) ? d : (d ? wiAsOf : null); renderWhatIf(); }
    });
    v.addEventListener('toggle', ev => { if (ev.target.id === 'wi-timeline') wiTimelineOpen = ev.target.open; }, true);
    $('#wi-inst-toggle').addEventListener('click', () => {
      if (!wiForm) return;
      wiForm.instOn = !wiForm.instOn;
      if (wiForm.instOn && !wiForm.depCustom) $('#wi-deposit-date').value = wiDefaultDep();
      wiShowInst(); wiPreview(); haptic();
    });
    ['input', 'change'].forEach(type => $('#wi-deposit-date').addEventListener(type, () => {
      if (!wiForm) return;
      wiForm.depCustom = !!$('#wi-deposit-date').value;
      wiPreview();
    }));
    $('#wi-inst-add').addEventListener('click', () => {
      if (!wiForm) return;
      wiSyncLines(); wiForm.lines.push({ id: 'wl-' + L.uid(), amount: '', kind: 'month', when: '' });
      wiRenderLines(); wiPreview(); haptic();
    });
    $('#wi-inst-lines').addEventListener('click', ev => {
      const b = ev.target.closest('[data-lact]'); if (!b || !wiForm) return;
      wiSyncLines();
      const id = b.closest('.wiinst').dataset.line, ls = wiForm.lines, i = ls.findIndex(l => l.id === id), act = b.dataset.lact;
      if (i < 0) return;
      $('#wi-err').hidden = true;
      if (act === 'del') ls.splice(i, 1);
      else if (act === 'up' && i > 0) [ls[i - 1], ls[i]] = [ls[i], ls[i - 1]];
      else if (act === 'down' && i < ls.length - 1) [ls[i + 1], ls[i]] = [ls[i], ls[i + 1]];
      else if (act === 'kind') {
        const l = ls[i];
        if (l.kind === 'date') { l.kind = 'month'; l.when = wiValidDate(l.when) ? l.when.slice(0, 7) : ''; }
        else { const m = l.when; l.kind = 'date'; l.when = wiValidMonth(m) ? m + '-01' : ''; }
      }
      wiRenderLines(); wiPreview(); haptic();
    });
    $('#wi-cancel').addEventListener('click', closeWhatIfForm);
    $('#wi-save').addEventListener('click', () => saveWhatIfForm(false));
    $('#wi-another').addEventListener('click', () => saveWhatIfForm(true));
    $('#wi-form').addEventListener('submit', ev => { ev.preventDefault(); saveWhatIfForm(false); });
    $('#wi-form').addEventListener('input', () => { $('#wi-err').hidden = true; wiPreview(); });
    $('#wi-form').addEventListener('change', wiPreview);
    $('#wi-date-clear').addEventListener('click', () => { $('#wi-date').value = ''; wiPreview(); });
    $('#wi-form-seg').addEventListener('click', ev => { const b = ev.target.closest('[data-wiform]'); if (b && wiForm) { wiForm.on = b.dataset.wiform === 'on'; haptic(); wiPreview(); } });
    $('#wi-f-del').addEventListener('click', () => { if (wiForm && wiForm.id) wiDelete([wiForm.id], true); });
    enableSheetDrag($('#wisheet'), closeWhatIfForm);
    const open = $('#ml-whatif'); if (open) open.addEventListener('click', () => setView('whatif'));
  }

  async function buildBackup() {
    const entries = [];
    for (const e of L.sortNewest(state.entries)) {
      const o = Object.assign({}, e);
      o.photo = e.photo ? await blobToDataURL(e.photo) : null;
      o.thumb = e.thumb ? await blobToDataURL(e.thumb) : null;
      entries.push(o);
    }
    const items = [];
    for (const it of L.sortItems(state.ml.items)) {
      const o = Object.assign({}, it);
      o.photo = it.photo ? await blobToDataURL(it.photo) : null;
      o.thumb = it.thumb ? await blobToDataURL(it.thumb) : null;
      o.morePhotos = []; for (const b of morePhotosOf(it)) o.morePhotos.push(await blobToDataURL(b));
      items.push(o);
    }
    const mmItems = [];
    for (const it of L.sortItems(state.mm.items)) {
      const o = Object.assign({}, it);
      o.photo = it.photo ? await blobToDataURL(it.photo) : null;
      o.thumb = it.thumb ? await blobToDataURL(it.thumb) : null;
      o.morePhotos = []; for (const b of morePhotosOf(it)) o.morePhotos.push(await blobToDataURL(b));
      mmItems.push(o);
    }
    return { app: 'my-expenses', format: 5, appVersion: APP_VERSION, exportedAt: new Date().toISOString(),
      settings: { start: state.settings.start, symbol: state.settings.symbol, customCats: state.settings.customCats }, entries,
      moneyLeft: { accounts: state.ml.accounts.map(x => Object.assign({}, x)), bank: state.ml.bank, bankUpdated: state.ml.bankUpdated, groups: [], items, snapshots: state.ml.snaps.slice().sort((a, b) => a.ts - b.ts) },
      moneyMother: { items: mmItems }, history: (hist || []).slice(), lastUpdated: stamps ? JSON.parse(JSON.stringify(stamps)) : null,
      whatif: normWhatIf(wi),
      salary: salaryCfg ? { amount: salaryCfg.amount, on: salaryCfg.on, day: salaryCfg.day, month: salaryCfg.month, months: (salaryCfg.months || []).slice() } : null };
  }
  async function exportBackup(mode) {
    if (!mode) mode = await dialog({ title: 'Export backup · สำรองข้อมูล', msg: 'An encrypted backup is protected by a passcode you choose (you need it to restore).',
      buttons: [{ label: '🔐 Encrypted backup (recommended)', value: 'enc', bold: true }, { label: 'Plain JSON (not protected)', value: 'plain' }, { label: 'Cancel', value: null }] });
    if (!mode) return;
    let bpass = null;
    if (mode === 'enc') { bpass = await passDialog({ title: 'Backup passcode', msg: 'Choose a passcode for this backup file (min 6). Without it the backup can’t be restored.', confirm: true, ok: 'Encrypt' }); if (!bpass) return; }
    else if (!(await confirmDlg('Export unprotected backup?', 'Anyone who gets this file can read all your amounts, notes and photos.', 'Export plain JSON', true))) return;
    toast('Preparing backup…');
    let data = await buildBackup();
    const counts = { items: data.moneyLeft.items.length, snaps: data.moneyLeft.snapshots.length, entries: data.entries.length };
    if (bpass) data = await Vault.encryptBackup(JSON.stringify(data), bpass);
    const d = new Date(); const stamp = L.dayKey(d.getTime()) + '-' + String(d.getHours()).padStart(2, '0') + String(d.getMinutes()).padStart(2, '0');
    const name = `my-money-backup-${stamp}${bpass ? '-encrypted' : ''}.json`;
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const file = (typeof File === 'function') ? new File([blob], name, { type: 'application/json' }) : null;
    const canShare = file && navigator.canShare && navigator.canShare({ files: [file] });
    const download = () => {
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
      document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
    };
    const choice = await dialog({ title: 'Backup ready', msg: `${bpass ? '🔐 Encrypted · ' : '⚠️ Not encrypted · '}${counts.items} entries · ${counts.snaps} snapshots${counts.entries ? ` · ${counts.entries} older expense entries` : ''} · ${fmtBytes(blob.size)}\nSave it to Files or iCloud Drive.`,
      buttons: (canShare ? [{ label: 'Share / Save to Files', value: 'share', bold: true }] : []).concat([{ label: 'Download', value: 'dl', bold: !canShare }, { label: 'Cancel', value: null }]) });
    if (choice === 'share') {
      try { await navigator.share({ files: [file], title: name }); await DB.setKV('lastBackup', Date.now()); }
      catch (e) { if (e && e.name !== 'AbortError') { download(); } }
    } else if (choice === 'dl') { download(); await DB.setKV('lastBackup', Date.now()); }
  }
  function parseItemList(arr) {
    const items = []; let bad = 0;
    for (const r of Array.isArray(arr) ? arr : []) {
      const it = { id: String(r.id || ''), groupId: r.groupId == null ? null : String(r.groupId), name: String(r.name || '').trim(), amount: Number(r.amount), date: /^\d{4}-\d\d-\d\d$/.test(r.date || '') ? r.date : '', tag: String(r.tag || ''), note: String(r.note || ''),
        status: r.status === 'received' ? 'received' : 'pending', receivedAt: Number(r.receivedAt) || null, addedToBank: !!r.addedToBank,
        order: Number(r.order) || 0, created: Number(r.created) || Date.now(), updated: Number(r.updated) || Number(r.created) || Date.now(), photo: null, thumb: null, morePhotos: [] };
      if (r.addedToBank && r.addedToBankAcctId) it.addedToBankAcctId = String(r.addedToBankAcctId); // v1.8.8 (only when set: an undefined key would fail encryption verification)
      if (r.link === 'mm') it.link = 'mm'; // v1.8.1 linked entry (amount may be 0; recomputed after restore)
      if (r.link === 'salary') { it.link = 'salary'; it.on = r.on !== false; if (r.salaryMonth) it.salaryMonth = String(r.salaryMonth); if (r.salaryDay) it.salaryDay = parseInt(r.salaryDay, 10) || 1; } // v1.8.3
      if (!it.id || !it.name || !Number.isInteger(it.amount) || it.amount < 0 || (it.amount === 0 && !it.link)) { bad++; continue; }
      try { if (r.photo) it.photo = dataURLToBlob(r.photo); if (r.thumb) it.thumb = dataURLToBlob(r.thumb); } catch (_) {}
      for (const u of Array.isArray(r.morePhotos) ? r.morePhotos : []) { try { it.morePhotos.push(dataURLToBlob(u)); } catch (_) {} } // v1.6.3
      if (!it.photo && it.morePhotos.length) { it.photo = it.morePhotos.shift(); it.thumb = null; }
      items.push(it);
    }
    return { items, bad };
  }
  function parseMother(m) { // v1.6.0; absent in older backups -> null (nothing changes)
    if (!m || typeof m !== 'object' || !Array.isArray(m.items)) return null;
    const { items, bad } = parseItemList(m.items);
    return { items: L.sortItems(items).map(it => { delete it.link; // v1.8.9: a repaid Mom entry keeps the account it was added to (only when that id is present)
      const banked = it.status === 'received' && it.addedToBank && !!it.addedToBankAcctId;
      Object.assign(it, { groupId: null, addedToBank: banked }); if (!banked) delete it.addedToBankAcctId; return it; }).filter(it => it.amount > 0), bad };
  }
  function parseMoneyLeft(m) {
    if (!m || typeof m !== 'object') return null;
    const groups = (Array.isArray(m.groups) ? m.groups : []).filter(g => g && g.id && g.name).map((g, i) => ({ id: String(g.id), name: String(g.name).slice(0, 60), order: Number.isFinite(+g.order) ? +g.order : i }));
    const { items, bad } = parseItemList(m.items);
    const snaps = (Array.isArray(m.snapshots) ? m.snapshots : []).filter(x => x && x.id && Number.isFinite(+x.ts)).map(x => ({ id: String(x.id), ts: +x.ts, bank: Number(x.bank) || 0, pending: Number(x.pending) || 0, total: Number(x.total) || 0,
      text: String(x.text || ''), accounts: Array.isArray(x.accounts) ? x.accounts : undefined }));
    let accounts = L.normAccounts(m.accounts); // v1.4.0 format; older files have a single bank balance
    if (!accounts.length) accounts = [L.legacyAccount(Number.isInteger(m.bank) ? m.bank : 0, m.bankUpdated)];
    const legacyBank = !Array.isArray(m.accounts) || !m.accounts.length;
    return { accounts, legacyBank, bank: L.acctTotal(accounts), bankUpdated: accounts.reduce((x, a) => Math.max(x, a.updated || 0), 0) || null, items: L.flattenML(groups, items), snaps, bad }; // old grouped format is flattened
  }
  function parseBackup(text) {
    let data; try { data = JSON.parse(text); } catch (_) { throw new Error('This file is not valid JSON.'); }
    if (!data || data.app !== 'my-expenses' || !Array.isArray(data.entries)) throw new Error('This is not a My Expenses backup file.');
    const entries = []; let bad = 0;
    for (const raw of data.entries) {
      const e = { id: String(raw.id || ''), type: raw.type, amount: Number(raw.amount), category: String(raw.category || (raw.type === 'income' ? 'other-in' : 'other')),
        ts: Number(raw.ts), note: String(raw.note || ''), created: Number(raw.created) || Number(raw.ts), updated: Number(raw.updated) || Number(raw.ts), photo: null, thumb: null };
      if (L.validateEntry(e).length) { bad++; continue; }
      try { if (raw.photo) e.photo = dataURLToBlob(raw.photo); if (raw.thumb) e.thumb = dataURLToBlob(raw.thumb); } catch (_) { e.photo = e.photo || null; }
      entries.push(e);
    }
    const s = data.settings || {};
    const ml = parseMoneyLeft(data.moneyLeft);
    const mm = parseMother(data.moneyMother);
    const partial = Array.isArray(data.partial) ? data.partial : null;
    const salary = data.salary && typeof data.salary === 'object' ? L.normSalary(data.salary, Date.now()) : null;
    return { entries, bad, ml, mm, history: L.normHistory(data.history), salary, whatif: data.whatif && typeof data.whatif === 'object' && Array.isArray(data.whatif.items) ? normWhatIf(data.whatif) : null, mlOnly: !!(partial && partial.length === 1 && partial[0] === 'moneyLeft'), mmOnly: !!(partial && partial.length === 1 && partial[0] === 'moneyMother'),
      settings: { start: Number.isInteger(s.start) ? s.start : 0, symbol: typeof s.symbol === 'string' && s.symbol ? s.symbol.slice(0, 4) : '฿', customCats: Array.isArray(s.customCats) ? s.customCats.filter(c => c && c.id && c.name) : [] }, exportedAt: data.exportedAt };
  }
  async function applyMoneyLeft(ml, replace) {
    if (!ml) return;
    for (const it of ml.items) if (it.photo && !it.thumb) { try { it.thumb = (await processPhoto(it.photo, 1600, 192)).thumb; } catch (_) {} }
    if (replace) {
      await DB.clearML();
      await DB.setKV('mlAccounts', ml.accounts); await DB.setKV('mlBank', null);
    } else {
      const cur = state.ml;
      // merge accounts by id: newer balance wins, new accounts are added (an old file's bank merges into the main account)
      const accts = cur.accounts.map(x => Object.assign({}, x));
      for (const inc of ml.accounts) {
        if (ml.legacyBank && !inc.updated && !inc.balance) continue;
        const x = accts.find(a => a.id === inc.id);
        if (!x) accts.push(Object.assign({}, inc, { order: accts.reduce((m, a) => Math.max(m, a.order || 0), -1) + 1 }));
        else if (inc.updated && (!x.updated || inc.updated > x.updated)) Object.assign(x, ml.legacyBank ? { balance: inc.balance, updated: inc.updated } : inc);
      }
      await DB.setKV('mlAccounts', accts);
      const base = cur.items.length ? Math.max(...cur.items.map(i => i.order || 0)) + 1 : 0;
      const have = new Set(cur.items.map(i => i.id));
      const mine = cur.items.find(i => i.link === 'mm');
      if (mine) ml.items = ml.items.filter(i => i.link !== 'mm' || i.id === mine.id); // merge never creates a second linked entry
      const mySal = cur.items.find(i => i.link === 'salary');
      if (mySal) ml.items = ml.items.filter(i => i.link !== 'salary' || i.id === mySal.id);
      ml.items = ml.items.map((it, k) => (have.has(it.id) ? it : Object.assign({}, it, { order: base + k })));
    }
    await DB.putMLs(ml.items); await DB.putSnaps(ml.snaps);
  }
  async function applyMother(mm, replace) {
    if (replace) await DB.clearMM(); // "Replace everything" also replaces Money Mother (older backups have none)
    if (!mm || !mm.items.length) return;
    for (const it of mm.items) if (it.photo && !it.thumb) { try { it.thumb = (await processPhoto(it.photo, 1600, 192)).thumb; } catch (_) {} }
    let list = mm.items;
    if (!replace) {
      const cur = state.mm.items, have = new Set(cur.map(i => i.id));
      const base = cur.length ? Math.max(...cur.map(i => i.order || 0)) + 1 : 0;
      list = list.map((it, k) => (have.has(it.id) ? it : Object.assign({}, it, { order: base + k })));
    }
    await DB.putMMs(list);
  }
  // replace everything on this device with a parsed backup (file restore "Replace everything" and Restore from Drive)
  async function replaceAllWith(parsed, label) {
    cause(label || 'Restore');
    for (const e of parsed.entries) if (e.photo && !e.thumb) { try { e.thumb = (await processPhoto(e.photo, 1600, 192)).thumb; } catch (_) {} }
    await DB.clearEntries(); thumbURLs.forEach(v => revokeLater(v.url)); thumbURLs.clear();
    state.settings = parsed.settings;
    await holdStamps(async () => {
      await DB.putEntries(parsed.entries);
      await Promise.all([DB.setKV('start', state.settings.start), DB.setKV('symbol', state.settings.symbol), DB.setKV('customCats', state.settings.customCats)]);
      if (parsed.ml) await applyMoneyLeft(parsed.ml, true); else { await DB.clearML(); await DB.setKV('mlAccounts', null); }
      if (parsed.history.length) { hist = parsed.history; await DB.setKV('history', hist); } // the backup's history; the restore itself is logged next
      if (parsed.salary) await DB.setKV('salary', parsed.salary); else await DB.setKV('salary', null);
      await applyMother(parsed.mm, true);
      await applyWhatIf(parsed, true);
      await loadAll();
    });
    thumbURLs.forEach(v => revokeLater(v.url)); thumbURLs.clear();
    requestPersist(); render();
  }
  async function importBackup(file) {
    let parsed;
    let text = await file.text();
    try {
      const obj = JSON.parse(text);
      if (obj && obj.encrypted && obj.format === 'enc1') {
        for (;;) {
          const p = await passDialog({ title: 'Encrypted backup', msg: 'Enter the passcode used for this backup.', ok: 'Decrypt' }); if (!p) return;
          try { toast('Decrypting…'); text = await Vault.decryptBackup(obj, p); break; }
          catch (e) { if (e.code !== 'BADKEY') throw e; await dialog({ title: 'Wrong passcode', msg: 'That passcode doesn’t open this backup.' }); }
        }
      }
    } catch (e) { if (!(e instanceof SyntaxError)) { await dialog({ title: 'Can’t restore', msg: e.message }); return; } }
    try { parsed = parseBackup(text); } catch (e) { await dialog({ title: 'Can’t restore', msg: e.message }); return; }
    for (const e of parsed.entries) if (e.photo && !e.thumb) { try { e.thumb = (await processPhoto(e.photo, 1600, 192)).thumb; } catch (_) {} }
    const when = parsed.exportedAt ? new Date(parsed.exportedAt).toLocaleString('en-GB') : 'unknown date';
    const mlDesc = parsed.ml ? `Main Money: ${parsed.ml.accounts.length > 1 ? parsed.ml.accounts.length + ' accounts' : 'bank'} ${money(parsed.ml.bank, { auto: true })}, ${parsed.ml.items.length} entries, ${parsed.ml.snaps.length} snapshots.` : '';
    const resetThumbs = () => { thumbURLs.forEach(v => revokeLater(v.url)); thumbURLs.clear(); };

    if (parsed.mmOnly) { // v1.6.3: Money Mother-only file (e.g. pre-entered items): adds to Money Mother, never touches Main Money
      const mm = parsed.mm;
      if (!mm || !mm.items.length) { await dialog({ title: 'Can’t import', msg: 'This file has no Money Mother items.' }); return; }
      const have = new Set(state.mm.items.map(i => i.id));
      const fresh = mm.items.filter(i => !have.has(i.id)).length, again = mm.items.length - fresh;
      const sum = mm.items.reduce((s, i) => s + i.amount, 0), pics = mm.items.reduce((s, i) => s + photoCount(i), 0);
      const go = await dialog({ title: 'Add to Money Mother? · เพิ่มในเงินแม่', msg: `${mm.items.length} items · ${mlm(sum)} · ${pics} photos.\n${again ? `${again} already here (updated, not duplicated). ` : ''}${fresh ? `${fresh} new.` : ''}${mm.bad ? `\n${mm.bad} invalid items will be skipped.` : ''}\n\nMain Money is not changed.`,
        buttons: [{ label: 'Add to Money Mother', value: true, bold: true }, { label: 'Cancel', value: false }] });
      if (!go) return;
      await holdStamps(async () => { await applyMother(mm, false); await loadAll(); });
      resetThumbs(); toast(`Money Mother: ${mm.items.length} items added`); requestPersist(); setView('mother'); render(); return;
    }
    if (parsed.mlOnly) {
      if (!parsed.ml) { await dialog({ title: 'Can’t restore', msg: 'This file has no Main Money data.' }); return; }
      const mode = await dialog({ title: 'Restore Main Money?', msg: `${mlDesc}\nFrom ${when}. Older expense entries are not touched.\n\nMerge keeps your current data. Replace erases it first.`,
        buttons: [{ label: 'Merge', value: 'merge', bold: true }, { label: 'Replace Main Money', value: 'replace', danger: true }, { label: 'Cancel', value: null }] });
      if (!mode) return;
      if (mode === 'replace' && (state.ml.items.length || state.ml.bankUpdated) &&
        !(await confirmDlg('Replace Main Money?', `Your current bank balance, ${state.ml.items.length} entries and ${state.ml.snaps.length} snapshots will be erased.`, 'Replace', true))) return;
      cause(mode === 'replace' ? 'Import (replace Main Money)' : 'Import (merge)');
      await holdStamps(async () => {
        await applyMoneyLeft(parsed.ml, mode === 'replace');
        if (parsed.salary && (mode === 'replace' || !salaryCfg)) await DB.setKV('salary', parsed.salary);
        await loadAll();
      });
      resetThumbs(); toast('Main Money restored'); requestPersist(); render(); return;
    }

    const mode = await dialog({ title: 'Restore backup?', msg: `Backup from ${when}.${mlDesc ? '\n' + mlDesc : ''}${parsed.mm ? `\nMoney Mother: ${parsed.mm.items.length} items.` : ''}${parsed.entries.length ? `\nAlso ${parsed.entries.length} older expense entries (kept, not shown).` : ''}${parsed.bad ? `\n${parsed.bad} invalid entries will be skipped.` : ''}\n\nMerge keeps your current data. Replace erases it first.`,
      buttons: [{ label: 'Merge', value: 'merge', bold: true }, { label: 'Replace everything', value: 'replace', danger: true }, { label: 'Cancel', value: null }] });
    if (!mode) return;
    if (mode === 'replace') {
      if (!(await confirmDlg('Replace all data?', `All current data on this device will be replaced.`, 'Replace', true))) return;
      await replaceAllWith(parsed); toast('Backup restored'); return;
    } else if (!state.entries.length && !state.settings.start && !state.settings.customCats.length) {
      state.settings = parsed.settings; // fresh device: adopt the backup's settings too
    } else {
      const ids = new Set(state.settings.customCats.map(c => c.id));
      state.settings.customCats = state.settings.customCats.concat(parsed.settings.customCats.filter(c => !ids.has(c.id)));
    }
    cause('Import (merge)');
    await holdStamps(async () => { // restore = one change per tab: totals compared once, after everything is reloaded
      if (parsed.history.length && hist) { hist = L.normHistory(hist.concat(parsed.history)); await DB.setKV('history', hist); }
      await DB.putEntries(parsed.entries);
      await Promise.all([DB.setKV('start', state.settings.start), DB.setKV('symbol', state.settings.symbol), DB.setKV('customCats', state.settings.customCats)]);
      await applyMoneyLeft(parsed.ml, mode === 'replace');
      await applyMother(parsed.mm, mode === 'replace');
      if (parsed.salary && !salaryCfg) await DB.setKV('salary', parsed.salary);
      await applyWhatIf(parsed, false);
      await loadAll();
    });
    resetThumbs();
    toast('Backup restored');
    requestPersist();
    render();
  }

  // ---------- Security: encryption + lock ----------
  let cryptoMeta = null; let currentDEK = null; let hiddenAt = 0;
  // v1.6.4 App lock. ON = data key only in memory after Face ID/passcode. OFF (with a passcode set) = records stay
  // encrypted, but the data key is kept on this device (kv 'dekOpen') so the app opens without the lock screen.
  let lockOpen = false;
  function passDialog(o) {
    return new Promise(resolve => {
      const box = document.createElement('div');
      box.innerHTML = (o.current ? `<input class="dlg-input" type="password" data-f="cur" placeholder="Current passcode" autocomplete="current-password">` : '') +
        `<input class="dlg-input" type="password" data-f="p1" placeholder="${o.current ? 'New passcode' : 'Passcode'} (min 6)" autocomplete="${o.confirm ? 'new-password' : 'current-password'}">` +
        (o.confirm ? `<input class="dlg-input" type="password" data-f="p2" placeholder="Repeat passcode" autocomplete="new-password">` : '') + `<div class="dlg-err" hidden></div>`;
      box.addEventListener('input', () => { const e = box.querySelector('.dlg-err'); e.hidden = true; e.textContent = ''; });
      const run = async () => {
        const v = await dialog({ title: o.title, msg: o.msg || '', extra: box, buttons: [{ label: 'Cancel', value: false }, ...(o.alt ? [{ label: o.alt, value: 'alt' }] : []), { label: o.ok || 'Continue', value: true, bold: true }] });
        if (!v) return resolve(null);
        if (v === 'alt') return resolve({ alt: true });
        const g = f => { const i = box.querySelector(`[data-f="${f}"]`); return i ? i.value : ''; };
        const err = m => { const e = box.querySelector('.dlg-err'); e.textContent = m; e.hidden = false; run(); };
        if (g('p1').length < 6) return err('Passcode must be at least 6 characters.');
        if (o.confirm && g('p1') !== g('p2')) return err('Passcodes don’t match.');
        resolve(o.current ? { current: g('cur'), passcode: g('p1') } : g('p1'));
      };
      run();
    });
  }
  function showLock(autoFace) {
    const L_ = $('#lock'); L_.hidden = false; document.body.classList.add('locked');
    $('#lock-err').textContent = ''; $('#lock-pass').value = '';
    const hasFace = !!(cryptoMeta && cryptoMeta.prf);
    $('#lock-face').hidden = !hasFace;
    const hasPass = !!(cryptoMeta && cryptoMeta.passcode && cryptoMeta.passcode.wrapped);
    $('#lock-passform').hidden = hasFace || !hasPass; $('#lock-usepass').hidden = !hasFace || !hasPass;
    $('#lock-note').textContent = hasFace ? (hasPass ? '' : 'No master password yet: after unlocking, create one in Settings → Master password.') : (cryptoMeta && cryptoMeta.prfUnsupported ? 'Face ID unlock isn’t supported on this device — use your passcode.' : '');
    if (hasFace && autoFace) setTimeout(() => tryFaceUnlock(true), 250); else if (!hasFace) setTimeout(() => $('#lock-pass').focus(), 100);
  }
  async function unlockWith(dek) {
    currentDEK = dek; DB.setKey(dek);
    $('#lock').hidden = true; document.body.classList.remove('locked');
    await loadAll(); render(); processPendingSMS();
  }
  async function tryFaceUnlock(auto) {
    if (!cryptoMeta || !cryptoMeta.prf) return;
    $('#lock-err').textContent = '';
    try { await unlockWith(await Vault.unwrapWithFaceID(cryptoMeta.prf)); }
    catch (e) {
      if (e && e.name === 'NotAllowedError') { if (!auto) $('#lock-err').textContent = 'Face ID was cancelled. Try again or use your passcode.'; }
      else $('#lock-err').textContent = (e && e.message) || 'Face ID failed';
      if (e && e.code === 'NOPRF') { $('#lock-passform').hidden = false; $('#lock-usepass').hidden = true; }
    }
  }
  async function passUnlock(ev) {
    ev.preventDefault();
    const btn = $('#lock-passform button'); btn.disabled = true; $('#lock-err').textContent = 'Checking…';
    if (!(cryptoMeta && cryptoMeta.passcode)) { $('#lock-err').textContent = 'No master password is set — use Face ID.'; btn.disabled = false; return; }
    try { await unlockWith(await Vault.unwrapWithPasscode(cryptoMeta.passcode, $('#lock-pass').value)); }
    catch (e) { $('#lock-err').textContent = e && e.code === 'BADKEY' ? 'Wrong passcode · รหัสไม่ถูกต้อง' : String(e && e.message || e); $('#lock-pass').select(); }
    finally { btn.disabled = false; }
  }
  function lockNow() {
    if (!DB.isEncrypted() || lockOpen) return;
    if (form) closeSheet(); if (mlform) closeMLSheet(); if (acform) closeAcctSheet(); closePeek(); if (!$('#viewer').hidden) closeViewer();
    $('#dlg').hidden = true;
    driveEpoch++; clearTimeout(driveTimer); if (driveCfg && driveBusy) driveDirty = true; driveCfg = null;
    closeWhatIfForm(); wi = { items: [] }; $('#wi-root').innerHTML = ''; ['#wi-name', '#wi-amount', '#wi-date', '#wi-note'].forEach(q => { $(q).value = ''; }); $('#wi-preview').innerHTML = ''; $('#wi-inst-lines').innerHTML = ''; $('#wi-tally').innerHTML = ''; $('#wi-deposit').value = ''; $('#wi-deposit-date').value = '';
    hist = null; histBase = null; histCause = null; if (!$('#histsheet').hidden) hideSheetEl($('#histsheet')); if (!$('#settlesheet').hidden) closeSettle(); if (!$('#pendsheet').hidden) closePending(); if (!$('#addsheet').hidden) closeAddChooser(); if (sel) endSelect();
    currentDEK = null; DB.setKey(null);
    stamps = null; stampPending.clear(); state.entries = []; state.ml = { bank: 0, bankUpdated: null, accounts: [], groups: [], items: [], snaps: [] }; state.mm = { items: [] };
    thumbURLs.forEach(v => revokeLater(v.url)); thumbURLs.clear();
    $('#ml-groups').innerHTML = ''; $('#ml-received').innerHTML = ''; $('#ml-snaps').innerHTML = ''; $('#ml-accts').innerHTML = ''; $('#mm-list').innerHTML = ''; $('#mm-received').innerHTML = ''; $('#list').innerHTML = '';
    showLock(true);
  }
  async function encryptSetup() {
    if (!Vault.available) { await dialog({ title: 'Not available', msg: 'This browser has no WebCrypto. Open the app in Safari over HTTPS.' }); return; }
    const go = await dialog({ title: 'Encrypt & Lock · เข้ารหัส', msg: 'All your data and photos will be encrypted on this phone (AES-256). You unlock with Face ID or a passcode.\n\n⚠️ If you forget the passcode AND lose Face ID (e.g. new phone), your data cannot be recovered by anyone. Keep an encrypted backup.',
      buttons: [{ label: 'Continue', value: true, bold: true }, { label: 'Cancel', value: false }] });
    if (!go) return;
    const passcode = await passDialog({ title: 'Set a passcode', msg: 'Used when Face ID isn’t available, and to restore backups. Min 6 characters.', confirm: true });
    if (!passcode) return;
    const dek = await Vault.genDEK();
    const meta = { v: 1, cipher: 'AES-256-GCM', created: Date.now(), passcode: null, prf: null, prfUnsupported: false };
    if (await Vault.platformAvailable()) {
      const useFace = await dialog({ title: 'Unlock with Face ID?', msg: 'Face ID derives a key on this device to unlock your data.', buttons: [{ label: 'Use Face ID', value: true, bold: true }, { label: 'Passcode only', value: false }] });
      if (useFace) {
        try { meta.prf = await Vault.enrollFaceID(dek); }
        catch (e) {
          if (e && e.code === 'NOPRF') { meta.prfUnsupported = true; await dialog({ title: 'Face ID not supported here', msg: 'This device/iOS version can’t derive an encryption key from Face ID (WebAuthn PRF). Your data will be unlocked with the passcode only.' }); }
          else toast('Face ID skipped');
        }
      }
    } else meta.prfUnsupported = true;
    toast('Encrypting…');
    meta.passcode = await Vault.wrapWithPasscode(dek, passcode);
    try {
      await DB.setCryptoMeta(meta); DB.setKey(dek);
      await DB.rewriteAll(dek);
    } catch (e) {
      console.error(e); DB.setKey(null); await DB.setCryptoMeta(null);
      await dialog({ title: 'Encryption failed', msg: 'Nothing was changed. ' + (e && e.message || e) }); return;
    }
    cryptoMeta = meta; currentDEK = dek; lockOpen = false; await DB.setOpenKey(null);
    await loadAll(); render();
    const exp = await dialog({ title: '🔐 Encrypted', msg: 'Your data is now encrypted on this phone.\n\nStrongly recommended: export an encrypted backup now and save it to Files / iCloud Drive.',
      buttons: [{ label: 'Export encrypted backup', value: true, bold: true }, { label: 'Later', value: false }] });
    if (exp) exportBackup('enc');
  }
  // ---------- v1.7.2 master password (the passcode that wraps the data key) ----------
  // Root cause of "can't turn the lock off": turning off and changing both required the old passcode, and there was
  // no way forward when it was forgotten or missing (Face ID users rarely type it). Now:
  //  - Create master password when none exists (after a Face ID check if Face ID is set up),
  //  - Change it with the current one OR a fresh Face ID check,
  //  - otherwise a clear export -> erase -> restore way out (the app is open, so the data can always be exported).
  const hasMaster = () => !!(cryptoMeta && cryptoMeta.passcode && cryptoMeta.passcode.wrapped);
  async function sameKey(a, b) { try { return (await Vault.exportRawKey(a)) === (await Vault.exportRawKey(b)); } catch (_) { return false; } }
  async function faceVerify() { // a fresh Face ID check that must give the same data key as the open vault
    if (!cryptoMeta || !cryptoMeta.prf) return false;
    try { return await sameKey(await Vault.unwrapWithFaceID(cryptoMeta.prf), currentDEK); }
    catch (e) { return false; }
  }
  async function setMaster(np) {
    cryptoMeta = Object.assign({}, cryptoMeta, { passcode: await Vault.wrapWithPasscode(currentDEK, np) });
    await DB.setCryptoMeta(cryptoMeta); await driveFollowPasscode(np); renderSettings();
  }
  async function noWayOut(title) {
    const a = await dialog({ title: title || 'Can’t change the master password',
      msg: 'Without the current master password or Face ID it can’t be changed. Your data is still open on this phone, so nothing is lost:\n\n1. Export backup (choose an encrypted backup with a NEW backup passcode).\n2. Settings → Erase all data.\n3. Restore from backup with that file, then turn App lock on with a new master password.',
      buttons: [{ label: 'Export backup now', value: 'export', bold: true }, { label: 'Close', value: null }], stack: true });
    if (a === 'export') await exportBackup(null);
  }
  // returns the new master password, or null
  async function createMaster(why) {
    if (!DB.isEncrypted()) { await encryptSetup(); return hasMaster() ? true : null; } // no vault yet: the master password is set while turning the lock on
    if (!currentDEK) return null;
    if (cryptoMeta.prf) {
      const go = await dialog({ title: 'Create master password · สร้างรหัสหลัก', msg: (why ? why + '\n\n' : '') + 'First confirm it’s you with Face ID.', buttons: [{ label: 'Verify with Face ID', value: true, bold: true }, { label: 'Cancel', value: false }] });
      if (!go) return null;
      if (!(await faceVerify())) { await dialog({ title: 'Face ID didn’t confirm', msg: 'No master password was created. Try again.' }); return null; }
    }
    const np = await passDialog({ title: 'Create master password · สร้างรหัสหลัก', msg: (why && !cryptoMeta.prf ? why + '\n' : '') + 'Min 6 characters. You need it to turn the lock off, to unlock without Face ID, and to restore encrypted backups.', confirm: true, ok: 'Create' });
    if (!np) return null;
    await setMaster(np); toast('Master password created 🔑'); return np;
  }
  async function changePasscode() {
    if (!hasMaster()) { await createMaster(); return; }
    const r = await passDialog({ title: 'Change master password · เปลี่ยนรหัสหลัก', msg: cryptoMeta.prf ? 'Forgot it? Use Face ID instead.' : '', current: true, confirm: true, ok: 'Change', alt: cryptoMeta.prf ? 'Forgot it? Verify with Face ID' : null }); if (!r) return;
    if (r.alt) {
      if (!(await faceVerify())) { await noWayOut('Face ID didn’t confirm'); return; }
      const np = await passDialog({ title: 'New master password', msg: 'Face ID confirmed. Min 6 characters.', confirm: true, ok: 'Change' }); if (!np) return;
      await setMaster(np); toast('Master password changed'); return;
    }
    try { await Vault.unwrapWithPasscode(cryptoMeta.passcode, r.current); }
    catch (_) {
      const a = await dialog({ title: 'Wrong passcode', msg: 'The current master password is not correct.', buttons: [...(cryptoMeta.prf ? [{ label: 'Verify with Face ID instead', value: 'face', bold: true }] : [{ label: 'I forgot it', value: 'forgot' }]), { label: 'OK', value: null, bold: !cryptoMeta.prf }] });
      if (a === 'face') {
        if (!(await faceVerify())) { await noWayOut('Face ID didn’t confirm'); return; }
        const np = await passDialog({ title: 'New master password', msg: 'Face ID confirmed. Min 6 characters.', confirm: true, ok: 'Change' }); if (!np) return;
        await setMaster(np); toast('Master password changed');
      } else if (a === 'forgot') await noWayOut();
      return;
    }
    await setMaster(r.passcode); toast('Passcode changed');
  }
  async function reenrollFace() {
    if (!(await Vault.platformAvailable())) { await dialog({ title: 'Face ID unavailable', msg: 'This device has no platform authenticator available to this app.' }); return; }
    try { cryptoMeta = Object.assign({}, cryptoMeta, { prf: await Vault.enrollFaceID(currentDEK), prfUnsupported: false }); await DB.setCryptoMeta(cryptoMeta); toast('Face ID set up'); }
    catch (e) {
      if (e && e.code === 'NOPRF') { cryptoMeta = Object.assign({}, cryptoMeta, { prfUnsupported: true }); await DB.setCryptoMeta(cryptoMeta); await dialog({ title: 'Face ID not supported here', msg: e.message + '\nKeep using your passcode.' }); }
      else toast('Face ID cancelled');
    }
    renderSettings();
  }
  // Turning the lock OFF needs the passcode (Face ID alone is not enough).
  async function lockOff() {
    if (!hasMaster()) {
      const np = await createMaster('To turn the lock off you need a master password. You don’t have one yet.');
      if (!np) return;
      await DB.setOpenKey(await Vault.exportRawKey(currentDEK)); lockOpen = true;
      renderSettings(); toast('App lock off · opens without passcode'); return;
    }
    const p = await passDialog({ title: 'Turn off App lock? · ปิดล็อกแอป', msg: 'Enter your passcode to turn the lock off.\n⚠️ Anyone with this phone will then be able to open the app.', ok: 'Turn off' });
    if (!p) return;
    let dek;
    try { dek = await Vault.unwrapWithPasscode(cryptoMeta.passcode, p); }
    catch (e) {
      const a = await dialog({ title: 'Wrong passcode · รหัสไม่ถูกต้อง', msg: 'The lock stays on.' + (cryptoMeta.prf ? '\nForgot your master password? Change it with Face ID, then turn the lock off.' : ''),
        buttons: cryptoMeta.prf ? [{ label: 'Change it with Face ID', value: 'face', bold: true }, { label: 'OK', value: null }] : [{ label: 'OK', value: null, bold: true }, { label: 'I forgot it', value: 'forgot' }] });
      if (a === 'face') {
        if (!(await faceVerify())) { await noWayOut('Face ID didn’t confirm'); return; }
        const np = await passDialog({ title: 'New master password', msg: 'Face ID confirmed. Min 6 characters. Then the lock can be turned off with it.', confirm: true, ok: 'Change' }); if (np) { await setMaster(np); toast('Master password changed · now turn the lock off'); }
      } else if (a === 'forgot') await noWayOut('Forgot the master password?');
      return;
    }
    await DB.setOpenKey(await Vault.exportRawKey(dek));
    currentDEK = dek; DB.setKey(dek); lockOpen = true;
    renderSettings(); toast('App lock off · opens without passcode');
  }
  // Turning it back ON with an existing passcode: confirm the passcode (so nobody locks themselves out), then drop the stored key.
  async function lockOnAgain() {
    if (!hasMaster()) { if (!(await createMaster('Turning the lock on needs a master password.'))) return; await DB.setOpenKey(null); lockOpen = false; renderSettings(); toast('App lock on 🔐'); return; }
    const p = await passDialog({ title: 'Turn on App lock · เปิดล็อกแอป', msg: 'Enter your passcode to turn the lock back on.', ok: 'Turn on' });
    if (!p) return;
    try { await Vault.unwrapWithPasscode(cryptoMeta.passcode, p); }
    catch (e) {
      const a = await dialog({ title: 'Wrong passcode · รหัสไม่ถูกต้อง', msg: 'The lock is still off. If you forgot it, set a new passcode now (the app is open, so your data is safe).',
        buttons: [{ label: 'Set a new passcode', value: 'new', bold: true }, { label: 'Cancel', value: null }] });
      if (a !== 'new') return;
      const np = await passDialog({ title: 'Set a new passcode', msg: 'Min 6 characters. You need it to unlock and to turn the lock off.', confirm: true }); if (!np) return;
      cryptoMeta = Object.assign({}, cryptoMeta, { passcode: await Vault.wrapWithPasscode(currentDEK, np) }); await DB.setCryptoMeta(cryptoMeta); await driveFollowPasscode(np);
    }
    if (!cryptoMeta.prf && !cryptoMeta.prfUnsupported && (await Vault.platformAvailable())) {
      const useFace = await dialog({ title: 'Unlock with Face ID?', msg: 'Face ID derives a key on this device to unlock your data.', buttons: [{ label: 'Use Face ID', value: true, bold: true }, { label: 'Passcode only', value: false }] });
      if (useFace) {
        try { cryptoMeta = Object.assign({}, cryptoMeta, { prf: await Vault.enrollFaceID(currentDEK) }); }
        catch (e) { if (e && e.code === 'NOPRF') cryptoMeta = Object.assign({}, cryptoMeta, { prfUnsupported: true }); else toast('Face ID skipped'); }
        await DB.setCryptoMeta(cryptoMeta);
      }
    }
    await DB.setOpenKey(null); lockOpen = false;
    renderSettings(); toast('App lock on 🔐');
  }
  let lockBusy = false;
  async function toggleLock() {
    if (lockBusy) return; lockBusy = true; $('#lock-toggle').disabled = true;
    try {
      if (!DB.isEncrypted()) await encryptSetup();     // no passcode yet: set one (twice), optional Face ID, encrypt
      else if (lockOpen) await lockOnAgain();
      else await lockOff();
    } catch (e) { dialog({ title: 'Error', msg: String(e && e.message || e) }); }
    finally { lockBusy = false; $('#lock-toggle').disabled = false; renderSettings(); }
  }
  function renderSecurity() {
    const enc = DB.isEncrypted(), on = enc && !lockOpen;
    const t = $('#lock-toggle'); t.setAttribute('aria-checked', on ? 'true' : 'false');
    $('#lock-sub').textContent = on ? (hasMaster() ? 'On · Face ID or master password to open' : 'On · Face ID to open') : (enc ? 'Off · master password needed to change this' : 'Off');
    $('#lock-off-warn').hidden = !(enc && lockOpen);
    $('#sec-on').hidden = !enc; $('#btn-lock-now').hidden = !on;
    $('#sec-enc').textContent = on ? 'On · AES-256' : 'Data encrypted · key kept on this phone';
    if (enc) $('#sec-face').textContent = cryptoMeta && cryptoMeta.prf ? 'On ✓' : (cryptoMeta && cryptoMeta.prfUnsupported ? 'Not supported' : 'Off');
    $('#master-sub').textContent = hasMaster() ? 'Set ✓' : (enc ? 'Not set ⚠️' : 'Not set'); $('#master-act').textContent = hasMaster() ? 'Change ›' : 'Create ›';
    $('#btn-change-pass').classList.toggle('unset', !hasMaster());
    $('#btn-change-pass .ml-t').textContent = hasMaster() ? 'Change master password' : 'Create master password';
    $('#btn-face-enroll .row-l').textContent = cryptoMeta && cryptoMeta.prf ? 'Set up Face ID again' : 'Set up Face ID';
    $('#sec-note').textContent = on ? 'Data and photos are encrypted with AES-256-GCM. The key is only in memory while unlocked; the app locks after 60 s in the background. Forgetting the master password and losing Face ID = data unrecoverable.' + (hasMaster() ? '' : ' ⚠️ No master password yet: create one so you can turn the lock off and restore backups.')
      : enc ? 'Turning the lock off or on needs your master password (Face ID is not enough).'
      : 'Turn on to set a passcode (and optionally Face ID). Your data and photos are then encrypted on this phone.';
  }
  function bindSecurity() {
    $('#lock-toggle').addEventListener('click', toggleLock);
    $('#btn-lock-now').addEventListener('click', lockNow);
    $('#btn-change-pass').addEventListener('click', () => changePasscode().catch(e => dialog({ title: 'Error', msg: String(e && e.message || e) })));
    $('#btn-face-enroll').addEventListener('click', () => reenrollFace().catch(e => dialog({ title: 'Error', msg: String(e && e.message || e) })));
    $('#lock-face').addEventListener('click', () => tryFaceUnlock(false));
    $('#lock-usepass').addEventListener('click', () => { $('#lock-passform').hidden = false; $('#lock-usepass').hidden = true; $('#lock-pass').focus(); });
    $('#lock-passform').addEventListener('submit', passUnlock);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { hiddenAt = Date.now(); return; }
      if (DB.isEncrypted() && !lockOpen && DB.isUnlocked() && hiddenAt && Date.now() - hiddenAt > 60000) lockNow();
      hiddenAt = 0;
    });
  }

  // ---------- v1.7.0 Google Drive auto-backup ----------
  // One encrypted file (my-expenses-backup.json) in your Drive, overwritten ~5 s after every change.
  // kv 'drive' (encrypted like your data when the vault is on): { fileId, key: {raw, salt, iter}, mode: 'app'|'own', lastAt, lastStatus, lastError }
  const DRIVE_DEBOUNCE = 5000;
  const DRIVE_IGNORE_KV = new Set(['drive', 'crypto', 'dekOpen', 'hintDismissed', 'lastBackup']);
  let driveCfg = null, driveTimer = 0, driveBusy = false, driveDirty = false, driveEpoch = 0, driveNeedsAuth = false, driveRetry = 0, driveState = '';
  function driveChange(info) {
    if (!info) return false;
    for (const st of info.stores) {
      if (st !== 'kv') return true;
      for (const k of info.keys) if (!DRIVE_IGNORE_KV.has(k)) return true;
    }
    return false;
  }
  DB.onWrite(info => { if (driveCfg && driveChange(info)) scheduleDrive(); });
  function scheduleDrive(delay) {
    driveDirty = true;
    clearTimeout(driveTimer); driveTimer = setTimeout(() => runDriveBackup().catch(() => {}), delay == null ? DRIVE_DEBOUNCE : delay);
  }
  async function saveDriveCfg(patch) {
    if (!driveCfg) return;
    driveCfg = Object.assign({}, driveCfg, patch);
    try { await DB.setKV('drive', driveCfg); } catch (_) {}
  }
  async function runDriveBackup() {
    clearTimeout(driveTimer);
    if (!driveCfg || !DB.isUnlocked()) return;               // locked: wait until unlocked (driveDirty stays set)
    if (driveBusy) { driveDirty = true; return; }             // a newer change will be sent after this upload
    driveBusy = true; driveDirty = false; const epoch = driveEpoch;
    driveState = 'uploading'; renderDrive();
    try {
      const data = await buildBackup();
      if (epoch !== driveEpoch || !driveCfg) throw Object.assign(new Error('locked'), { code: 'ABORT' }); // locked/erased mid-way: never upload a half-cleared state
      const file = await Vault.encryptBackupWithKey(driveCfg.key, JSON.stringify(Object.assign(data, { source: 'drive-auto' })));
      const r = await Drive.save(driveCfg.fileId, JSON.stringify(file));
      driveNeedsAuth = false; driveRetry = 0; driveState = '';
      await saveDriveCfg({ fileId: r.id, lastAt: Date.now(), lastStatus: r.created && driveCfg.fileId ? 'recreated' : 'ok', lastError: '' });
    } catch (e) {
      if (e.code === 'ABORT') { driveDirty = true; driveState = ''; }
      else {
        driveDirty = true; driveState = '';
        if (e.code === 'RECONNECT' || e.code === 'AUTH') driveNeedsAuth = true;
        else { driveRetry = Math.min(driveRetry + 1, 6); scheduleDrive(Math.min(30000 * 2 ** (driveRetry - 1), 15 * 60000)); } // offline etc.: retry with back-off
        await saveDriveCfg({ lastStatus: driveNeedsAuth ? 'reconnect' : (e.code === 'OFFLINE' ? 'offline' : 'error'), lastError: String(e.message || e) });
      }
    } finally {
      driveBusy = false; renderDrive();
      if (driveDirty && driveCfg && !driveNeedsAuth && DB.isUnlocked() && !driveRetry) scheduleDrive();
    }
  }
  function renderDrive() {
    const on = !!driveCfg, el = $('#drive-toggle'); if (!el) return;
    el.setAttribute('aria-checked', on ? 'true' : 'false');
    $('#drive-sub').textContent = on ? (driveCfg.mode === 'app' ? 'On · encrypted with your app passcode' : 'On · encrypted with your backup passcode') : 'Off';
    $$('.drive-on-row').forEach(e => { e.hidden = !on; });
    let st = '—', cls = '';
    if (on) {
      const s = driveCfg.lastStatus;
      if (driveState === 'uploading') st = 'Uploading…';
      else if (driveNeedsAuth || s === 'reconnect') { st = 'Needs reconnect ⚠️'; cls = 'warn'; }
      else if (s === 'offline') { st = 'Offline · will retry'; cls = 'warn'; }
      else if (s === 'error') { st = 'Failed · will retry ⚠️'; cls = 'warn'; }
      else if (driveCfg.lastAt) st = '✓ ' + fullStamp(driveCfg.lastAt);
      else st = 'Waiting…';
      if (driveCfg.lastAt && st.indexOf('✓') !== 0) st += ' · last OK ' + fullStamp(driveCfg.lastAt);
    }
    $('#drive-last').textContent = st; $('#drive-last').className = 'row-r ' + cls;
    $('#btn-drive-reconnect').hidden = !(on && (driveNeedsAuth || (driveCfg.lastStatus === 'reconnect')));
    $('#drive-err').hidden = !(on && driveCfg.lastError && driveCfg.lastStatus !== 'ok' && driveCfg.lastStatus !== 'recreated');
    $('#drive-err').textContent = on ? (driveCfg.lastError || '') : '';
  }
  // Opens Google's window. Call straight from a tap.
  function driveSignIn() { return Drive.signIn(true); }
  async function driveAskConnect(title, msg) {
    if (!Drive.configured()) { await dialog({ title: 'Google Drive not set up yet', msg: 'This copy of the app has no Google Client ID yet. Follow DRIVE-SETUP.md (about 10 minutes), put the ID into drive.js and deploy again.' }); return null; }
    Drive.preload(); // load Google's script while you read, so the next tap opens the window directly
    let p = null;
    const go = await dialog({ title, msg, buttons: [{ label: 'Continue with Google', bold: true, value: () => { p = driveSignIn(); p.catch(() => {}); return true; } }, { label: 'Cancel', value: false }] });
    if (!go) return null;
    try { await p; return true; }
    catch (e) {
      if (e.code === 'OFFLINE') { await dialog({ title: 'Can’t reach Google', msg: 'Check your internet connection and try again.' }); return null; }
      await dialog({ title: 'Google sign-in didn’t finish', msg: String(e.message || e) + '\nNothing was changed.' }); return null;
    }
  }
  async function driveSetup() {
    if (!Drive.configured()) { await driveAskConnect(); return; } // explains the missing Client ID before asking for anything
    // 1) passcode for the backup file
    let key, mode;
    if (DB.isEncrypted() && !lockOpen) {
      const p = await passDialog({ title: 'Drive backup passcode', msg: 'Your Drive backup is encrypted with your app passcode. Enter it to continue. You need it to restore on a new phone.', ok: 'Continue' });
      if (!p) return;
      try { await Vault.unwrapWithPasscode(cryptoMeta.passcode, p); } catch (_) { await dialog({ title: 'Wrong passcode · รหัสไม่ถูกต้อง', msg: 'Drive backup was not turned on.' }); return; }
      toast('Preparing encryption…'); key = await Vault.deriveBackupKey(p); mode = 'app';
    } else {
      const p = await passDialog({ title: 'Set a backup passcode', msg: 'App lock is off, so the Drive backup gets its own passcode. Google only stores the encrypted file.\n⚠️ Without this passcode the backup cannot be restored by anyone.', confirm: true, ok: 'Continue' });
      if (!p) return;
      toast('Preparing encryption…'); key = await Vault.deriveBackupKey(p); mode = 'own';
    }
    // 2) Google sign-in (drive.file: the app only sees the files it created)
    if (!(await driveAskConnect('Connect Google Drive', 'Sign in with Google and allow My Money to create its own backup file. It can’t see your other Drive files.'))) return;
    // 3) existing backup from another install?
    let existing = null;
    try { existing = await Drive.findFile(); } catch (e) { await dialog({ title: 'Drive error', msg: String(e.message || e) }); return; }
    if (existing) {
      const a = await dialog({ title: 'A backup is already in your Drive', msg: `Saved ${existing.modifiedTime ? fullStamp(Date.parse(existing.modifiedTime)) : ''}.\n\nRestore it to this phone, or replace it with this phone’s data from now on?`,
        buttons: [{ label: 'Restore it to this phone', value: 'restore', bold: true }, { label: 'Replace it with this phone’s data', value: 'overwrite', danger: true }, { label: 'Cancel', value: null }] });
      if (!a) return;
      if (a === 'restore') {
        driveCfg = { fileId: existing.id, key, mode, lastAt: 0, lastStatus: '', lastError: '', on: Date.now() };
        await DB.setKV('drive', driveCfg); renderDrive();
        await driveRestore(true); return;
      }
    }
    driveCfg = { fileId: existing ? existing.id : null, key, mode, lastAt: 0, lastStatus: '', lastError: '', on: Date.now() };
    await DB.setKV('drive', driveCfg); driveNeedsAuth = false; renderDrive();
    toast('Drive backup on ☁️'); await runDriveBackup();
  }
  async function driveTurnOff() {
    const ok = await confirmDlg('Turn off Drive backup?', 'Automatic backups stop. The last backup file stays in your Google Drive (delete it there if you want).', 'Turn off', true);
    if (!ok) return;
    clearTimeout(driveTimer); driveCfg = null; driveNeedsAuth = false; Drive.disconnect(); await DB.setKV('drive', null); renderDrive(); toast('Drive backup off');
  }
  async function driveReconnect() {
    if (!(await driveAskConnect('Reconnect Google Drive', 'Google needs you to sign in again so backups can continue.'))) return;
    driveNeedsAuth = false; await saveDriveCfg({ lastStatus: driveCfg.lastAt ? 'ok' : '', lastError: '' }); renderDrive(); await runDriveBackup();
  }
  async function driveRestore(afterSetup) {
    if (!Drive.hasToken() && !(await driveAskConnect('Restore from Google Drive', 'Sign in with Google to read your My Money backup.'))) return;
    let file = driveCfg && driveCfg.fileId ? { id: driveCfg.fileId } : null;
    try { if (!file) file = await Drive.findFile(); } catch (e) { await dialog({ title: 'Drive error', msg: String(e.message || e) }); return; }
    if (!file) { await dialog({ title: 'No backup in Drive', msg: 'There is no My Money backup in this Google account yet.' }); return; }
    let obj;
    try { toast('Downloading…'); obj = JSON.parse(await Drive.download(file.id)); }
    catch (e) {
      if (e.code === 'NOTFOUND' && driveCfg) { await saveDriveCfg({ fileId: null }); await dialog({ title: 'Backup not found', msg: 'The backup file was deleted from Drive. A new one will be made at the next change.' }); return; }
      await dialog({ title: 'Can’t download the backup', msg: String(e.message || e) }); return;
    }
    let text = null;
    if (obj && obj.encrypted && obj.format === 'enc1') {
      for (;;) {
        const p = await passDialog({ title: 'Backup passcode', msg: 'Enter the passcode this Drive backup was made with.', ok: 'Decrypt' }); if (!p) return;
        try { toast('Decrypting…'); text = await Vault.decryptBackup(obj, p); break; }
        catch (e) { if (e.code !== 'BADKEY') throw e; await dialog({ title: 'Wrong passcode · รหัสไม่ถูกต้อง', msg: 'That passcode doesn’t open this backup. Nothing was changed.' }); }
      }
    } else text = JSON.stringify(obj);
    let parsed; try { parsed = parseBackup(text); } catch (e) { await dialog({ title: 'Can’t restore', msg: e.message }); return; }
    const mlN = parsed.ml ? parsed.ml.items.length : 0, acN = parsed.ml ? parsed.ml.accounts.length : 0, mmN = parsed.mm ? parsed.mm.items.length : 0;
    const pics = (parsed.ml ? parsed.ml.items.reduce((s, i) => s + photoCount(i), 0) : 0) + (parsed.mm ? parsed.mm.items.reduce((s, i) => s + photoCount(i), 0) : 0);
    const when = parsed.exportedAt ? fullStamp(Date.parse(parsed.exportedAt)) : 'unknown date';
    const go = await dialog({ title: 'Replace with the Drive backup?', msg: `Backup from ${when}:\n• Main Money: ${acN} account${acN === 1 ? '' : 's'}, ${mlN} entr${mlN === 1 ? 'y' : 'ies'}\n• Money Mother: ${mmN} item${mmN === 1 ? '' : 's'}\n• ${pics} photo${pics === 1 ? '' : 's'}\n\nEverything on this phone is replaced by the backup.`,
      buttons: [{ label: 'Replace with backup', value: true, danger: true }, { label: 'Cancel', value: false }] });
    if (!go) return;
    await replaceAllWith(parsed, 'Restore from Drive');
    toast('Restored from Drive ✓');
    if (afterSetup && driveCfg) await saveDriveCfg({ lastAt: Date.now(), lastStatus: 'ok' });
    renderDrive();
  }
  // Drive backups made with the app passcode follow a passcode change (the next upload uses the new one)
  async function driveFollowPasscode(p) {
    if (!driveCfg || driveCfg.mode !== 'app') return;
    await saveDriveCfg({ key: await Vault.deriveBackupKey(p) }); scheduleDrive(1000);
  }

  // ---------- v1.7.1 history screen ----------
  let histKey = 'total';
  function openHistory(key) {
    if (!hist) return;
    histKey = key || 'total'; renderHistory(); showSheetEl($('#histsheet'));
  }
  function closeHistory() { hideSheetEl($('#histsheet')); }
  function histTitle(k) { return k === 'pending' ? 'Pending history · ประวัติยอดรอรับ' : k === 'salary' ? 'Salary history · ประวัติเงินเดือน' : 'Balance history · ประวัติยอดเงิน'; }
  function histChartSVG(pts, key) {
    if (!pts.length) return '<div class="histempty">No history yet</div>';
    const W = 340, H = 150, P = { l: 6, r: 6, t: 14, b: 22 };
    const t0 = pts[0].ts, t1 = Math.max(Date.now(), pts[pts.length - 1].ts), span = Math.max(1, t1 - t0);
    let lo = Math.min(...pts.map(p => p.v)), hi = Math.max(...pts.map(p => p.v)); if (lo === hi) { lo -= 100; hi += 100; }
    const x = t => P.l + (W - P.l - P.r) * (t - t0) / span, y = v => P.t + (H - P.t - P.b) * (1 - (v - lo) / (hi - lo));
    let d = ''; pts.forEach((p, i) => { d += (i ? `H${x(p.ts).toFixed(1)}V${y(p.v).toFixed(1)}` : `M${x(p.ts).toFixed(1)} ${y(p.v).toFixed(1)}`); });
    d += `H${x(t1).toFixed(1)}`;
    const dots = pts.length <= 60 ? pts.map(p => `<circle cx="${x(p.ts).toFixed(1)}" cy="${y(p.v).toFixed(1)}" r="2.6"/>`).join('') : '';
    const fd = ts => new Date(ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(key)} over time"><path class="hc-line" d="${d}"/><g class="hc-dot">${dots}</g>
      <text x="${P.l}" y="10" class="hc-t">${esc(mlm(hi))}</text><text x="${P.l}" y="${H - P.b + 2 - 4}" class="hc-t">${esc(mlm(lo))}</text>
      <text x="${P.l}" y="${H - 6}" class="hc-t">${esc(fd(t0))}</text><text x="${W - P.r}" y="${H - 6}" class="hc-t" text-anchor="end">${esc(fd(t1))}</text></svg>`;
  }
  function renderHistory() {
    if (!hist) return;
    const sel = $('#hist-filter');
    const known = new Map(); for (const r of hist) if (r.kind === 'acct') known.set(r.acct, r.name);
    for (const a of state.ml.accounts) known.set(a.id, a.name);
    const opts = [['total', 'Total · รวม (accounts + pending)'], ['bank', 'All accounts · ทุกบัญชี'], ...[...known].map(([id, n]) => [id, '🏦 ' + n]), ['pending', '⏳ Pending · รอรับ'], ['salary', '💰 Salary · เงินเดือน']];
    if (!opts.some(o => o[0] === histKey)) histKey = 'total';
    sel.innerHTML = opts.map(([v, l]) => `<option value="${esc(v)}"${v === histKey ? ' selected' : ''}>${esc(l)}</option>`).join('');
    $('#hist-title').textContent = histTitle(histKey);
    const pts = L.histSeries(hist, histKey);
    const now = pts.length ? pts[pts.length - 1].v : 0;
    $('#hist-now').innerHTML = `<span>${histKey === 'pending' ? 'Pending now' : histKey === 'total' ? 'Total now' : histKey === 'bank' ? 'Accounts now' : 'Balance now'}</span><b>${esc(mlm(now))}</b>`;
    $('#hist-pend').hidden = histKey !== 'pending';
    $('#hist-pend').textContent = 'Pending updated · อัปเดตรอรับ ' + stampText(lastPendingTs());
    $('#hist-chart').innerHTML = histChartSVG(pts, histKey);
    const rows = hist.filter(r => histKey === 'total' ? true : histKey === 'bank' ? r.kind === 'acct' : histKey === 'pending' ? r.kind === 'pending' : histKey === 'salary' ? r.kind === 'salary' : r.acct === histKey).slice().reverse();
    let html = '', day = '';
    const today = L.dayKey(Date.now()), yest = L.dayKey(Date.now() - 864e5);
    for (const r of rows.slice(0, 500)) {
      const k = L.dayKey(r.ts);
      if (k !== day) { day = k; html += `<div class="hday">${k === today ? 'Today · วันนี้' : k === yest ? 'Yesterday · เมื่อวาน' : esc(new Date(r.ts).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }))}</div>`; }
      const ch = r.change || 0, cls = ch > 0 ? 'up' : ch < 0 ? 'down' : '';
      const tm = new Date(r.ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
      const fromTo = r.old === null ? 'start ' + mlm(r.new || 0) : r.new === null ? mlm(r.old) + ' → removed' : mlm(r.old) + ' → ' + mlm(r.new);
      html += `<div class="hrow" data-hid="${esc(r.id)}"><div class="hl"><b>${r.kind === 'pending' ? '⏳ ' : r.kind === 'salary' ? '💰 ' : '🏦 '}${esc(r.name)}</b><small>${esc(r.cause || '')} · ${esc(tm)}</small></div>
        <div class="hr"><span class="hch ${cls}">${r.old === null ? '' : (ch > 0 ? '+' : ch < 0 ? '−' : '±') + esc(mlm(Math.abs(ch)))}</span><small>${esc(fromTo)}</small></div></div>`;
    }
    $('#hist-list').innerHTML = html || '<div class="histempty">No changes yet</div>';
  }

  // ---------- v1.7.1 move an entry between Main Money and Money Mother ----------
  function renderSalaryBox() {
    const c = salaryCfg || L.normSalary(null, now()), on = c.on !== false;
    const tgl = $('#ml-sal-toggle'); tgl.setAttribute('aria-checked', on ? 'true' : 'false');
    $('#ml-sal-sub').textContent = on ? 'On · counted in Total' : 'Off · not in Total';
    $('#ml-sal-month').textContent = 'เดือน ' + L.salaryShort(c.month);
    const sel = $('#ml-sal-day');
    if (!sel.options.length) sel.innerHTML = Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join('');
    sel.value = String(c.day || 1);
    const rows = (c.months || []).slice().reverse();
    $('#ml-sal-hist').innerHTML = rows.length ? rows.map(m => `<div class="shrow"><span>${esc('เงินเดือน ' + L.salaryShort(m.month))}${m.on === false ? ' · off' : ''}</span><b>${esc(mlm(m.amount))}</b></div>`).join('') : '<div class="shrow muted">No months yet</div>';
  }
  async function toggleSalary() {
    if (!salaryCfg) return;
    const on = !(salaryCfg.on !== false);
    if (on && !(salaryCfg.amount > 0)) { await dialog({ title: 'Set a salary first', msg: 'Enter an amount greater than 0, then turn it on.' }); return; }
    cause(on ? 'Salary on · เปิดเงินเดือน' : 'Salary off · ปิดเงินเดือน');
    salaryCfg = L.normSalary(Object.assign({}, salaryCfg, { on }), now());
    await saveSalaryCfg(salaryCfg);
    const it = salaryItem(); if (it) { it.on = on; await putBookItem('ml', it); }
    haptic(); toast(on ? 'Salary on · added to Total' : 'Salary off · removed from Total');
    renderSalaryBox(); render();
  }
  async function unlinkItem() {
    if (!mlform || !mlform.linked || !mlform.editing) return;
    const it = linkedItem(); if (!it) return;
    const ok = await dialog({ title: 'Unlink from Money Mother? · ยกเลิกการเชื่อม', msg: `“${it.name}” becomes a normal entry with the current amount ${mlm(it.amount)}.\nIt will no longer change when Money Mother changes. No new linked entry is created.`,
      buttons: [{ label: 'Unlink', value: true, bold: true, danger: true }, { label: 'Cancel', value: false }] });
    if (!ok) return;
    const now = Date.now(), upd = Object.assign({}, it, { updated: now }); delete upd.link; delete upd.linkSynced; delete upd.converted;
    if (upd.amount <= 0) { await dialog({ title: 'Amount is ฿0', msg: 'A normal entry needs an amount above 0. Unlink when Money Mother has something owed, or keep it linked.' }); return; }
    linkOff = true; await DB.setKV('mmLinkOff', true);
    cause(`Unlinked: ${it.name}`); await putBookItem('ml', upd);
    closeMLSheet(); haptic(); toast('Unlinked · now a normal entry'); render();
  }
  async function relinkItem() {
    if (!mlform || !mlform.editing || linkedItem()) return;
    const it = findItem(mlform.editing.id); if (!it) return;
    const t = L.mmTotals(state.mm.items);
    const ok = await confirmDlg('Link to Money Mother? · เชื่อมกับเงินแม่', `“${it.name}” will always equal Mom owes · แม่ค้าง (now ${mlm(t.owed)}) and update by itself.`, 'Link');
    if (!ok) return;
    linkOff = false; await DB.setKV('mmLinkOff', false);
    await putBookItem('ml', Object.assign({}, it, { link: 'mm', updated: Date.now() }));
    closeMLSheet(); haptic(); toast('🔗 Linked to Money Mother'); render();
  }
  async function moveItem() {
    if (!mlform || !mlform.editing) return;
    if (isSalary(mlform.editing) && (mlform.book || 'ml') === 'ml') { await salaryCantMsg('moved'); return; }
    if (isLinked(mlform.editing) && (mlform.book || 'ml') === 'ml') { await linkCantMsg('moved'); return; }
    const it = findItem(mlform.editing.id) || mlform.editing, from = mlform.book || bookOf(it.id), to = from === 'mm' ? 'ml' : 'mm';
    const pics = photoCount(it);
    const toName = to === 'mm' ? 'Money Mother · เงินแม่' : 'Main Money · เงินหลัก';
    const st = to === 'mm' ? 'Owed · แม่ค้าง' : 'Pending · รอรับ';
    const bankNote = it.status === 'received' && it.addedToBank ? `\n\nIt was added to ${acctLabel(creditedAccount(it))} when ${from === 'mm' ? 'repaid' : 'received'}.` : '';
    const buttons = [{ label: `Move to ${to === 'mm' ? 'Money Mother' : 'Main Money'}`, value: 'move', bold: true }];
    if (bankNote) buttons.unshift({ label: `Move + subtract ${mlm(it.amount)} from ${acctLabel(creditedAccount(it))}`, value: 'move-sub', bold: true }), buttons[1].bold = false;
    buttons.push({ label: 'Cancel', value: null });
    const a = await dialog({ title: `Move to ${toName}?`, msg: `${it.name} · ${mlm(it.amount)}${it.date ? ' · ' + fmtDate(it.date) : ''}\nPhotos (${pics}), date, note and amount are kept. Status there: ${st}.${from === 'ml' ? '' : '\nMain Money entries don’t belong to an account, so no balance changes.'}${bankNote}`, buttons, stack: true });
    if (!a) return;
    const now = Date.now(), list = bookItems(to);
    const moved = Object.assign({}, it, {
      id: (to === 'mm' ? 'm-' : 'i-') + L.uid(), status: 'pending', receivedAt: null, addedToBank: false, groupId: null,
      order: list.length ? Math.max(...list.map(i => i.order || 0)) + 1 : 0, updated: now, movedFrom: from, movedAt: now,
      photo: it.photo || null, thumb: it.thumb || null, morePhotos: morePhotosOf(it).slice()
    });
    delete moved.addedToBankAcctId;
    if (to === 'mm' && !moved.date) moved.date = L.dayKey(it.created || now); // Mom items show the spend date
    if (to === 'mm') moved.tag = ''; // tags are a Main Money thing
    cause(to === 'mm' ? `Moved to Money Mother: ${it.name}` : `Moved from Money Mother: ${it.name}`);
    if (a === 'move-sub') await mlAdjustAccount(creditedAccount(it), -it.amount, now);
    await putBookItem(to, moved);          // write the new copy first: never lose the item if something stops halfway
    await deleteBookItem(from, it.id);
    closeMLSheet(); haptic(); toast(to === 'mm' ? 'Moved to Money Mother' : 'Moved to Main Money'); requestPersist();
    setView(to === 'mm' ? 'mother' : 'moneyleft');
  }
  function bindDrive() {
    $('#drive-toggle').addEventListener('click', async () => {
      const t = $('#drive-toggle'); if (t.disabled) return; t.disabled = true;
      try { if (driveCfg) await driveTurnOff(); else await driveSetup(); }
      catch (e) { dialog({ title: 'Drive error', msg: String(e && e.message || e) }); }
      finally { t.disabled = false; renderDrive(); }
    });
    $('#btn-drive-now').addEventListener('click', () => runDriveBackup().catch(() => {}));
    $('#btn-drive-reconnect').addEventListener('click', () => driveReconnect().catch(e => dialog({ title: 'Drive error', msg: String(e && e.message || e) })));
    $('#btn-drive-restore').addEventListener('click', () => driveRestore(false).catch(e => dialog({ title: 'Restore failed', msg: String(e && e.message || e) })));
    window.addEventListener('online', () => { if (driveCfg && driveDirty && !driveNeedsAuth) scheduleDrive(1000); });
    // iOS may close a home-screen app soon after it is hidden: send a pending change right away
    document.addEventListener('visibilitychange', () => { if (document.hidden && driveCfg && driveDirty && !driveBusy && !driveNeedsAuth) runDriveBackup().catch(() => {}); });
  }

  // ---------- storage persistence ----------
  async function requestPersist() {
    try {
      if (navigator.storage && navigator.storage.persist) {
        const already = navigator.storage.persisted ? await navigator.storage.persisted() : false;
        if (!already) await navigator.storage.persist();
      }
    } catch (_) {}
  }

  // ---------- events ----------
  function bind() {
    $('#tabbar').addEventListener('click', ev => { const t = ev.target.closest('.tab'); if (t) setView(t.dataset.view); });
    $('#fab').addEventListener('click', () => openAddChooser(state.view === 'mother' ? 'mm' : 'ml'));
    $('#btn-search-toggle').addEventListener('click', () => {
      const w = $('#searchwrap'); w.hidden = !w.hidden;
      if (!w.hidden) $('#search').focus(); else if (state.filter.query) { state.filter.query = ''; $('#search').value = ''; renderHome(); }
    });
    let st; $('#search').addEventListener('input', ev => { clearTimeout(st); st = setTimeout(() => { state.filter.query = ev.target.value; state.listLimit = 200; renderHome(); }, 120); });
    $('#month-chips').addEventListener('click', ev => { const c = ev.target.closest('[data-month]'); if (!c) return; state.filter.month = c.dataset.month; state.listLimit = 200; renderHome(); });
    $('#cat-chips').addEventListener('click', ev => { const c = ev.target.closest('[data-cat]'); if (!c) return; state.filter.category = c.dataset.cat; state.listLimit = 200; renderHome(); });
    $('#view-home').addEventListener('click', ev => {
      if (ev.target.closest('#clear-filters')) { state.filter = { month: 'all', category: 'all', query: '' }; $('#search').value = ''; $('#searchwrap').hidden = true; renderHome(); return; }
      if (ev.target.closest('#show-more')) { state.listLimit += 200; renderHome(); return; }
      const it = ev.target.closest('.item'); if (!it) return;
      const e = state.entries.find(x => x.id === it.dataset.id); if (e) openSheet(e);
    });
    // summary
    $('#sum-prev').addEventListener('click', () => { state.sumMonth = L.addMonths(state.sumMonth, -1); renderSummary(); });
    $('#sum-next').addEventListener('click', () => { if (state.sumMonth < L.monthKey(Date.now())) { state.sumMonth = L.addMonths(state.sumMonth, 1); renderSummary(); } });
    $('#catlist').addEventListener('click', ev => { const r = ev.target.closest('[data-cat]'); if (!r) return; state.filter = { month: state.sumMonth, category: r.dataset.cat, query: '' }; setView('moneyleft'); });
    // sheet
    $('#sheet-cancel').addEventListener('click', closeSheet);
    $('#scrim').addEventListener('click', () => { if (wiForm) closeWhatIfForm(); else if (acform) closeAcctSheet(); else if (mlform) closeMLSheet(); else if (!$('#histsheet').hidden) closeHistory(); else if (!$('#settlesheet').hidden) closeSettle(); else if (!$('#pendsheet').hidden) closePending(); else if (!$('#addsheet').hidden) closeAddChooser(); else closeSheet(); });
    $('#sheet-save').addEventListener('click', saveForm);
    $('#form').addEventListener('submit', ev => { ev.preventDefault(); saveForm(); });
    $('#f-amount').addEventListener('input', ev => {
      let v = ev.target.value.replace(/,/g, '').replace(/[^\d.]/g, '');
      const i = v.indexOf('.'); if (i >= 0) v = v.slice(0, i + 1) + v.slice(i + 1).replace(/\./g, '').slice(0, 2);
      if (v !== ev.target.value) ev.target.value = v;
      $('#f-err').hidden = true;
    });
    $('#f-amount').addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); ev.target.blur(); } });
    $('#seg-type').addEventListener('click', ev => { const b = ev.target.closest('[data-type]'); if (b && form) { setType(b.dataset.type); haptic(); } });
    $('#f-cats').addEventListener('click', async ev => {
      if (!form) return;
      if (ev.target.closest('#f-newcat')) { const c = await addCategoryDialog(form.type); if (c && form) { if (c.type !== form.type) setType(c.type === 'income' ? 'income' : 'expense'); form.category = c.id; renderCatGrid(); } return; }
      const b = ev.target.closest('[data-cat]'); if (!b) return;
      form.category = b.dataset.cat; renderCatGrid(); haptic();
    });
    $('#f-now').addEventListener('click', () => { const li = L.toLocalInputs(Date.now()); $('#f-date').value = li.date; $('#f-time').value = li.time; });
    $('#f-photo').addEventListener('change', async ev => {
      const f = ev.target.files && ev.target.files[0]; ev.target.value = '';
      if (!f || !form) return;
      const add = $('#photo-add span'); const old = add.textContent; add.textContent = 'Processing…';
      try { const p = await processPhoto(f); if (form) { form.photo = p.photo; form.thumb = p.thumb; renderPhoto(); toast('Photo attached · ' + fmtBytes(p.photo.size)); } }
      catch (e) { dialog({ title: 'Photo problem', msg: (e && e.message) || 'Could not use that photo.' }); }
      finally { add.textContent = old; }
    });
    $('#photo-remove').addEventListener('click', () => { if (form) { form.photo = null; form.thumb = null; renderPhoto(); } });
    $('#photo-view').addEventListener('click', () => { if (form && form.photo) openViewer(form.photo); });
    $('#photo-img').addEventListener('click', () => { if (form && form.photo) openViewer(form.photo); });
    $('#f-delete').addEventListener('click', deleteCurrent);
    $('#viewer').addEventListener('click', closeViewer);
    document.addEventListener('keydown', ev => {
      if (ev.key !== 'Escape') return;
      if (!$('#peek').hidden) closePeek(); else if (!$('#viewer').hidden) closeViewer(); else if (!$('#dlg').hidden) return; else if (mlform) closeMLSheet(); else if (form) closeSheet();
    });
    // settings
    $('#set-start').addEventListener('change', async ev => {
      const raw = ev.target.value.trim(); const v = raw === '' ? 0 : L.toCents(raw);
      if (!isFinite(v)) { toast('Invalid amount'); renderSettings(); return; }
      state.settings.start = v; await DB.setKV('start', v); toast('Starting balance saved'); renderSettings();
    });
    $('#set-symbol').addEventListener('change', async ev => {
      const v = ev.target.value.trim() || '฿'; state.settings.symbol = v; await DB.setKV('symbol', v); toast('Saved'); renderSettings();
    });
    $('#btn-add-cat').addEventListener('click', async () => { await addCategoryDialog('expense'); renderSettings(); });
    $('#custom-cats').addEventListener('click', ev => { const b = ev.target.closest('[data-delcat]'); if (b) deleteCategory(b.dataset.delcat); });
    $('#btn-export').addEventListener('click', () => exportBackup(null).catch(e => dialog({ title: 'Export failed', msg: String(e && e.message || e) })));
    $('#import-file').addEventListener('change', ev => { const f = ev.target.files && ev.target.files[0]; ev.target.value = ''; if (f) importBackup(f).catch(e => dialog({ title: 'Restore failed', msg: String(e && e.message || e) })); });
    $('#btn-wipe').addEventListener('click', async () => {
      if (!(await confirmDlg('Erase all data?', 'Your bank balance, entries, photos, snapshots and settings on this device will be deleted. Export a backup first if you might need it.', 'Erase', true))) return;
      if (!(await confirmDlg('Are you sure?', 'This cannot be undone.', 'Erase everything', true))) return;
      driveEpoch++; clearTimeout(driveTimer); driveCfg = null; driveDirty = false; driveNeedsAuth = false; Drive.disconnect();
      hist = null; histBase = null; histCause = null;
      await DB.clearAll(); cryptoMeta = null; currentDEK = null; lockOpen = false; thumbURLs.forEach(v => revokeLater(v.url)); thumbURLs.clear();
      await loadAll(); state.filter = { month: 'all', category: 'all', query: '' }; toast('All data erased'); render();
    });
    // install hint
    $('#installhint-x').addEventListener('click', () => { $('#installhint').hidden = true; DB.setKV('hintDismissed', true); });
    enableSheetDrag($('#sheet'), closeSheet);
    bindWhatIf();
    enableSheetDrag($('#mlsheet'), closeMLSheet);
    bindMoneyLeft();
    // refresh "Today"/"This month" labels when returning to the app
    document.addEventListener('visibilitychange', () => { if (!document.hidden && DB.isUnlocked()) render(); });
  }

  async function maybeShowInstallHint() {
    const ua = navigator.userAgent;
    const iOS = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
    const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
    if (iOS && !standalone && !(await DB.getKV('hintDismissed', false))) $('#installhint').hidden = false;
  }

  let reloadingForUpdate = false;
  // index.html / export.js / app.js must be the same version; if a stale cache mixed them, self-heal once
  async function checkVersions() {
    const meta = document.querySelector('meta[name="app-version"]'), v = meta && meta.content;
    const ev = window.Report && window.Report.VERSION;
    if (v === APP_VERSION && ev === APP_VERSION) return true;
    console.warn('version mismatch', v, APP_VERSION, ev);
    if (sessionStorage.getItem('my-expenses-vfix') !== APP_VERSION && 'serviceWorker' in navigator) {
      sessionStorage.setItem('my-expenses-vfix', APP_VERSION);
      try { for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister(); for (const k of await caches.keys()) await caches.delete(k); } catch (_) {}
      reloadingForUpdate = true; location.reload(); return false; // app files only; your data (IndexedDB) is untouched
    }
    toast('App files are out of sync. Close the app completely and reopen it.');
    return true;
  }
  async function init() {
    if (!(await checkVersions())) return;
    bind(); bindSecurity(); bindDrive();
    try { cryptoMeta = await DB.loadCryptoMeta(); } catch (e) { console.error(e); }
    let openKey = null;
    if (cryptoMeta) { try { const raw = await DB.getOpenKey(); if (raw) openKey = await Vault.importRawKey(raw); } catch (e) { console.error(e); openKey = null; } }
    if (cryptoMeta && openKey) { // App lock is off: open straight away with the stored key
      lockOpen = true;
      try { await unlockWith(openKey); } catch (e) { console.error(e); lockOpen = false; currentDEK = null; DB.setKey(null); showLock(true); }
    } else if (cryptoMeta) { showLock(true); }
    else try { await loadAll(); }
    catch (e) { console.error(e); await dialog({ title: 'Storage unavailable', msg: 'This browser blocked local storage (Private Browsing?). Open the app normally in Safari to save entries.\n\n' + (e && e.message || e) }); }
    if (!cryptoMeta) { render(); processPendingSMS(); }
    requestPersist();
    maybeShowInstallHint().catch(() => {});
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      const hadController = !!navigator.serviceWorker.controller;
      navigator.serviceWorker.register('sw.js').then(reg => {
        // home-screen apps resume without navigating, so ask for updates when the app comes back
        document.addEventListener('visibilitychange', () => { if (!document.hidden && reg) reg.update().catch(() => {}); });
      }).catch(e => console.warn('SW registration failed', e));
      // a new version took over: reload so every file is from the same version (wait if a sheet/dialog is open)
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!hadController || reloadingForUpdate) return;
        const busy = () => !$('#dlg').hidden || $$('.sheet.show').length;
        const go = () => { reloadingForUpdate = true; location.reload(); };
        if (!busy()) go(); else { toast('Update installed · it applies when you close this'); document.addEventListener('visibilitychange', () => { if (document.hidden) go(); }, { once: true }); }
      });
    }
  }

  // exposed for automated tests only
  window.__app = { syncLink, get linkOff() { return linkOff; }, get salary() { return salaryCfg; }, get salaryItem() { return salaryItem(); }, setNow: ts => { clockNow = ts || null; }, setSalary: async f => { salaryCfg = L.normSalary(Object.assign({}, salaryCfg, f || {}), now()); await saveSalaryCfg(salaryCfg); render(); }, get hist() { return hist; }, openHistory, get driveCfg() { return driveCfg; }, runDriveBackup, get lastExport() { return lastExport; }, exportReport, openSettle, openPending, openAddChooser, startSelect, endSelect, get sel() { return sel; }, fillFromReceipt, runOcrIntoForm, get settle() { return settle; }, state, processPhoto, parseBackup, buildBackup, importBackup, render, mlCurrentText, lockNow, DB: () => DB, get stamps() { return stamps; }, reconcileStamps };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
