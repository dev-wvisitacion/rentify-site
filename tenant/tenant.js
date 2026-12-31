/* Rentify tenant page. Everything comes from the Edge Function "tenant-page"; the code after # in the
   link is the only key. Text from the database is only ever set with textContent. */
(() => {
  'use strict';
  const app = document.getElementById('app');
  const base = String((window.RENTIFY_TENANT_CONFIG || {}).url || '').replace(/\/+$/, '');
  const token = () => location.hash.slice(1);
  const METHODS = { cash: 'Cash', gcash: 'GCash', maya: 'Maya', bank: 'Bank transfer', deposit: 'From deposit', advance: 'From advance', withholding: 'Tax withheld (2307)' };
  let data = null;
  let loadedAt = 0;
  let notice = null;

  // ---------- helpers ----------
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid);
    return el;
  }
  const money = (minor) =>
    new Intl.NumberFormat('en-PH', {
      style: 'currency', currency: data.property.currency || 'PHP', currencyDisplay: 'narrowSymbol',
      minimumFractionDigits: minor % 100 ? 2 : 0, maximumFractionDigits: 2,
    }).format(minor / 100);
  const day = (iso) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' });
  const month = (p) => new Date(p + '-01T00:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'long' });
  const chargeName = (c) => {
    if (c.type === 'other' && c.label) return c.label;
    const ph = data.property.currency === 'PHP';
    return { rent: 'Rent', electricity: ph ? 'Kuryente' : 'Electricity', water: ph ? 'Tubig' : 'Water', internet: 'Internet', dues: 'CUSA / dues', vat: 'VAT' }[c.type] || 'Other';
  };
  const optionName = (o) => ((o.kind === 'bank' || o.kind === 'other') && o.provider) || { gcash: 'GCash', maya: 'Maya', bank: 'Bank' }[o.kind] || 'Other';
  const localNumber = (o) => {
    const m = /^\+63(9\d{2})(\d{3})(\d{4})$/.exec(o.account_number || '');
    return m && (o.kind === 'gcash' || o.kind === 'maya') ? `0${m[1]} ${m[2]} ${m[3]}` : o.account_number || '';
  };
  /** "2,500.50" to centavos, or null. */
  const parseMoney = (s) => {
    const c = s.replace(/[^\d.]/g, '');
    if (!/^\d+(\.\d{1,2})?$/.test(c)) return null;
    const [w, f = ''] = c.split('.');
    return Number(w) * 100 + Number(f.padEnd(2, '0'));
  };

  async function send(body) {
    let res;
    try {
      res = await fetch(base + '/functions/v1/tenant-page', body instanceof FormData
        ? { method: 'POST', body }
        : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    } catch {
      throw new Error('No connection. Check your internet and try again.');
    }
    const out = await res.json().catch(() => null);
    if (!res.ok || !out) throw Object.assign(new Error((out && out.error) || 'Something went wrong. Try again in a minute.'), { status: res.status });
    return out;
  }

  // ---------- page ----------
  function problem(text, retry) {
    app.replaceChildren(h('div', { class: 'card' }, h('h1', null, retry ? 'Couldn’t open your page' : 'This link doesn’t work'),
      h('p', null, text), retry && h('button', { class: 'btn', onclick: load }, 'Try again')));
  }

  async function load() {
    if (!base) return problem('This page isn’t set up yet. Please tell your landlord.', false);
    if (!/^[0-9a-f]{64}$/.test(token())) return problem('Open the whole link your landlord sent you, or ask for a new one.', false);
    try {
      data = await send({ action: 'load', token: token() });
      loadedAt = Date.now();
      draw();
    } catch (e) {
      if (!data || e.status === 404) problem(e.message, e.status !== 404);
    }
  }

  const summary = (left, right) => h('summary', null, h('span', null, left), h('span', { class: 'end' }, right, h('span', { class: 'chev' })));

  function balanceCard() {
    const b = data.balance || { amount: 0, status: 'paid' };
    const waiting = data.proofs.filter((p) => p.status === 'pending').reduce((s, p) => s + p.amount, 0);
    let when;
    if (b.amount < 0) when = 'You’ve paid more than your bills. This is your credit.';
    else if (b.amount === 0) when = 'Nothing to pay right now. Thank you!';
    else if (data.tenant.moved_out) when = 'Left from your stay';
    else if (b.past_due > 0) when = `Includes ${money(b.past_due)} from earlier months`;
    else if (b.due_date) when = (b.status === 'overdue' ? 'Was due ' : 'Due ') + day(b.due_date);
    return h('section', { class: 'card balance' },
      h('p', null, b.amount < 0 ? 'Your credit' : 'You owe'),
      h('div', { class: 'amount num' }, money(Math.abs(b.amount))),
      when && h('p', null, when),
      waiting > 0 && h('p', null, `${money(waiting)} you sent is waiting to be checked.`),
      h('button', { class: 'btn', onclick: proofForm }, 'Send proof of payment'));
  }

  function announcements() {
    if (!data.announcements.length) return null;
    return [h('h2', null, 'Announcements'), h('section', { class: 'card list' }, data.announcements.map((a) => {
      const pill = h('span', { class: 'pill wait' }, 'New');
      const d = h('details', {
        ontoggle: () => {
          if (!d.open || a.read) return;
          a.read = true;
          pill.remove();
          // Not saved (no signal, say): it shows as new again next time.
          send({ action: 'read', token: token(), announcement: a.id }).catch(() => { a.read = false; });
        },
      }, summary([h('b', null, a.title), h('div', { class: 'muted small' }, day(a.date))], a.read ? null : pill),
      h('div', { class: 'inside' }, h('p', { class: 'pre' }, a.body)));
      return d;
    }))];
  }

  function payOptions() {
    if (!data.payment_options.length) return null;
    return [h('h2', null, 'How to pay'), h('section', { class: 'card list' }, data.payment_options.map((o) => {
      const number = localNumber(o);
      const copy = number && h('button', {
        class: 'chipbtn', 'aria-label': `Copy ${optionName(o)} number`,
        onclick: async (e) => {
          const btn = e.currentTarget;
          try { await navigator.clipboard.writeText(number.replace(/\s/g, '')); btn.textContent = 'Copied'; } catch { btn.textContent = 'Press and hold the number'; }
          setTimeout(() => { btn.textContent = 'Copy'; }, 2000);
        },
      }, 'Copy');
      return h('div', null,
        h('div', { class: 'row' }, h('div', null, h('b', null, optionName(o)), number && h('div', { class: 'num' }, number),
          o.account_name && h('div', { class: 'muted small' }, o.account_name)), copy),
        o.qr_url && h('details', null, summary('Show QR code'), h('div', { class: 'inside' },
          h('img', { class: 'qr', src: o.qr_url, alt: `${optionName(o)} QR code`, loading: 'lazy' }))));
    }))];
  }

  const PROOF = { pending: ['wait', 'Waiting to be checked'], confirmed: ['ok', 'Received'], rejected: ['bad', 'Not accepted'], cancelled: ['', 'Receipt cancelled'] };
  function proofs() {
    if (!data.proofs.length) return null;
    return [h('h2', null, 'Payments you sent'), h('section', { class: 'card list' }, data.proofs.map((p) => h('div', { class: 'row' },
      h('div', null, h('b', { class: 'num' }, money(p.amount)),
        h('div', { class: 'muted small' }, `${METHODS[p.method]} · paid ${day(p.paid_on)}${p.receipt_no ? ` · receipt ${p.receipt_no}` : ''}`),
        p.reject_reason && h('div', { class: 'small pre' }, p.reject_reason)),
      h('span', { class: 'pill ' + PROOF[p.status][0] }, PROOF[p.status][1]))))];
  }

  const lineName = (l) => l.kind === 'deposit' ? 'Security deposit' : l.kind === 'advance' ? 'Advance' : l.kind === 'withholding' ? 'Tax withheld (2307)' : `Paid for ${month(l.period)}`;
  function receipts() {
    if (!data.receipts.length) return null;
    return [h('h2', null, 'Receipts'), h('section', { class: 'card list' }, data.receipts.map((r) =>
      h('button', { class: 'row rowbtn', onclick: () => receipt(r) },
        h('div', null, h('b', null, r.receipt_no || 'Receipt'), h('div', { class: 'muted small' }, day(r.date) + (r.method ? ` · ${METHODS[r.method] || r.method}` : ''))),
        h('b', { class: 'num' }, money(r.total)))))];
  }

  function bills() {
    if (!data.months.length) return null;
    return [h('h2', null, 'Bills'), h('section', { class: 'card list' }, data.months.map((m) => {
      const left = m.charged - m.paid;
      return h('details', null,
        summary(h('b', null, month(m.period)), left > 0 ? h('span', { class: 'pill wait' }, `${money(left)} unpaid`) : h('span', { class: 'pill ok' }, 'Paid')),
        h('div', { class: 'inside' },
          m.charges.map((c) => h('div', null, h('div', { class: 'line' }, h('span', null, chargeName(c)), h('span', { class: 'num' }, c.amount ? money(c.amount) : 'Waived')),
            c.details && h('div', { class: 'muted small' }, c.details))),
          h('div', { class: 'line total' }, h('span', null, 'Total'), h('span', { class: 'num' }, money(m.charged))),
          h('div', { class: 'line' }, h('span', null, 'Paid'), h('span', { class: 'num' }, money(m.paid)))));
    }))];
  }

  function draw() {
    const t = data.tenant;
    document.title = `${data.property.name} · Your rent`;
    app.replaceChildren(...[
      h('header', null, h('p', { class: 'muted' }, data.property.name), h('h1', null, `Hi, ${t.name}`),
        h('p', { class: 'muted small' }, t.moved_out ? `${t.room} · moved out ${day(t.moved_out)}` : t.room)),
      notice && h('p', { class: 'msg ok', role: 'status' }, notice),
      balanceCard(), announcements(), payOptions(), proofs(), receipts(), bills(),
      data.property.house_rules && h('section', { class: 'card list' }, h('details', null, summary(h('b', null, 'House rules')),
        h('div', { class: 'inside' }, h('p', { class: 'pre' }, data.property.house_rules)))),
      h('p', { class: 'foot' }, 'This link is private to you, so don’t share it. Bookmark this page to open it again. ',
        h('a', { href: '../privacy.html' }, 'Privacy')),
    ].flat().filter(Boolean));
  }

  // ---------- dialogs ----------
  function dialog(...kids) {
    const d = h('dialog', { onclose: () => d.remove() }, h('div', { class: 'sheet' }, kids));
    document.body.append(d);
    d.showModal();
    return d;
  }

  function receipt(r) {
    const d = dialog(
      h('div', null, h('p', { class: 'muted small' }, data.property.name), h('h2', null, `Receipt ${r.receipt_no || ''}`)),
      h('div', null,
        h('div', { class: 'line' }, h('span', { class: 'muted' }, 'Received from'), h('span', { class: 'right' }, data.tenant.name)),
        h('div', { class: 'line' }, h('span', { class: 'muted' }, 'Room'), h('span', { class: 'right' }, data.tenant.room)),
        h('div', { class: 'line' }, h('span', { class: 'muted' }, 'Date'), h('span', null, day(r.date))),
        r.method && h('div', { class: 'line' }, h('span', { class: 'muted' }, 'Paid by'), h('span', null, METHODS[r.method] || r.method)),
        r.reference_no && h('div', { class: 'line' }, h('span', { class: 'muted' }, 'Reference no.'), h('span', { class: 'right' }, r.reference_no))),
      h('div', null, r.lines.map((l) => h('div', { class: 'line' }, h('span', null, lineName(l)), h('span', { class: 'num' }, money(l.amount)))),
        h('div', { class: 'line total' }, h('span', null, 'Total'), h('span', { class: 'num' }, money(r.total)))),
      h('button', { class: 'btn second noprint', onclick: () => window.print() }, 'Print or save as PDF'),
      h('button', { class: 'btn noprint', onclick: () => d.close() }, 'Close'));
  }

  /** Phone photos are large: shrink to a readable JPEG. Falls back to the file as it is. */
  async function shrink(file) {
    try {
      const img = await createImageBitmap(file, { imageOrientation: 'from-image' });
      const k = Math.min(1, 2200 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * k);
      c.height = Math.round(img.height * k);
      const g = c.getContext('2d');
      g.fillStyle = '#fff';
      g.fillRect(0, 0, c.width, c.height);
      g.drawImage(img, 0, 0, c.width, c.height);
      const blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.85));
      return blob || file;
    } catch {
      return file;
    }
  }

  function proofForm() {
    const owed = Math.max((data.balance ? data.balance.amount : 0) - data.proofs.filter((p) => p.status === 'pending').reduce((s, p) => s + p.amount, 0), 0);
    const kinds = data.property.country === 'PH' ? ['gcash', 'maya', 'bank'] : ['bank'];
    const amount = h('input', { inputmode: 'decimal', autocomplete: 'off', required: true, placeholder: '2,500', value: owed ? String(owed / 100) : '' });
    const method = h('select', null, kinds.map((k) => h('option', { value: k }, METHODS[k])));
    const reference = h('input', { maxlength: 60, autocomplete: 'off' });
    const paidOn = h('input', { type: 'date', required: true, max: data.today, value: data.today });
    const note = h('input', { maxlength: 300, placeholder: 'For example: for me and my roommate' });
    const picked = h('span', null, 'Add your screenshot');
    const file = h('input', { type: 'file', accept: 'image/*' });
    const err = h('p', { class: 'msg bad', role: 'alert', hidden: true });
    const go = h('button', { class: 'btn', type: 'submit' }, 'Send to landlord');
    let preview = null;
    file.addEventListener('change', () => {
      if (preview) URL.revokeObjectURL(preview);
      const f = file.files[0];
      preview = f ? URL.createObjectURL(f) : null;
      picked.replaceChildren(...(f ? [h('img', { src: preview, alt: 'Your screenshot' }), h('div', { class: 'small' }, 'Tap to change')] : ['Add your screenshot']));
    });
    const fail = (text) => { err.textContent = text; err.hidden = false; err.scrollIntoView({ block: 'nearest' }); };
    const submit = async (e) => {
      e.preventDefault();
      err.hidden = true;
      const cents = parseMoney(amount.value);
      if (!cents) return fail('Enter the amount you paid, like 2500.');
      if (!file.files[0]) return fail('Add the screenshot of your payment.');
      if (!paidOn.value) return fail('Check the date you paid.');
      go.disabled = true;
      go.textContent = 'Sending…';
      try {
        const photo = await shrink(file.files[0]);
        const f = new FormData();
        f.set('token', token());
        f.set('amount', String(cents));
        f.set('method', method.value);
        f.set('reference', reference.value);
        f.set('paid_on', paidOn.value);
        f.set('note', note.value);
        f.set('photo', photo, 'proof');
        await send(f);
        notice = 'Sent. Your receipt will appear here once your landlord confirms it.';
        d.close();
        await load();
        window.scrollTo({ top: 0 });
      } catch (x) {
        fail(x.message);
      } finally {
        go.disabled = false;
        go.textContent = 'Send to landlord';
      }
    };
    const field = (label, input) => h('label', { class: 'field' }, h('span', null, label), input);
    const d = dialog(h('h2', null, 'Send proof of payment'),
      h('form', { class: 'form', novalidate: true, onsubmit: submit },
        h('label', { class: 'file' }, file, picked),
        field(`Amount paid (${data.property.currency})`, amount), field('Paid with', method), field('Reference number', reference),
        field('Date paid', paidOn), field('Note (optional)', note), err, go,
        h('button', { class: 'btn second', type: 'button', onclick: () => d.close() }, 'Cancel')));
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Date.now() - loadedAt > 120000 && !document.querySelector('dialog')) load();
  });
  window.addEventListener('hashchange', () => { data = null; load(); });
  load();
})();
