/* Pure logic helpers (no DOM). Shared by the app and by node tests. */
(function (root) {
  'use strict';

  const EXPENSE_CATS = [
    { id: 'food', name: 'Food', icon: '🍜', color: '#FF9F0A' },
    { id: 'transport', name: 'Transport', icon: '🚕', color: '#0A84FF' },
    { id: 'shopping', name: 'Shopping', icon: '🛍️', color: '#FF375F' },
    { id: 'bills', name: 'Bills', icon: '💡', color: '#FFD60A' },
    { id: 'health', name: 'Health', icon: '💊', color: '#30D158' },
    { id: 'entertainment', name: 'Entertainment', icon: '🎬', color: '#BF5AF2' },
    { id: 'work', name: 'Work', icon: '💼', color: '#64D2FF' },
    { id: 'other', name: 'Other', icon: '📦', color: '#8E8E93' }
  ];
  const INCOME_CATS = [
    { id: 'salary', name: 'Salary', icon: '💰', color: '#30D158' },
    { id: 'topup', name: 'Top-up', icon: '➕', color: '#34C759' },
    { id: 'transfer', name: 'Transfer in', icon: '🔁', color: '#5AC8FA' },
    { id: 'refund', name: 'Refund', icon: '↩️', color: '#66D4CF' },
    { id: 'other-in', name: 'Other income', icon: '✨', color: '#A2845E' }
  ];
  const PALETTE = ['#FF6B6B', '#4ECDC4', '#FFA94D', '#845EF7', '#20C997', '#F06595', '#339AF0', '#94D82D', '#FCC419', '#22B8CF'];

  function allCategories(custom) {
    const c = (custom || []).map(x => Object.assign({ custom: true }, x));
    return {
      expense: EXPENSE_CATS.concat(c.filter(x => x.type !== 'income')),
      income: INCOME_CATS.concat(c.filter(x => x.type === 'income'))
    };
  }
  function findCategory(id, custom) {
    const all = allCategories(custom);
    return all.expense.concat(all.income).find(c => c.id === id) ||
      { id: id, name: id ? String(id) : 'Other', icon: '📦', color: '#8E8E93' };
  }

  // Money is stored as integer satang (1/100) to avoid float drift.
  function toCents(v) {
    if (typeof v === 'number') return Math.round(v * 100);
    const s = String(v == null ? '' : v).replace(/[,\s฿]/g, '');
    if (!/^-?\d*(\.\d*)?$/.test(s) || s === '' || s === '.' || s === '-') return NaN;
    return Math.round(parseFloat(s) * 100);
  }
  function fmtMoney(cents, symbol, opts) {
    symbol = symbol == null ? '฿' : symbol;
    opts = opts || {};
    const neg = cents < 0;
    const abs = Math.abs(cents) / 100;
    const dec = (opts.compact && abs >= 1000) || (opts.auto && Math.abs(cents) % 100 === 0) ? 0 : 2;
    const s = abs.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
    const sign = opts.sign ? (neg ? '−' : '+') : (neg ? '−' : '');
    return sign + symbol + s;
  }

  function pad(n) { return String(n).padStart(2, '0'); }
  function dayKey(ts) { const d = new Date(ts); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function monthKey(ts) { const d = new Date(ts); return d.getFullYear() + '-' + pad(d.getMonth() + 1); }
  function monthLabel(key, short) {
    const [y, m] = key.split('-').map(Number);
    return new Date(y, m - 1, 1).toLocaleDateString('en-GB', { month: short ? 'short' : 'long', year: 'numeric' });
  }
  function addMonths(key, n) {
    const [y, m] = key.split('-').map(Number);
    const d = new Date(y, m - 1 + n, 1);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1);
  }
  function daysInMonth(key) { const [y, m] = key.split('-').map(Number); return new Date(y, m, 0).getDate(); }
  function dayLabel(key, now) {
    now = now || Date.now();
    const today = dayKey(now);
    const y = new Date(now); y.setDate(y.getDate() - 1);
    if (key === today) return 'Today';
    if (key === dayKey(y.getTime())) return 'Yesterday';
    const [yy, mm, dd] = key.split('-').map(Number);
    const d = new Date(yy, mm - 1, dd);
    const sameYear = yy === new Date(now).getFullYear();
    return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: sameYear ? undefined : 'numeric' });
  }
  // "YYYY-MM-DD" + "HH:MM" (local) <-> timestamp
  function toLocalInputs(ts) { const d = new Date(ts); return { date: dayKey(ts), time: pad(d.getHours()) + ':' + pad(d.getMinutes()) }; }
  function fromLocalInputs(date, time) {
    const [y, m, d] = String(date).split('-').map(Number);
    const [hh, mi] = String(time || '00:00').split(':').map(Number);
    const dt = new Date(y, (m || 1) - 1, d || 1, hh || 0, mi || 0, 0, 0);
    return dt.getTime();
  }

  function totals(entries, startingCents) {
    let spent = 0, added = 0;
    for (const e of entries) { if (e.type === 'income') added += e.amount; else spent += e.amount; }
    return { spent, added, balance: (startingCents || 0) + added - spent };
  }

  function filterEntries(entries, f, custom) {
    f = f || {};
    const q = (f.query || '').trim().toLowerCase();
    return entries.filter(e => {
      if (f.month && f.month !== 'all' && monthKey(e.ts) !== f.month) return false;
      if (f.category && f.category !== 'all' && e.category !== f.category) return false;
      if (f.type && f.type !== 'all' && e.type !== f.type) return false;
      if (q) {
        const cat = findCategory(e.category, custom).name.toLowerCase();
        const hay = ((e.note || '') + ' ' + cat + ' ' + (e.amount / 100).toFixed(2)).toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function sortNewest(entries) { return entries.slice().sort((a, b) => b.ts - a.ts || (b.created || 0) - (a.created || 0)); }

  function groupByDay(entries) {
    const groups = [];
    const map = new Map();
    for (const e of sortNewest(entries)) {
      const k = dayKey(e.ts);
      let g = map.get(k);
      if (!g) { g = { key: k, items: [], spent: 0, added: 0 }; map.set(k, g); groups.push(g); }
      g.items.push(e);
      if (e.type === 'income') g.added += e.amount; else g.spent += e.amount;
    }
    return groups;
  }

  function monthSummary(entries, month, custom) {
    const inMonth = entries.filter(e => monthKey(e.ts) === month);
    const byCat = new Map();
    let spent = 0, added = 0;
    const daily = new Array(daysInMonth(month)).fill(0);
    for (const e of inMonth) {
      if (e.type === 'income') { added += e.amount; continue; }
      spent += e.amount;
      byCat.set(e.category, (byCat.get(e.category) || 0) + e.amount);
      daily[new Date(e.ts).getDate() - 1] += e.amount;
    }
    const cats = [...byCat.entries()].map(([id, amt]) => {
      const c = findCategory(id, custom);
      return { id, name: c.name, icon: c.icon, color: c.color, amount: amt, pct: spent ? amt / spent : 0 };
    }).sort((a, b) => b.amount - a.amount);
    const count = inMonth.filter(e => e.type !== 'income').length;
    return { month, spent, added, net: added - spent, cats, daily, count };
  }

  function monthsWithData(entries, now) {
    const s = new Set(entries.map(e => monthKey(e.ts)));
    s.add(monthKey(now || Date.now()));
    return [...s].sort().reverse();
  }

  function validateEntry(e) {
    const errs = [];
    if (!e || typeof e !== 'object') return ['not an object'];
    if (e.type !== 'expense' && e.type !== 'income') errs.push('type');
    if (!Number.isInteger(e.amount) || e.amount <= 0) errs.push('amount');
    if (typeof e.ts !== 'number' || !isFinite(e.ts)) errs.push('ts');
    if (!e.id || typeof e.id !== 'string') errs.push('id');
    return errs;
  }

  function uid() {
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }
  function slug(name) {
    return 'c-' + String(name).toLowerCase().trim().replace(/[^a-z0-9\u0E00-\u0E7F]+/g, '-').replace(/^-|-$/g, '') + '-' + Math.random().toString(36).slice(2, 6);
  }

  // ---------- Money Left (เงินคงเหลือ) ----------
  // bank: cents; groups: [{id,name,order}]; items: [{id,groupId,name,amount,tag,note,status:'pending'|'received',order,created}]
  function sortGroups(groups) { return groups.slice().sort((a, b) => (a.order || 0) - (b.order || 0)); }
  function sortItems(items) { return items.slice().sort((a, b) => (a.order || 0) - (b.order || 0) || (a.created || 0) - (b.created || 0)); }
  // Flat list of entries. Old data had groups: flatten (group order, then item order), drop headers.
  function flattenML(groups, items) {
    const gs = sortGroups(groups || []); const rank = new Map(gs.map((g, i) => [g.id, i]));
    const r = it => (rank.has(it.groupId) ? rank.get(it.groupId) : gs.length);
    return (items || []).slice().sort((a, b) => r(a) - r(b) || (a.order || 0) - (b.order || 0) || (a.created || 0) - (b.created || 0))
      .map((it, i) => Object.assign({}, it, { groupId: null, order: i }));
  }
  // Accounts (v1.4.0): [{id,name,type:'bank'|'cash',balance,updated,order,created}]. `bank` args accept a number (old) or an accounts array.
  const MAIN_ACCOUNT_ID = 'acct-main';
  function sortAccounts(accts) { return (accts || []).slice().sort((a, b) => (a.order || 0) - (b.order || 0) || (a.created || 0) - (b.created || 0)); }
  function acctTotal(bank) { return Array.isArray(bank) ? bank.reduce((s, a) => s + (Number(a.balance) || 0), 0) : (bank || 0); }
  function legacyAccount(amount, updated) { return { id: MAIN_ACCOUNT_ID, name: 'เงินในธนาคาร', type: 'bank', balance: Number.isInteger(amount) ? amount : 0, updated: Number(updated) || null, order: 0, created: Number(updated) || 0 }; }
  function normAccounts(list) {
    const out = []; const seen = new Set();
    for (const r of Array.isArray(list) ? list : []) {
      if (!r || !r.id || seen.has(String(r.id))) continue;
      const a = { id: String(r.id), name: String(r.name || '').trim().slice(0, 60) || 'Account', type: r.type === 'cash' ? 'cash' : 'bank',
        balance: Number.isInteger(r.balance) ? r.balance : 0, updated: Number(r.updated) || null, order: Number.isFinite(+r.order) ? +r.order : out.length, created: Number(r.created) || 0 };
      seen.add(a.id); out.push(a);
    }
    return sortAccounts(out);
  }
  function countsInPending(it) { return !!(it && it.status !== 'received' && !(it.link === 'salary' && it.on === false)); }
  function mlTotals(bank, items) {
    bank = acctTotal(bank); let pending = 0, received = 0, pendingCount = 0;
    for (const it of items || []) {
      if (it.status === 'received') received += it.amount;
      else if (countsInPending(it)) { pending += it.amount; pendingCount++; }
    }
    return { bank, pending, received, pendingCount, total: bank + pending };
  }
  // Number like the user's Notes: 1,387,763 (decimals only when needed)
  function fmtPlain(cents) {
    const neg = cents < 0, abs = Math.abs(cents);
    const dec = abs % 100 ? 2 : 0;
    return (neg ? '-' : '') + (abs / 100).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }
  function mlText(bank, items, ts) {
    const d = new Date(ts == null ? Date.now() : ts);
    const lines = [pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + '/' + d.getFullYear(), pad(d.getHours()) + '.' + pad(d.getMinutes()), '',
      ...(Array.isArray(bank) ? sortAccounts(bank).map(x => x.name + ' ' + fmtPlain(x.balance || 0)) : ['เงินในธนาคาร ' + fmtPlain(bank || 0)]), ''];
    for (const i of sortItems((items || []).filter(i => i.status !== 'received')))
      lines.push(i.name + ' ' + fmtPlain(i.amount) + (i.tag ? ' (' + i.tag + ')' : '') + (i.note ? ' – ' + i.note.replace(/\s+/g, ' ') : ''));
    lines.push('', 'รวม ' + fmtPlain(mlTotals(bank, items).total));
    return lines.join('\n');
  }

  // ---------- KBank SMS (v1.5.0) ----------
  // "ชำระ 1,234.56 บ บัตร x-3359@ADOBE  *ADOBE   23:08น เหลือ 12,345.67บ" -> { balance: 1234567 (satang), time: '23:08', spent: 123456 }
  function parseBaht(s) {
    if (s == null) return null;
    const t = String(s).trim().replace(/[,\s]/g, '').replace(/(บาท|บ\.?|฿|THB)$/i, '').replace(/^฿/, '');
    if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
    const [i, d = ''] = t.split('.'); const v = Number(i) * 100 + Number((d + '00').slice(0, 2));
    return Number.isSafeInteger(v) ? v : null;
  }
  function parseKBankSMS(text) {
    if (text == null) return null;
    const s = String(text).replace(/\u00a0/g, ' ');
    const m = s.match(/เหลือ\s*:?\s*([\d,]+(?:\.\d{1,2})?)\s*(?:บาท|บ\.?|฿)?/);
    if (!m) return null;
    const balance = parseBaht(m[1]); if (balance == null) return null;
    const tm = s.match(/(\d{1,2})[:.](\d{2})\s*น/);
    const sp = s.match(/(?:ชำระ|ถอน|โอน|จ่าย)\s*([\d,]+(?:\.\d{1,2})?)\s*(?:บาท|บ)/);
    return { balance, time: tm ? tm[1].padStart(2, '0') + ':' + tm[2] : null, spent: sp ? parseBaht(sp[1]) : null };
  }
  // clipboard may hold a full SMS or just a number
  function parseBalanceText(text) {
    const r = parseKBankSMS(text); if (r) return r;
    const v = parseBaht(text); return v == null ? null : { balance: v, time: null, spent: null };
  }
  // ---------- Money Mother (v1.6.0): money spent for Mom, to get back ----------
  function mmTotals(items) {
    let owed = 0, repaid = 0, owedCount = 0, repaidCount = 0;
    for (const it of items || []) { if (it.status === 'received') { repaid += it.amount; repaidCount++; } else { owed += it.amount; owedCount++; } }
    return { owed, repaid, owedCount, repaidCount };
  }
  function mmText(items, ts) {
    const d = new Date(ts == null ? Date.now() : ts);
    const lines = [pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + '/' + d.getFullYear(), pad(d.getHours()) + '.' + pad(d.getMinutes()), '', 'เงินแม่ค้าง (Money Mother)', ''];
    for (const i of sortItems((items || []).filter(i => i.status !== 'received')))
      lines.push(i.name + ' ' + fmtPlain(i.amount) + (i.date ? ' (' + i.date.split('-').reverse().join('/') + ')' : '') + (i.note ? ' – ' + i.note.replace(/\s+/g, ' ') : ''));
    lines.push('', 'รวมแม่ค้าง ' + fmtPlain(mmTotals(items).owed));
    return lines.join('\n');
  }
  // ---------- last updated (v1.6.2) ----------
  // Two times per tab: "bal" bumps when a total changes, "other" for any other data change on that tab.
  // The signature covers every total shown: Main Money = per-account balances (non-zero), bank, pending, received;
  // Money Mother = owed and repaid.
  function mlSig(accounts, items) {
    const t = mlTotals(accounts, items);
    const ac = (accounts || []).filter(a => a.balance).map(a => a.id + ':' + a.balance).sort();
    return [t.bank, t.pending, t.received].join('|') + '#' + ac.join(',');
  }
  function mmSig(items) { const t = mmTotals(items); return t.owed + '|' + t.repaid; }
  // Older data without stored times: balance time = newest account/entry timestamp, other = newest edit if later.
  function stampFallback(accounts, items) {
    let bal = 0, other = 0;
    for (const a of accounts || []) bal = Math.max(bal, Number(a.updated) || 0, Number(a.created) || 0);
    for (const i of items || []) { bal = Math.max(bal, Number(i.created) || 0, Number(i.receivedAt) || 0); other = Math.max(other, Number(i.updated) || 0); }
    return { bal: bal || null, other: other > bal ? other : null };
  }
  // prev: {bal, other, sig} | null; touched: a data write hit this tab since the last check.
  function applyStamp(prev, sig, touched, now, fallback) {
    if (!prev || prev.sig == null) { const fb = fallback || {}; return { next: { bal: fb.bal || null, other: fb.other || null, sig }, kind: 'init' }; }
    if (sig !== prev.sig) return { next: Object.assign({}, prev, { bal: now, sig }), kind: 'bal' };
    if (touched) return { next: Object.assign({}, prev, { other: now }), kind: 'other' };
    return { next: prev, kind: null };
  }
  // ---------- balance + pending history (v1.7.1) ----------
  // A row is logged whenever an account balance or the Main Money "Pending · รอรับ" total changes.
  // row = { id, ts, kind: 'acct'|'pending', acct (account id or 'pending'), name, old (null = new), new (null = removed), change, cause }
  function histSnapshot(accounts, items, salary) {
    const acct = {};
    for (const a of accounts || []) acct[a.id] = { name: a.name, bal: a.balance || 0 };
    const sal = salary && typeof salary === 'object' ? { month: String(salary.month || ''), amount: Number(salary.amount) || 0, on: !!salary.on } : null;
    return { acct, pending: mlTotals([], items).pending, salary: sal };
  }
  let histN = 0;
  function histId(ts) { return 'h-' + ts.toString(36) + '-' + (histN++).toString(36) + Math.random().toString(36).slice(2, 6); }
  function histDiff(prev, next, ts, cause) {
    const rows = []; if (!prev || !next) return rows;
    const ids = new Set([...Object.keys(prev.acct), ...Object.keys(next.acct)]);
    for (const id of ids) {
      const a = prev.acct[id], b = next.acct[id];
      const o = a ? a.bal : null, n = b ? b.bal : null;
      if (o === n) continue;
      if (o === null && n === 0) continue; // a new empty account is not a balance change
      rows.push({ id: histId(ts), ts, kind: 'acct', acct: id, name: (b || a).name, old: o, new: n, change: (n || 0) - (o || 0), cause: a ? (b ? cause : 'Account deleted') : (cause === 'Edit' ? 'Account added' : cause) });
    }
    if (prev.pending !== next.pending) rows.push({ id: histId(ts), ts, kind: 'pending', acct: 'pending', name: 'Pending · รอรับ', old: prev.pending, new: next.pending, change: next.pending - prev.pending, cause });
    const a = prev.salary || null, b = next.salary || null;
    if (a || b) {
      const am = a && a.on ? a.amount : 0, bm = b && b.on ? b.amount : 0;
      if (!a || !b || a.month !== b.month || a.amount !== b.amount || !!a.on !== !!b.on)
        rows.push({ id: histId(ts), ts, kind: 'salary', acct: 'salary', name: 'Salary · เงินเดือน' + (b && b.month ? ' ' + salaryShort(b.month) : ''),
          old: a ? am : null, new: b ? bm : null, change: bm - am, cause, month: b && b.month || (a && a.month) || '' });
    }
    return rows;
  }
  // one starting row per account (+ pending) when the history is created (upgrade from <= 1.7.0 or a new install)
  function histBackfill(accounts, items, now) {
    const rows = [];
    for (const a of sortAccounts(accounts || [])) rows.push({ id: histId(now), ts: a.updated || now, kind: 'acct', acct: a.id, name: a.name, old: null, new: a.balance || 0, change: a.balance || 0, cause: 'Starting balance' });
    const p = mlTotals([], items).pending;
    rows.push({ id: histId(now), ts: now, kind: 'pending', acct: 'pending', name: 'Pending · รอรับ', old: null, new: p, change: p, cause: 'Starting balance' });
    return rows;
  }
  function normHistory(list) {
    const out = [], seen = new Set();
    for (const r of Array.isArray(list) ? list : []) {
      if (!r || !r.id || seen.has(r.id) || !Number.isFinite(+r.ts)) continue;
      const num = v => (v === null || v === undefined ? null : (Number.isFinite(+v) ? Math.round(+v) : null));
      out.push({ id: String(r.id), ts: +r.ts, kind: r.kind === 'pending' ? 'pending' : r.kind === 'salary' ? 'salary' : 'acct', acct: String(r.acct || ''), name: String(r.name || '').slice(0, 60), old: num(r.old), new: num(r.new), change: num(r.change) || 0, cause: String(r.cause || '').slice(0, 80), month: r.month ? String(r.month) : '' });
      seen.add(r.id);
    }
    return out.sort((a, b) => a.ts - b.ts);
  }
  // series for the chart: key = 'total' (accounts + pending, like รวม), 'bank' (accounts only), 'pending', or an account id
  function histSeries(rows, key) {
    const cur = {}; let pend = 0, havePend = false; const pts = [];
    for (const r of (rows || []).slice().sort((a, b) => a.ts - b.ts)) {
      if (r.kind === 'salary') { if (key !== 'salary') continue; }
      else if (r.kind === 'pending') { pend = r.new || 0; havePend = true; } else { if (r.new === null) delete cur[r.acct]; else cur[r.acct] = r.new; }
      let v;
      if (key === 'salary') { if (r.kind !== 'salary') continue; v = r.new || 0; }
      else if (key === 'pending') { if (r.kind !== 'pending') continue; v = pend; }
      else if (key === 'total' || key === 'bank') v = Object.values(cur).reduce((s, x) => s + x, 0) + (key === 'total' && havePend ? pend : 0);
      else { if (r.acct !== key) continue; v = r.new || 0; }
      if (pts.length && pts[pts.length - 1].ts === r.ts) pts[pts.length - 1].v = v; else pts.push({ ts: r.ts, v });
    }
    return pts;
  }

  // ---------- v1.8.1 Money Mother linked entry ----------
  // One Main Money entry (link: 'mm') whose amount always equals the Money Mother headline "Mom owes · แม่ค้าง" (= mmTotals().owed).
  const LINK_ID = 'i-mmlink', LINK_NAME = 'Money Mother · เงินแม่';
  function linkTitleMatch(name) { // 'เบิก 8/26', 'เบิก8/26', ' เบิก 8 / 26 ', 'เบิก 8/2026'
    const n = String(name || '').normalize('NFC').replace(/[\s\u200b.:·\-]+/g, '').toLowerCase();
    return n === 'เบิก8/26' || n === 'เบิก8/2026' || n === 'เบิก08/26' || n === 'เบิก08/2026';
  }
  function linkAmount(mmItems) { return mmTotals(mmItems).owed; }
  // Returns { put: [items to save], del: [ids to delete], linked } and never leaves more than one linked entry.
  // off = the user unlinked it (then nothing is created or converted, but an existing one, e.g. re-linked, is still synced).
  function ensureLink(mlItems, mmItems, opts) {
    opts = opts || {}; const now = opts.now || Date.now(), put = [], del = [];
    const amt = linkAmount(mmItems);
    let linked = (mlItems || []).filter(i => i.link === 'mm').sort((a, b) => (a.created || 0) - (b.created || 0) || String(a.id).localeCompare(String(b.id)));
    let keep = linked[0] || null;
    for (const x of linked.slice(1)) del.push(x.id); // duplicates (e.g. from another phone's backup) are removed, the oldest stays
    if (!keep && !opts.off) {
      const cand = (mlItems || []).filter(i => linkTitleMatch(i.name)).sort((a, b) => (a.status === 'received') - (b.status === 'received') || (a.created || 0) - (b.created || 0))[0];
      if (cand) keep = Object.assign({}, cand, { link: 'mm', converted: now });
      else {
        const list = mlItems || [];
        keep = { id: LINK_ID, name: LINK_NAME, amount: 0, groupId: null, date: '', tag: '', note: '', status: 'pending', receivedAt: null, addedToBank: false,
          order: list.length ? Math.min(...list.map(i => i.order || 0)) - 1 : 0, created: now, updated: now, photo: null, thumb: null, morePhotos: [], link: 'mm' };
      }
      put.push(keep);
    }
    if (keep && (keep.amount !== amt || keep.status !== 'pending')) {
      const upd = Object.assign({}, keep, { amount: amt, status: 'pending', receivedAt: null, addedToBank: false, linkSynced: now });
      const i = put.indexOf(keep); if (i >= 0) put[i] = upd; else put.push(upd);
      keep = upd;
    }
    return { put, del, linked: keep, amount: amt };
  }
  // ---------- v1.8.3 recurring salary entry ----------
  // One pinned Main Money entry (link: 'salary'). Amount = the configured salary. When on, it counts in Pending and Total;
  // when off, the entry stays (amount kept) but is excluded from totals. The entry's month is the current calendar month
  // (local date) and auto-advances on the 1st. Payday (default 1) is stored as the entry date, clamped to the month's length.
  const SALARY_ID = 'i-salary', SALARY_DEFAULT = 7612500; // ฿76,125 in cents
  function salaryShort(month) { // '2026-11' -> '11/26'
    const p = String(month || '').split('-'); if (p.length < 2) return '';
    return String(parseInt(p[1], 10)) + '/' + String(p[0]).slice(-2);
  }
  function salaryName(month) { return 'เงินเดือน ' + salaryShort(month); }
  function salaryLooksAuto(name) { return /^เงินเดือน\s*\d{1,2}\/\d{2,4}$/.test(String(name || '').normalize('NFC').trim()); }
  function salaryDate(month, day) {
    const dim = daysInMonth(month) || 28;
    const d = Math.min(Math.max(parseInt(day, 10) || 1, 1), dim);
    return month + '-' + pad(d);
  }
  function normSalary(cfg, now) {
    now = now || Date.now();
    cfg = cfg && typeof cfg === 'object' ? cfg : {};
    const amount = Number.isInteger(+cfg.amount) && +cfg.amount > 0 ? Math.round(+cfg.amount) : SALARY_DEFAULT;
    let day = parseInt(cfg.day, 10); if (!Number.isInteger(day) || day < 1) day = 1; if (day > 31) day = 31;
    const on = cfg.on !== false && amount > 0;
    const months = [];
    for (const m of Array.isArray(cfg.months) ? cfg.months : []) {
      if (!m || !/^\d{4}-\d{2}$/.test(String(m.month || ''))) continue;
      months.push({ month: String(m.month), amount: Number.isInteger(+m.amount) ? Math.round(+m.amount) : amount, on: m.on !== false, ts: Number(m.ts) || now });
    }
    months.sort((a, b) => a.month.localeCompare(b.month) || a.ts - b.ts);
    return { amount, on, day, month: /^\d{4}-\d{2}$/.test(cfg.month) ? cfg.month : monthKey(now), months };
  }
  function salaryLogMonth(cfg, month, now) {
    const i = cfg.months.findIndex(m => m.month === month);
    const row = { month, amount: cfg.amount, on: cfg.on, ts: now };
    if (i >= 0) cfg.months[i] = row; else cfg.months.push(row);
    cfg.months.sort((a, b) => a.month.localeCompare(b.month));
    return cfg;
  }
  // Returns { put, del, item, cfg, rolled }. Never leaves more than one salary entry.
  function ensureSalary(mlItems, cfg, opts) {
    opts = opts || {};
    const now = opts.now || Date.now();
    const c = normSalary(cfg, now);
    const cur = monthKey(now);
    let rolled = false;
    if (c.month !== cur) { salaryLogMonth(c, c.month, now); c.month = cur; rolled = true; }
    salaryLogMonth(c, c.month, now);
    const list = (mlItems || []).filter(i => i.link === 'salary').sort((a, b) => (a.created || 0) - (b.created || 0) || String(a.id).localeCompare(String(b.id)));
    const del = list.slice(1).map(x => x.id), put = [];
    let keep = list[0] || null;
    const name = (keep && keep.name && !salaryLooksAuto(keep.name)) ? keep.name : salaryName(c.month);
    const date = salaryDate(c.month, c.day);
    const fields = { name, amount: c.amount, date, tag: keep && keep.tag || '', note: keep && keep.note || '', status: 'pending', receivedAt: null, addedToBank: false,
      link: 'salary', on: c.on, salaryMonth: c.month, salaryDay: c.day, updated: now };
    if (!keep) {
      const items = mlItems || [];
      keep = Object.assign({ id: SALARY_ID, groupId: null, order: items.length ? Math.min(...items.map(i => i.order || 0)) - 2 : -2, created: now, photo: null, thumb: null, morePhotos: [] }, fields);
      put.push(keep);
    } else {
      const same = keep.name === fields.name && keep.amount === fields.amount && keep.date === fields.date && keep.on === fields.on && keep.salaryMonth === fields.salaryMonth && keep.salaryDay === fields.salaryDay && keep.status === 'pending';
      if (!same) { keep = Object.assign({}, keep, fields); put.push(keep); }
    }
    return { put, del, item: keep, cfg: c, rolled };
  }


  // ---------- v1.8.7 receipt OCR parsing (amount + date). Name is left to the user. ----------
  const THAI_DIGITS = { '๐':'0','๑':'1','๒':'2','๓':'3','๔':'4','๕':'5','๖':'6','๗':'7','๘':'8','๙':'9' };
  const THAI_MONTHS = {
    'มกราคม':1,'ม.ค.':1,'ม.ค':1,'มค':1,
    'กุมภาพันธ์':2,'ก.พ.':2,'ก.พ':2,'กพ':2,
    'มีนาคม':3,'มี.ค.':3,'มี.ค':3,'มีค':3,
    'เมษายน':4,'เม.ย.':4,'เม.ย':4,'เมย':4,
    'พฤษภาคม':5,'พ.ค.':5,'พ.ค':5,'พค':5,
    'มิถุนายน':6,'มิ.ย.':6,'มิ.ย':6,'มิย':6,
    'กรกฎาคม':7,'ก.ค.':7,'ก.ค':7,'กค':7,
    'สิงหาคม':8,'ส.ค.':8,'ส.ค':8,'สค':8,
    'กันยายน':9,'ก.ย.':9,'ก.ย':9,'กย':9,
    'ตุลาคม':10,'ต.ค.':10,'ต.ค':10,'ตค':10,
    'พฤศจิกายน':11,'พ.ย.':11,'พ.ย':11,'พย':11,
    'ธันวาคม':12,'ธ.ค.':12,'ธ.ค':12,'ธค':12
  };
  const EN_MONTHS = { jan:1,january:1,feb:2,february:2,mar:3,march:3,apr:4,april:4,may:5,jun:6,june:6,jul:7,july:7,aug:8,august:8,sep:9,sept:9,september:9,oct:10,october:10,nov:11,november:11,dec:12,december:12 };
  function ymd(y, m, d) {
    y = +y; m = +m; d = +d;
    if (y >= 2400) y -= 543; // Buddhist Era
    else if (y >= 100 && y < 1800) return null;
    else if (y < 100) y = y >= 50 ? y + 2500 - 543 : y + 2000; // 67 → 2024 (พ.ศ. 2567); 26 → 2026
    if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > daysInMonth(y + '-' + pad(m))) return null;
    return y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  }
  function normalizeReceipt(text) {
    let s = String(text || '').replace(/\u00a0/g, ' ').replace(/[๐-๙]/g, ch => THAI_DIGITS[ch] || ch);
    s = s.replace(/[฿]/g, '฿').replace(/[–—]/g, '-');
    return s;
  }
  function parseReceiptAmount(text) {
    const s = normalizeReceipt(text);
    const KEY = /total|amount|grand\s*total|net|รวม(?:ยอด)?|ยอด(?:รวม|ชำระ|เงิน)?|สุทธิ|ชำระ|จำนวน(?:เงิน)?|บาท|thb|โอน(?:ออก|เงิน)?|เงินโอน/i;
    const LOW = /คงเหลือ|เหลือ|balance|change|ทอน|discount|ส่วนลด/i;
    const UNIT = /(?:mg|ml|kg|g|ชิ้น|x\d|%|มก|มล)\b/i;
    const re = /(?:฿|THB)?\s*(\d{1,3}(?:,\d{3})+|\d{1,7})(?:\.(\d{1,2}))?\s*(?:บาท|บ\.|THB|฿)?/gi;
    const cands = [];
    let m;
    while ((m = re.exec(s))) {
      const idx = m.index, raw = m[0];
      // dates like 15/11/2026 or 15.11.26
      const around = s.slice(Math.max(0, idx - 1), idx + raw.length + 2);
      if (/^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$/.test(around.trim()) || /\d[./-]$/.test(s.slice(Math.max(0, idx - 3), idx) + m[1])) continue;
      if (UNIT.test(s.slice(idx + raw.length, idx + raw.length + 6))) continue;
      const cents = parseBaht(m[1] + (m[2] != null ? '.' + m[2] : ''));
      if (cents == null || cents <= 0 || cents > 999999999) continue;
      // a bare year (2026) sitting in a date is not an amount
      if (m[2] == null && !/,/.test(m[1]) && +m[1] >= 1990 && +m[1] <= 2100 && !/฿|บาท|THB/i.test(raw) && !/฿|บาท|THB/i.test(s.slice(idx + raw.length, idx + raw.length + 8))) continue;
      const ls = s.lastIndexOf('\n', idx) + 1, le = s.indexOf('\n', idx);
      const line = s.slice(ls, le < 0 ? s.length : le);
      const win = s.slice(Math.max(0, idx - 48), idx + raw.length + 16);
      let score = 0;
      const near = s.slice(Math.max(ls, idx - 20), idx + raw.length + 12);
      if (KEY.test(near)) score += 120;
      else if (KEY.test(line)) score += 25;
      else if (KEY.test(win)) score += 15;
      if (/฿|บาท|THB/i.test(raw) || /฿|บาท|THB/i.test(line)) score += 25;
      if (m[2] != null && m[2].length === 2) score += 15;
      if (LOW.test(line)) score -= 80;
      else if (LOW.test(win) && !KEY.test(line)) score -= 20;
      if (/,/.test(m[1])) score += 8;
      score += Math.min(20, Math.log10(cents + 1) * 4);
      cands.push({ cents, score, idx });
    }
    if (!cands.length) return null;
    cands.sort((a, b) => b.score - a.score || b.cents - a.cents || a.idx - b.idx);
    return cands[0].cents;
  }
  function parseReceiptDate(text) {
    const s = normalizeReceipt(text);
    const hits = [];
    const consider = (iso, idx, bonus) => { if (iso) hits.push({ iso, idx, bonus: bonus || 0 }); };
    const near = idx => /วันที่|date|เมื่อ|ว\.ด\.ป|ลงวันที่/i.test(s.slice(Math.max(0, idx - 24), idx + 8)) ? 50 : 0;
    // 2026-11-15 or 15/11/2026 or 15-11-69 or 15.11.2569
    const rx = /(?<!\d)(\d{4})[./-](\d{1,2})[./-](\d{1,2})(?!\d)|(?<!\d)(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})(?!\d)/g;
    let m;
    while ((m = rx.exec(s))) {
      if (m[1]) consider(ymd(m[1], m[2], m[3]), m.index, near(m.index));
      else consider(ymd(m[6], m[5], m[4]), m.index, near(m.index)); // D/M/Y (Thai / UK)
    }
    // 15 Nov 2026, Nov 15, 2026, 15 November 2026
    const rxEn = /(?<!\w)(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{2,4})(?!\d)|(?<!\w)([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{2,4})(?!\d)/g;
    while ((m = rxEn.exec(s))) {
      if (m[2]) { const mo = EN_MONTHS[m[2].toLowerCase()]; if (mo) consider(ymd(m[3], mo, m[1]), m.index, near(m.index) + 10); }
      else { const mo = EN_MONTHS[m[4].toLowerCase()]; if (mo) consider(ymd(m[6], mo, m[5]), m.index, near(m.index) + 10); }
    }
    // 15 ธ.ค. 2569 / 15 ธันวาคม 2026 / 15 ธ.ค. 69
    const rxTh = /(?<!\d)(\d{1,2})\s*([ก-ฮ.]{1,12})\s*(?:พ\.?\s*ศ\.?\s*)?(\d{2,4})(?!\d)/g;
    while ((m = rxTh.exec(s))) {
      const mo = THAI_MONTHS[m[2]] || THAI_MONTHS[m[2].replace(/\s/g, '')];
      if (mo) consider(ymd(m[3], mo, m[1]), m.index, near(m.index) + 20);
    }
    if (!hits.length) return null;
    hits.sort((a, b) => b.bonus - a.bonus || a.idx - b.idx);
    return hits[0].iso;
  }
  function parseReceipt(text) {
    const raw = String(text || '');
    return { amount: parseReceiptAmount(raw), date: parseReceiptDate(raw), text: raw };
  }
  const api = { LINK_ID, LINK_NAME, linkTitleMatch, linkAmount, ensureLink, SALARY_ID, SALARY_DEFAULT, salaryShort, salaryName, salaryLooksAuto, salaryDate, normSalary, ensureSalary, countsInPending, histSnapshot, histDiff, histBackfill, normHistory, histSeries, mlSig, mmSig, stampFallback, applyStamp, mmTotals, mmText, parseBaht, parseKBankSMS, parseBalanceText, MAIN_ACCOUNT_ID, sortAccounts, acctTotal, legacyAccount, normAccounts, sortGroups, sortItems, flattenML, mlTotals, fmtPlain, mlText, EXPENSE_CATS, INCOME_CATS, PALETTE, allCategories, findCategory, toCents, fmtMoney, dayKey, monthKey, monthLabel,
    addMonths, daysInMonth, dayLabel, toLocalInputs, fromLocalInputs, totals, filterEntries, sortNewest, groupByDay,
    monthSummary, monthsWithData, validateEntry, uid, slug, parseReceipt, parseReceiptAmount, parseReceiptDate, normalizeReceipt };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Logic = api;
})(typeof self !== 'undefined' ? self : this);
