// Rentify admin dashboard. Plain browser JavaScript, no build step.
// All data comes from the admin_* database functions (supabase/migrations/20261215004200_admin_dashboard.sql),
// which refuse anyone who isn't on the admin list. Text from the database is always set as text, never as HTML.
(function () {
  'use strict';

  // ---------- Config and client ----------
  const CONFIG_KEY = 'rentify-admin-config';
  function readConfig() {
    const c = window.RENTIFY_ADMIN_CONFIG || {};
    if (c.url && c.key) return c;
    try {
      const saved = JSON.parse(localStorage.getItem(CONFIG_KEY) || 'null');
      if (saved && saved.url && saved.key) return saved;
    } catch (e) { /* ignore */ }
    return null;
  }

  let sb = null;
  let me = null; // { email }
  const app = document.getElementById('app');

  // ---------- Small helpers ----------
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else el.setAttribute(k, v === true ? '' : String(v));
      }
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid == null || kid === false) continue;
      el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }
  // replaceChildren with nested arrays and empty slots left out.
  function put(el, ...kids) {
    el.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false));
  }
  const svgNS = 'http://www.w3.org/2000/svg';
  function s(tag, attrs) {
    const el = document.createElementNS(svgNS, tag);
    for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, String(v));
    return el;
  }

  const peso = (centavos) =>
    centavos == null ? '—' : '₱' + (Number(centavos) / 100).toLocaleString('en-PH', { maximumFractionDigits: 0 });
  const num = (n) => (n == null ? '—' : Number(n).toLocaleString('en-PH'));
  const TZ = 'Asia/Manila';
  function date(v) {
    if (!v) return '—';
    const d = new Date(v.length === 10 ? v + 'T00:00:00+08:00' : v);
    return d.toLocaleDateString('en-PH', { timeZone: TZ, year: 'numeric', month: 'short', day: 'numeric' });
  }
  function dateTime(v) {
    if (!v) return '—';
    return new Date(v).toLocaleString('en-PH', { timeZone: TZ, year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }
  function ago(v) {
    if (!v) return 'never';
    const mins = Math.round((Date.now() - new Date(v).getTime()) / 60000);
    if (mins < 2) return 'just now';
    if (mins < 60) return mins + ' min ago';
    const hrs = Math.round(mins / 60);
    if (hrs < 24) return hrs + ' h ago';
    const days = Math.round(hrs / 24);
    if (days < 60) return days + (days === 1 ? ' day ago' : ' days ago');
    return date(v);
  }
  const todayManila = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ });

  let planLabels = { free: 'Free' };
  const planLabel = (p) => planLabels[p] || (p ? p.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : '—');
  function planBadge(p, until) {
    const b = h('span', { class: 'badge' + (p && p !== 'free' ? ' paid' : '') }, planLabel(p));
    return until ? h('span', null, b, ' ', h('span', { class: 'muted small' }, 'until ' + date(until))) : b;
  }
  const STATE = {
    SUBSCRIPTION_STATE_ACTIVE: ['Active', 'paid'],
    SUBSCRIPTION_STATE_IN_GRACE_PERIOD: ['Grace period', 'warn'],
    SUBSCRIPTION_STATE_ON_HOLD: ['On hold', 'bad'],
    SUBSCRIPTION_STATE_PAUSED: ['Paused', 'warn'],
    SUBSCRIPTION_STATE_CANCELED: ['Cancelled', 'warn'],
    SUBSCRIPTION_STATE_EXPIRED: ['Expired', ''],
    SUBSCRIPTION_STATE_PENDING: ['Pending', ''],
    SUBSCRIPTION_STATE_PENDING_PURCHASE_CANCELED: ['Purchase cancelled', ''],
  };
  function stateBadge(st) {
    const [label, cls] = STATE[st] || [String(st || '—').replace('SUBSCRIPTION_STATE_', '').toLowerCase(), ''];
    return h('span', { class: 'badge ' + cls }, label);
  }
  const PROVIDERS = { google: 'Google', apple: 'Apple', email: 'Email', phone: 'Phone' };
  const providers = (list) => (list && list.length ? list.map((p) => PROVIDERS[p] || p).join(', ') : '—');
  function usageText(u) {
    if (!u) return '—';
    if (u.model === 'rent') {
      const txt = peso(u.used) + ' / ' + (u.cap == null ? 'no cap' : peso(u.cap)) + ' rent';
      return u.tenants <= u.free_tenants ? txt + ' (≤' + u.free_tenants + ' tenants, covered)' : txt;
    }
    return num(u.used) + ' / ' + (u.cap == null ? 'no cap' : num(u.cap)) + ' rooms';
  }

  async function rpc(name, args) {
    const { data, error } = await sb.rpc(name, args || {});
    if (error) throw new Error(error.message || 'Something went wrong.');
    return data;
  }

  function table(columns, rows, onRow) {
    return h('div', { class: 'tablewrap' },
      h('table', null,
        h('thead', null, h('tr', null, columns.map((c) => h('th', { class: c.num ? 'num' : null }, c.label)))),
        h('tbody', null, rows.length
          ? rows.map((r) => h('tr', { class: onRow ? 'click' : null, onclick: onRow ? () => onRow(r) : null },
              columns.map((c) => h('td', { class: c.num ? 'num' : null }, c.cell(r)))))
          : h('tr', null, h('td', { colspan: columns.length, class: 'muted' }, 'Nothing here.')))));
  }

  function downloadCsv(filename, columns, rows) {
    const esc = (v) => {
      let t = v == null ? '' : String(v);
      if (/^[=+\-@]/.test(t)) t = "'" + t; // keep spreadsheets from running it as a formula
      return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
    };
    const lines = [columns.map((c) => esc(c.label)).join(',')].concat(rows.map((r) => columns.map((c) => esc(c.value(r))).join(',')));
    const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv' });
    const a = h('a', { href: URL.createObjectURL(blob), download: filename });
    document.body.append(a);
    a.click();
    a.remove();
  }

  // ---------- Setup and sign-in ----------
  function renderSetup() {
    const url = h('input', { type: 'url', placeholder: 'https://xxxx.supabase.co', required: true });
    const key = h('input', { type: 'text', placeholder: 'anon or publishable key', required: true });
    const err = h('div', { class: 'err' });
    put(app, h('form', {
      class: 'signin',
      onsubmit: (e) => {
        e.preventDefault();
        if (!/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(url.value.trim())) {
          err.textContent = 'The Project URL looks like https://xxxx.supabase.co';
          return;
        }
        localStorage.setItem(CONFIG_KEY, JSON.stringify({ url: url.value.trim().replace(/\/$/, ''), key: key.value.trim() }));
        start();
      },
    },
    h('img', { src: '../logo.png', alt: '' }),
    h('h1', null, 'Connect to Supabase'),
    h('p', { class: 'muted small' }, 'Once per browser. In Supabase open Project Settings > API and copy the Project URL and the anon (publishable) key. Both are public; your admin sign-in is what protects the data.'),
    h('label', null, 'Project URL'), url,
    h('label', null, 'Anon / publishable key'), key,
    h('button', { type: 'submit' }, 'Continue'), err));
  }

  function renderSignIn(message) {
    const email = h('input', { type: 'email', autocomplete: 'username', placeholder: 'you@example.com', required: true });
    const pw = h('input', { type: 'password', autocomplete: 'current-password', required: true });
    const err = h('div', { class: 'err' }, message || '');
    const google = h('button', {
      type: 'button',
      onclick: async () => {
        const { error } = await sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.origin + location.pathname } });
        if (error) err.textContent = error.message;
      },
    }, 'Sign in with Google');
    put(app, h('div', { class: 'signin' },
      h('img', { src: '../logo.png', alt: '' }),
      h('h1', null, 'Rentify admin'),
      h('p', { class: 'muted small' }, 'Sign in with the same account you use in the Rentify app. Only admins can see this page.'),
      google,
      h('p', { class: 'or' }, 'or with email and password'),
      h('form', {
        onsubmit: async (e) => {
          e.preventDefault();
          err.textContent = '';
          const { error } = await sb.auth.signInWithPassword({ email: email.value.trim(), password: pw.value });
          if (error) err.textContent = error.message;
        },
      }, h('label', null, 'Email'), email, h('label', null, 'Password'), pw, h('button', { type: 'submit', class: 'ghost' }, 'Sign in')),
      err,
      readConfig() && !(window.RENTIFY_ADMIN_CONFIG || {}).url
        ? h('p', { class: 'small muted' }, h('a', { href: '#', onclick: (e) => { e.preventDefault(); localStorage.removeItem(CONFIG_KEY); location.reload(); } }, 'Change Supabase project'))
        : null));
  }

  // ---------- Shell ----------
  const NAV = [
    ['overview', 'Overview'],
    ['owners', 'Owners'],
    ['subscriptions', 'Subscriptions'],
    ['log', 'Activity log'],
    ['settings', 'Settings'],
  ];
  let mainEl = null;
  function shell(active) {
    mainEl = h('main');
    put(app, h('div', { class: 'shell' },
      h('nav', { class: 'side' },
        h('div', { class: 'brand' }, h('img', { src: '../logo.png', alt: '' }), h('div', null, 'Rentify', h('span', null, 'Admin'))),
        NAV.map(([k, label]) => h('a', { href: '#/' + k, 'aria-current': active === k ? 'page' : null }, label)),
        h('div', { class: 'me' }, me ? me.email : '', h('br'),
          h('button', { class: 'ghost', onclick: async () => { await sb.auth.signOut(); } }, 'Sign out'))),
      mainEl));
    return mainEl;
  }
  function loading(main) { put(main, h('p', { class: 'muted' }, 'Loading…')); }
  function failed(main, e) { put(main, h('div', { class: 'card' }, h('div', { class: 'err' }, e.message))); }

  // ---------- Overview ----------
  function barChart(points) {
    const W = 640, H = 180, P = { l: 28, r: 8, t: 10, b: 24 };
    const max = Math.max(1, ...points.map((p) => p.count));
    const step = Math.max(1, Math.ceil(max / 4));
    const top = step * Math.ceil(max / step);
    const bw = (W - P.l - P.r) / points.length;
    const y = (v) => P.t + (H - P.t - P.b) * (1 - v / top);
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'New owners per day, last 30 days' });
    for (let v = 0; v <= top; v += step) {
      svg.append(s('line', { class: 'grid', x1: P.l, x2: W - P.r, y1: y(v), y2: y(v) }));
      const t = s('text', { class: 'axis', x: P.l - 6, y: y(v) + 4, 'text-anchor': 'end' });
      t.textContent = v;
      svg.append(t);
    }
    const wrap = h('div', { class: 'chart' });
    const tip = h('div', { class: 'tip', hidden: true });
    points.forEach((p, i) => {
      const x = P.l + i * bw;
      const bh = Math.max(0, y(0) - y(p.count));
      const g = s('g');
      const hit = s('rect', { class: 'hit', x, y: P.t, width: bw, height: H - P.t - P.b, fill: 'transparent' });
      const r = Math.min(4, (bw - 2) / 2, bh);
      const bar = s('path', {
        class: 'bar',
        d: bh > 0
          ? `M${x + 1},${y(0)}V${y(p.count) + r}q0,-${r} ${r},-${r}h${bw - 2 - 2 * r}q${r},0 ${r},${r}V${y(0)}z`
          : `M${x + 1},${y(0)}h${bw - 2}`,
      });
      hit.addEventListener('mouseenter', () => {
        tip.hidden = false;
        tip.textContent = date(p.day) + ': ' + p.count + (p.count === 1 ? ' new owner' : ' new owners');
        tip.style.left = ((x + bw / 2) / W) * 100 + '%';
        tip.style.top = (y(p.count) / H) * 100 + '%';
        bar.classList.add('on');
      });
      hit.addEventListener('mouseleave', () => { tip.hidden = true; bar.classList.remove('on'); });
      g.append(hit, bar);
      svg.append(g);
      if ((i % 7 === 0 && i <= points.length - 5) || i === points.length - 1) {
        const t = s('text', { class: 'axis', x: x + bw / 2, y: H - 6, 'text-anchor': 'middle' });
        t.textContent = new Date(p.day + 'T00:00:00+08:00').toLocaleDateString('en-PH', { month: 'short', day: 'numeric', timeZone: TZ });
        svg.append(t);
      }
    });
    wrap.append(svg, tip);
    return wrap;
  }

  function tile(label, value, sub) {
    return h('div', { class: 'tile' }, h('div', { class: 'l' }, label), h('div', { class: 'v' }, value), sub ? h('div', { class: 's' }, sub) : null);
  }

  async function pageOverview() {
    const main = shell('overview');
    loading(main);
    try {
      const d = await rpc('admin_overview');
      const t = d.tiles;
      const ownerLink = (r) => h('a', { href: '#/owner/' + (r.id || r.landlord_id) }, r.name || r.email || 'Unnamed owner');
      const a = d.attention;
      const attention = [];
      if (a.subs_trouble.length) attention.push(h('div', { class: 'card' }, h('h3', null, 'Subscriptions needing attention (' + a.subs_trouble.length + ')'),
        table([
          { label: 'Owner', cell: ownerLink },
          { label: 'Product', cell: (r) => r.product_id },
          { label: 'State', cell: (r) => stateBadge(r.state) },
          { label: 'Ends', cell: (r) => date(r.expiry_time) },
        ], a.subs_trouble)));
      if (a.admin_plans_ending.length) attention.push(h('div', { class: 'card' }, h('h3', null, 'Plans you set that end within 7 days'),
        table([
          { label: 'Owner', cell: ownerLink },
          { label: 'Plan', cell: (r) => planBadge(r.plan) },
          { label: 'Ends', cell: (r) => date(r.plan_until) },
        ], a.admin_plans_ending)));
      if (a.over_limit_count) attention.push(h('div', { class: 'card' }, h('h3', null, 'Over their plan (' + a.over_limit_count + ')'),
        h('p', { class: 'muted small' }, 'Nothing is blocked for them; they just can\'t add more until they switch plans.'),
        table([
          { label: 'Owner', cell: ownerLink },
          { label: 'Plan', cell: (r) => planBadge(r.plan) },
          { label: 'Usage', cell: (r) => usageText(r.usage) },
        ], a.over_limit)));
      if (a.no_property_count) attention.push(h('div', { class: 'card' }, h('h3', null, 'Signed up but no property yet (' + a.no_property_count + ')'),
        table([
          { label: 'Owner', cell: ownerLink },
          { label: 'Email', cell: (r) => r.email || '—' },
          { label: 'Joined', cell: (r) => date(r.created_at) },
        ], a.no_property)));

      put(main, 
        h('div', { class: 'head' }, h('div', null, h('h1', null, 'Overview'), h('div', { class: 'muted small' }, 'Updated ' + dateTime(new Date().toISOString()) + ' (Philippine time)')),
          h('button', { class: 'ghost', onclick: () => route() }, 'Refresh')),
        h('div', { class: 'tiles' },
          tile('Owners', num(t.owners), '+' + num(t.new_7d) + ' this week'),
          tile('Active, last 7 days', num(t.active_7d), num(t.active_30d) + ' in 30 days'),
          tile('Paying owners', num(t.paying), num(t.subs_active) + ' on Google Play'),
          tile('Est. monthly revenue', peso(Math.round(t.mrr_gross * 0.85)), peso(t.mrr_gross) + ' before Google\'s 15%'),
          tile('Properties', num(t.properties)),
          tile('Rooms', num(t.rooms)),
          tile('Active tenants', num(t.tenants)),
          tile('Payments logged this month', num(d.payments_month.count), peso(d.payments_month.php_total) + ' recorded by owners')),
        h('div', { class: 'grid2' },
          h('div', { class: 'card' }, h('h2', null, 'New owners per day'), h('div', { class: 'muted small' }, 'Last 30 days'), barChart(d.signups_30d)),
          h('div', { class: 'card' }, h('h2', null, 'Plan mix'),
            table([
              { label: 'Plan', cell: (r) => h('a', { href: '#/owners?plan=' + encodeURIComponent(r.plan) }, r.label) },
              { label: 'Owners', num: true, cell: (r) => num(r.count) },
              { label: 'Share', num: true, cell: (r) => (t.owners ? Math.round((100 * r.count) / t.owners) : 0) + '%' },
            ], d.plan_mix),
            h('p', { class: 'muted small' }, 'Plan in effect today. Plans are ' + (d.plan_model === 'rent' ? 'priced by monthly rent.' : 'counted by rooms (the rent-based plans aren\'t switched on yet).')))),
        h('div', { style: 'height:18px' }),
        h('h2', null, 'Needs attention'),
        h('div', null, attention.length ? attention : h('div', { class: 'card muted' }, 'Nothing needs attention right now.')));
    } catch (e) { failed(main, e); }
  }

  // ---------- Owners ----------
  const OWNER_FILTERS = [
    ['', 'Everyone'], ['paying', 'Paying'], ['free', 'Free'], ['active7', 'Active in the last 7 days'],
    ['inactive30', 'Inactive 30+ days'], ['no_property', 'No property yet'], ['over_limit', 'Over their plan'],
  ];
  const ownerColumns = [
    { label: 'Owner', cell: (r) => h('div', null, h('b', null, r.name || 'Unnamed'), h('div', { class: 'muted small' }, r.email || '—')), value: (r) => r.name },
    { label: 'Email', value: (r) => r.email },
    { label: 'Sign-in', cell: (r) => providers(r.providers), value: (r) => providers(r.providers) },
    { label: 'Plan', cell: (r) => planBadge(r.effective_plan, r.effective_plan !== 'free' ? r.plan_until : null), value: (r) => planLabel(r.effective_plan) },
    { label: 'Set by', cell: (r) => (r.plan_source === 'play' ? 'Google Play' : 'Admin'), value: (r) => r.plan_source },
    { label: 'Plan ends', value: (r) => r.plan_until || '' },
    { label: 'Properties', num: true, cell: (r) => num(r.properties), value: (r) => r.properties },
    { label: 'Rooms', num: true, cell: (r) => num(r.rooms), value: (r) => r.rooms },
    { label: 'Tenants', num: true, cell: (r) => num(r.tenants), value: (r) => r.tenants },
    { label: 'Usage', cell: (r) => usageText(r.usage), value: (r) => usageText(r.usage) },
    { label: 'Last active', cell: (r) => ago(r.last_active), value: (r) => r.last_active || '' },
    { label: 'Joined', cell: (r) => date(r.created_at), value: (r) => r.created_at },
  ];
  const ownerTableCols = ownerColumns.filter((c) => c.cell && c.label !== 'Plan ends');

  async function pageOwners(params) {
    const main = shell('owners');
    const state = {
      q: params.get('q') || '', plan: params.get('plan') || '', filter: params.get('filter') || '',
      sort: params.get('sort') || 'joined', page: Number(params.get('page') || 0),
    };
    const PAGE = 50;
    const q = h('input', { type: 'search', placeholder: 'Search name, email or mobile', value: state.q, style: 'min-width:260px' });
    const plan = h('select', null, h('option', { value: '' }, 'Any plan'));
    const filter = h('select', null, OWNER_FILTERS.map(([v, l]) => h('option', { value: v, selected: v === state.filter }, l)));
    const sort = h('select', null, [['joined', 'Newest first'], ['active', 'Recently active'], ['name', 'Name']].map(([v, l]) => h('option', { value: v, selected: v === state.sort }, l)));
    const body = h('div');
    const go = (patch) => {
      const n = Object.assign({}, state, patch);
      const p = new URLSearchParams();
      for (const k of ['q', 'plan', 'filter', 'sort', 'page']) if (n[k] && !(k === 'sort' && n[k] === 'joined')) p.set(k, n[k]);
      location.hash = '#/owners' + (p.toString() ? '?' + p : '');
    };
    let timer = null;
    q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => go({ q: q.value.trim(), page: 0 }), 350); });
    plan.addEventListener('change', () => go({ plan: plan.value, page: 0 }));
    filter.addEventListener('change', () => go({ filter: filter.value, page: 0 }));
    sort.addEventListener('change', () => go({ sort: sort.value, page: 0 }));
    const csv = h('button', {
      class: 'ghost',
      onclick: async () => {
        csv.disabled = true;
        try {
          const all = await rpc('admin_owners', { p_search: state.q, p_plan: state.plan, p_filter: state.filter, p_sort: state.sort, p_limit: 1000, p_offset: 0 });
          downloadCsv('rentify-owners-' + todayManila() + '.csv', ownerColumns, all.rows);
        } catch (e) { alertError(e); }
        csv.disabled = false;
      },
    }, 'Export CSV');

    put(main, 
      h('div', { class: 'head' }, h('h1', null, 'Owners'), csv),
      h('div', { class: 'card' }, h('div', { class: 'row' }, q, plan, filter, sort), h('div', { style: 'height:12px' }), body));
    setTimeout(() => { q.focus(); q.setSelectionRange(q.value.length, q.value.length); }, 0);
    put(body, h('p', { class: 'muted' }, 'Loading…'));
    try {
      const [list, meta] = await Promise.all([
        rpc('admin_owners', { p_search: state.q, p_plan: state.plan, p_filter: state.filter, p_sort: state.sort, p_limit: PAGE, p_offset: state.page * PAGE }),
        settingsMeta(),
      ]);
      meta.plan_names.forEach((p) => plan.append(h('option', { value: p, selected: p === state.plan }, planLabel(p))));
      const pages = Math.max(1, Math.ceil(list.total / PAGE));
      put(body, 
        h('div', { class: 'muted small', style: 'margin-bottom:8px' }, num(list.total) + (list.total === 1 ? ' owner' : ' owners')),
        table(ownerTableCols, list.rows, (r) => { location.hash = '#/owner/' + r.id; }),
        pages > 1 ? h('div', { class: 'row', style: 'margin-top:12px' },
          h('button', { class: 'ghost', disabled: state.page === 0, onclick: () => go({ page: state.page - 1 }) }, 'Previous'),
          h('span', { class: 'muted small' }, 'Page ' + (state.page + 1) + ' of ' + pages),
          h('button', { class: 'ghost', disabled: state.page + 1 >= pages, onclick: () => go({ page: state.page + 1 }) }, 'Next')) : null);
    } catch (e) { put(body, h('div', { class: 'err' }, e.message)); }
  }

  // ---------- Owner detail ----------
  async function pageOwner(id) {
    const main = shell('owners');
    loading(main);
    let d;
    try { d = await rpc('admin_owner', { p_id: id }); } catch (e) { failed(main, e); return; }
    const o = d.owner;
    planLabels = Object.assign({}, planLabels, (await settingsMeta()).plan_labels);
    const u = d.usage;
    const records = h('div', { class: 'card' });
    const activePlay = d.subscriptions.find((x) => x.current && !x.test_purchase &&
      ['SUBSCRIPTION_STATE_ACTIVE', 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD', 'SUBSCRIPTION_STATE_ON_HOLD', 'SUBSCRIPTION_STATE_PAUSED'].includes(x.state));

    put(main, 
      h('div', { class: 'head' },
        h('div', null, h('a', { href: '#/owners', class: 'small' }, '← Owners'), h('h1', null, o.name || 'Unnamed owner'), h('div', { class: 'muted' }, o.email || '—')),
        h('div', { class: 'row' },
          h('button', { onclick: () => planDialog(d, activePlay) }, 'Change plan'),
          h('button', { class: 'ghost', onclick: () => trialDialog(d, activePlay) }, 'Give free trial'))),
      h('div', { class: 'grid2' },
        h('div', { class: 'card' }, h('h2', null, 'Plan'),
          h('dl', { class: 'kv' },
            h('dt', null, 'In effect today'), h('dd', null, planBadge(o.effective_plan)),
            h('dt', null, 'On file'), h('dd', null, planLabel(o.plan), o.plan_until ? ' until ' + date(o.plan_until) : ', no end date'),
            h('dt', null, 'Set by'), h('dd', null, o.plan_source === 'play' ? 'Google Play' : 'Admin (Google Play won\'t change it)'),
            h('dt', null, 'Usage'), h('dd', null, usageText(u), u && u.over ? h('span', null, ' ', h('span', { class: 'badge bad' }, 'Over plan')) : null),
            d.plan_model === 'rooms' && o.extra_unit_packs ? [h('dt', null, 'Extra room packs'), h('dd', null, num(o.extra_unit_packs))] : null,
            d.plan_model === 'rooms' && o.high_rent_cap != null ? [h('dt', null, 'High-rent cap'), h('dd', null, num(o.high_rent_cap))] : null)),
        h('div', { class: 'card' }, h('h2', null, 'Account'),
          h('dl', { class: 'kv' },
            h('dt', null, 'Sign-in'), h('dd', null, providers(o.providers)),
            h('dt', null, 'Mobile'), h('dd', null, o.mobile || '—'),
            h('dt', null, 'Country'), h('dd', null, o.country || '—'),
            h('dt', null, 'Terms'), h('dd', null, o.terms_version ? o.terms_version + ', accepted ' + date(o.terms_accepted_at) : 'not accepted'),
            h('dt', null, 'Admin'), h('dd', null, o.is_admin ? 'Yes' : 'No')))),
      h('div', { style: 'height:18px' }),
      h('div', { class: 'card' }, h('h2', null, 'Timeline'),
        h('dl', { class: 'kv' },
          h('dt', null, 'Joined'), h('dd', null, dateTime(d.timeline.joined)),
          h('dt', null, 'First property'), h('dd', null, dateTime(d.timeline.first_property)),
          h('dt', null, 'First payment recorded'), h('dd', null, dateTime(d.timeline.first_payment)),
          h('dt', null, 'Last payment recorded'), h('dd', null, dateTime(d.timeline.last_payment)),
          h('dt', null, 'Payments recorded'), h('dd', null, num(d.timeline.payments_total)),
          h('dt', null, 'Last opened the app'), h('dd', null, d.timeline.last_seen ? dateTime(d.timeline.last_seen) : 'not yet recorded (needs the app update)'),
          h('dt', null, 'Last sign-in'), h('dd', null, dateTime(d.timeline.last_sign_in)))),
      h('div', { class: 'card' }, h('h2', null, 'Properties'),
                table([
          { label: 'Property', cell: (p) => h('span', null, p.name, p.archived ? h('span', null, ' ', h('span', { class: 'badge' }, 'Archived')) : null) },
          { label: 'Place', cell: (p) => [p.city, p.province].filter(Boolean).join(', ') || '—' },
          { label: 'Kind', cell: (p) => p.kind || '—' },
          { label: 'Rooms', num: true, cell: (p) => num(p.rooms) },
          { label: 'Beds / units', num: true, cell: (p) => num(p.beds) },
          { label: 'Active tenants', num: true, cell: (p) => num(p.tenants) },
          { label: 'Payments this month', num: true, cell: (p) => num(p.payments_month) },
          { label: 'Added', cell: (p) => date(p.created_at) },
        ], d.properties)),
      h('div', { class: 'card' }, h('h2', null, 'Google Play subscriptions'),
        table([
          { label: 'Product', cell: (x) => x.product_id + (x.base_plan_id ? ' (' + x.base_plan_id + ')' : '') },
          { label: 'State', cell: (x) => h('span', null, stateBadge(x.state), x.test_purchase ? h('span', null, ' ', h('span', { class: 'badge' }, 'Test')) : null, !x.current ? h('span', { class: 'muted small' }, ' replaced') : null) },
          { label: 'Renews / ends', cell: (x) => date(x.expiry_time) },
          { label: 'Auto-renew', cell: (x) => (x.auto_renewing ? 'On' : 'Off') },
          { label: 'Started', cell: (x) => date(x.created_at) },
          { label: 'Last update', cell: (x) => dateTime(x.updated_at) },
        ], d.subscriptions)),
      records,
      h('div', { class: 'card' }, h('h2', null, 'Admin changes'), logTable(d.log, false)));
    renderRecords(records, o.id);
  }

  function alertError(e) { window.alert(e.message); }

  // ---------- Everything in the owner's account ----------
  const RECORD_TABS = [
    ['units', 'Rooms & units'], ['tenants', 'Tenants'], ['payments', 'Payments'], ['funds', 'Deposits & advances'],
    ['charges', 'Charges (3 months)'], ['files', 'Files & photos'], ['payment_options', 'Payment options'],
    ['meters', 'Meter readings'], ['reminders', 'Reminders'], ['moves', 'Room moves'],
  ];
  const BUCKET = { proof: 'payment-proofs', file: 'tenant-files', meter: 'meter-photos', qr: 'payment-qr' };
  const METHOD = { cash: 'Cash', gcash: 'GCash', maya: 'Maya', bank: 'Bank', other: 'Other' };

  async function showStored(bucket, path, name) {
    try {
      const { data, error } = await sb.storage.from(bucket).createSignedUrl(path, 300);
      if (error) throw new Error(error.message);
      const url = data.signedUrl;
      const isImage = /\.(jpe?g|png|webp|gif|heic)$/i.test(path) || bucket !== 'tenant-files';
      const dlg = h('dialog', { class: 'photo' },
        h('h2', null, name || 'File'),
        isImage ? h('img', { src: url, alt: name || '', style: 'max-width:100%;max-height:70vh;display:block;margin:0 auto;border-radius:10px' })
          : h('p', null, 'This file can\'t be shown here.'),
        h('div', { class: 'actions' },
          h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', class: 'small' }, 'Open in a new tab'),
          h('button', { type: 'button', onclick: () => dlg.close() }, 'Close')));
      dlg.addEventListener('close', () => dlg.remove());
      document.body.append(dlg);
      dlg.showModal();
    } catch (e) { alertError(e); }
  }
  const viewBtn = (bucket, path, name) => (path ? h('button', { class: 'ghost small-btn', onclick: (e) => { e.stopPropagation(); showStored(bucket, path, name); } }, 'View') : '—');

  function tenantDialog(t, data, names) {
    const fields = [
      ['Name', t.name], ['Mobile', t.mobile], ['Messenger', t.messenger_link], ['Room', names.unit(t.unit_id)],
      ['Moved in', date(t.move_in)], ['Moved out', t.move_out ? date(t.move_out) : 'still here'],
      ['Lease', (t.lease_start ? date(t.lease_start) : '—') + ' to ' + (t.lease_end ? date(t.lease_end) : '—')],
      ['Rent', t.rent_basis && t.rent_basis !== 'monthly' ? peso(t.rate) + ' ' + t.rent_basis : peso(t.rate != null ? t.rate : names.rate(t.unit_id)) + ' a month'],
      ['Due day', t.due_day], ['Deposit', peso(t.deposit)],
      ['This month', t.status ? peso(t.status.charged) + ' billed, ' + peso(t.status.paid) + ' paid, balance ' + peso(t.status.balance) + ' (' + t.status.status + ')' : '—'],
      ['Emergency contact', [t.emergency_name, t.emergency_relationship, t.emergency_phone].filter(Boolean).join(', ') || '—'],
      ['Business', t.is_business ? 'Yes' + (t.contact_person ? ', contact ' + t.contact_person : '') + (t.tin ? ', TIN ' + t.tin : '') : 'No'],
      ['Yearly increase', t.escalation_pct ? t.escalation_pct + '%' : '—'], ['Notes', t.notes || '—'], ['Added', dateTime(t.created_at)],
    ];
    const pays = data.payments.filter((p) => p.tenant_id === t.id);
    const files = data.files.filter((f) => f.tenant_id === t.id);
    const dlg = h('dialog', { style: 'max-width:760px' },
      h('h2', null, t.name),
      h('dl', { class: 'kv' }, fields.map(([k, v]) => [h('dt', null, k), h('dd', null, v == null || v === '' ? '—' : v)])),
      h('h3', { style: 'margin-top:16px' }, 'Payments (' + pays.length + ')'),
      table([
        { label: 'Paid', cell: (p) => dateTime(p.paid_at) }, { label: 'Month', cell: (p) => p.period || '—' },
        { label: 'Amount', num: true, cell: (p) => peso(p.amount) }, { label: 'Method', cell: (p) => METHOD[p.method] || p.method },
        { label: 'Ref no.', cell: (p) => p.reference_no || '—' }, { label: 'Receipt', cell: (p) => p.receipt_no || '—' },
        { label: 'Proof', cell: (p) => viewBtn(BUCKET.proof, p.proof_photo, 'Payment proof ' + (p.receipt_no || '')) },
      ], pays),
      files.length ? [h('h3', { style: 'margin-top:16px' }, 'Files'), table([
        { label: 'File', cell: (f) => f.name }, { label: 'Added', cell: (f) => date(f.created_at) },
        { label: '', cell: (f) => viewBtn(BUCKET.file, f.path, f.name) }], files)] : null,
      h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => dlg.close() }, 'Close')));
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
  }

  async function renderRecords(box, ownerId) {
    put(box, h('h2', null, 'Records'), h('p', { class: 'muted' }, 'Loading…'));
    let data;
    try { data = await rpc('admin_owner_data', { p_id: ownerId }); } catch (e) { put(box, h('h2', null, 'Records'), h('div', { class: 'err' }, e.message)); return; }
    const prop = Object.fromEntries(data.properties.map((p) => [p.id, p.name]));
    const roomById = Object.fromEntries(data.rooms.map((r) => [r.id, r]));
    const unitById = Object.fromEntries(data.units.map((u) => [u.id, u]));
    const tenantByUnit = {};
    data.tenants.forEach((t) => { if (!t.move_out || t.move_out > todayManila()) tenantByUnit[t.unit_id] = t; });
    const names = {
      rate: (id) => (unitById[id] ? unitById[id].monthly_rate : null),
      unit: (id) => {
        const u = unitById[id];
        if (!u) return '—';
        const room = (u.room_id && roomById[u.room_id] && (roomById[u.room_id].name || roomById[u.room_id].label)) || u.room_label;
        return [prop[u.property_id], room, u.bed_label].filter(Boolean).join(' · ');
      },
    };
    const tenantName = (r) => r.tenant_name || '—';
    const cols = {
      units: [
        { label: 'Property', cell: (u) => prop[u.property_id] || '—' },
        { label: 'Room', cell: (u) => (u.room_id && roomById[u.room_id] && (roomById[u.room_id].name || roomById[u.room_id].label)) || u.room_label || '—' },
        { label: 'Bed / unit', cell: (u) => u.bed_label || '—' },
        { label: 'Rent', num: true, cell: (u) => peso(u.monthly_rate) },
        { label: 'Tenant now', cell: (u) => (tenantByUnit[u.id] ? tenantByUnit[u.id].name : u.archived_at ? 'archived' : 'vacant') },
        { label: 'Added', cell: (u) => date(u.created_at) },
      ],
      tenants: [
        { label: 'Name', cell: (t) => h('b', null, t.name) },
        { label: 'Room', cell: (t) => names.unit(t.unit_id) },
        { label: 'Mobile', cell: (t) => t.mobile || '—' },
        { label: 'Rent', num: true, cell: (t) => peso(t.rate != null ? t.rate : unitById[t.unit_id] && unitById[t.unit_id].monthly_rate) },
        { label: 'This month', cell: (t) => (t.status ? h('span', { class: 'badge ' + (t.status.status === 'paid' ? 'paid' : t.status.status === 'overdue' ? 'bad' : 'warn') }, t.status.status) : '—') },
        { label: 'Balance', num: true, cell: (t) => (t.status ? peso(t.status.balance) : '—') },
        { label: 'Moved in', cell: (t) => date(t.move_in) },
        { label: 'Moved out', cell: (t) => (t.move_out ? date(t.move_out) : '—') },
      ],
      payments: [
        { label: 'Paid', cell: (p) => dateTime(p.paid_at) }, { label: 'Tenant', cell: tenantName },
        { label: 'Month', cell: (p) => p.period || '—' }, { label: 'Amount', num: true, cell: (p) => peso(p.amount) },
        { label: 'Method', cell: (p) => METHOD[p.method] || p.method }, { label: 'Ref no.', cell: (p) => p.reference_no || '—' },
        { label: 'Receipt', cell: (p) => p.receipt_no || '—' },
        { label: 'Proof', cell: (p) => viewBtn(BUCKET.proof, p.proof_photo, 'Payment proof ' + (p.receipt_no || '')) },
      ],
      funds: [
        { label: 'When', cell: (f) => dateTime(f.created_at) }, { label: 'Tenant', cell: tenantName },
        { label: 'Kind', cell: (f) => [f.fund, f.kind].filter(Boolean).join(' · ') }, { label: 'Amount', num: true, cell: (f) => peso(f.amount) },
        { label: 'Method', cell: (f) => METHOD[f.method] || f.method || '—' }, { label: 'Receipt', cell: (f) => f.receipt_no || '—' },
        { label: 'Note', cell: (f) => f.note || '—' },
      ],
      charges: [
        { label: 'Month', cell: (c) => c.period }, { label: 'Tenant', cell: tenantName },
        { label: 'Charge', cell: (c) => c.label || c.type }, { label: 'Amount', num: true, cell: (c) => peso(c.amount) },
        { label: 'Due', cell: (c) => date(c.due_on) }, { label: 'Details', cell: (c) => c.details || '—' },
      ],
      files: [
        { label: 'File', cell: (f) => f.name }, { label: 'Tenant', cell: tenantName },
        { label: 'Type', cell: (f) => f.mime_type || '—' }, { label: 'Added', cell: (f) => date(f.created_at) },
        { label: '', cell: (f) => viewBtn(BUCKET.file, f.path, f.name) },
      ],
      payment_options: [
        { label: 'Kind', cell: (o) => o.kind }, { label: 'Provider', cell: (o) => o.provider || '—' },
        { label: 'Account name', cell: (o) => o.account_name || '—' }, { label: 'Number', cell: (o) => o.account_number || '—' },
        { label: 'QR', cell: (o) => viewBtn(BUCKET.qr, o.qr_path, 'QR code') },
      ],
      meters: [
        { label: 'Month', cell: (m) => m.period }, { label: 'Meter', cell: (m) => m.meter_name },
        { label: 'Property', cell: (m) => prop[m.property_id] || '—' }, { label: 'Previous', num: true, cell: (m) => num(m.previous) },
        { label: 'Reading', num: true, cell: (m) => num(m.reading) }, { label: 'Read on', cell: (m) => date(m.read_on) },
        { label: 'Photo', cell: (m) => viewBtn(BUCKET.meter, m.photo_path, 'Meter ' + m.meter_name + ' ' + m.period) },
      ],
      reminders: [
        { label: 'Sent', cell: (r) => dateTime(r.sent_at) }, { label: 'Tenant', cell: tenantName },
        { label: 'Channel', cell: (r) => r.channel }, { label: 'Status', cell: (r) => r.status || '—' },
        { label: 'Message', cell: (r) => r.message || '—' },
      ],
      moves: [
        { label: 'Moved on', cell: (m) => date(m.moved_on) }, { label: 'Tenant', cell: tenantName },
        { label: 'From', cell: (m) => names.unit(m.from_unit) }, { label: 'To', cell: (m) => names.unit(m.to_unit) },
        { label: 'New rent', num: true, cell: (m) => peso(m.to_rent) },
      ],
    };
    const rowsOf = { meters: data.meter_readings };
    let tab = 'units';
    const search = h('input', { type: 'search', placeholder: 'Filter these rows', style: 'min-width:220px' });
    const tabs = h('div', { class: 'tabs' });
    const body = h('div');
    const draw = () => {
      put(tabs, RECORD_TABS.map(([k, label]) => h('button', {
        type: 'button', class: k === tab ? '' : 'ghost',
        onclick: () => { tab = k; draw(); },
      }, label + ' (' + (rowsOf[k] || data[k]).length + ')')));
      const q = search.value.trim().toLowerCase();
      const all = rowsOf[tab] || data[tab];
      const rows = q ? all.filter((r) => JSON.stringify(r).toLowerCase().includes(q) || (tab === 'units' && tenantByUnit[r.id] && tenantByUnit[r.id].name.toLowerCase().includes(q))) : all;
      put(body, table(cols[tab], rows, tab === 'tenants' ? (t) => tenantDialog(t, data, names) : null),
        tab === 'tenants' ? h('p', { class: 'muted small' }, 'Click a tenant to see every detail, their payments and files.') : null);
    };
    search.addEventListener('input', draw);
    put(box, h('div', { class: 'head', style: 'margin-bottom:10px' }, h('h2', { style: 'margin:0' }, 'Records'), search),
      h('p', { class: 'muted small' }, 'Everything in this owner\'s account. Opening it is noted in the activity log.'), tabs, body);
    draw();
  }

  function dialog(title, content, submitLabel, onSubmit) {
    const err = h('div', { class: 'err' });
    const btn = h('button', { type: 'submit' }, submitLabel);
    const dlg = h('dialog', null, h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        err.textContent = '';
        btn.disabled = true;
        try {
          await onSubmit();
          dlg.close();
          route();
        } catch (ex) { err.textContent = ex.message; }
        btn.disabled = false;
      },
    }, h('h2', null, title), content, err,
    h('div', { class: 'actions' }, h('button', { type: 'button', class: 'ghost', onclick: () => dlg.close() }, 'Cancel'), btn)));
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
    return dlg;
  }
  function playWarning(activePlay) {
    return activePlay ? h('div', { class: 'note' },
      'This owner pays with Google Play (' + activePlay.product_id + '). After this change the plan is admin-set, so Google Play renewals and cancellations stop changing it until they buy again in the app. Their Play subscription keeps billing them; cancel or refund it in Play Console if needed.') : null;
  }

  function planDialog(d, activePlay) {
    const o = d.owner;
    const plan = h('select', null, d.plan_names.map((p) => h('option', { value: p, selected: p === o.plan }, planLabel(p))));
    const until = h('input', { type: 'date', min: todayManila(), value: o.plan_until || '' });
    const packs = h('input', { type: 'number', min: 0, max: 100, value: o.extra_unit_packs || 0 });
    const cap = h('input', { type: 'number', min: 0, placeholder: 'no cap', value: o.high_rent_cap == null ? '' : o.high_rent_cap });
    const reason = h('textarea', { required: true, minlength: 3, placeholder: 'Why? (saved in the activity log)' });
    const rooms = d.plan_model === 'rooms';
    dialog('Change plan for ' + (o.name || o.email || 'owner'), [
      h('div', { class: 'formgrid' },
        h('div', null, h('label', null, 'Plan'), plan),
        h('div', null, h('label', null, 'Ends on (empty = no end)'), until),
        rooms ? h('div', null, h('label', null, 'Extra room packs (+10 each)'), packs) : null,
        rooms ? h('div', null, h('label', null, 'Pro high-rent cap'), cap) : null),
      h('label', null, 'Reason'), reason,
      playWarning(activePlay),
    ], 'Save plan', () => rpc('admin_set_plan', {
      p_landlord: o.id, p_plan: plan.value, p_until: until.value || null, p_reason: reason.value,
      p_packs: rooms ? Number(packs.value || 0) : 0, p_high_rent_cap: rooms && cap.value !== '' ? Number(cap.value) : null,
    }));
  }

  function trialDialog(d, activePlay) {
    const o = d.owner;
    const paid = d.plan_names.filter((p) => p !== 'free');
    const plan = h('select', null, paid.map((p) => h('option', { value: p }, planLabel(p))));
    const days = h('select', null, [7, 14, 30, 60, 90].map((n) => h('option', { value: n, selected: n === 30 }, n + ' days')), h('option', { value: 'custom' }, 'Custom…'));
    const custom = h('input', { type: 'number', min: 1, max: 366, placeholder: 'days', hidden: true });
    days.addEventListener('change', () => { custom.hidden = days.value !== 'custom'; });
    const reason = h('textarea', { required: true, minlength: 3, placeholder: 'Why? (saved in the activity log)' });
    dialog('Give ' + (o.name || o.email || 'owner') + ' a free trial', [
      h('div', { class: 'formgrid' },
        h('div', null, h('label', null, 'Plan'), plan),
        h('div', null, h('label', null, 'For'), h('div', { class: 'row' }, days, custom))),
      h('p', { class: 'muted small' }, 'Starts today, or adds to the end date if they already have this plan from an admin. When it ends they go back to Free.'),
      h('label', null, 'Reason'), reason,
      playWarning(activePlay),
    ], 'Give trial', () => rpc('admin_give_trial', {
      p_landlord: o.id, p_plan: plan.value, p_days: Number(days.value === 'custom' ? custom.value : days.value), p_reason: reason.value,
    }));
  }

  // ---------- Subscriptions ----------
  async function pageSubscriptions(params) {
    const main = shell('subscriptions');
    const st = params.get('state') || '';
    const pick = h('select', {
      onchange: (e) => { location.hash = '#/subscriptions' + (e.target.value ? '?state=' + e.target.value : ''); },
    }, [['', 'Current'], ['active', 'Active'], ['trouble', 'Needs attention'], ['ended', 'Ended'], ['all', 'Everything, also replaced']]
      .map(([v, l]) => h('option', { value: v, selected: v === st }, l)));
    put(main, h('div', { class: 'head' }, h('h1', null, 'Subscriptions'), pick));
    const body = h('div', null, h('p', { class: 'muted' }, 'Loading…'));
    main.append(body);
    try {
      const d = await rpc('admin_subscriptions', { p_state: st });
      const gross = d.by_product.reduce((a, x) => a + Number(x.monthly || 0), 0);
      put(body, 
        h('div', { class: 'tiles' },
          tile('Paying subscriptions', num(d.by_product.reduce((a, x) => a + x.count, 0)), 'active or in grace period, no tests'),
          tile('Est. monthly revenue', peso(Math.round(gross * 0.85)), peso(gross) + ' before Google\'s 15%')),
        d.by_product.length ? h('div', { class: 'card' }, h('h2', null, 'By product'),
          table([
            { label: 'Product', cell: (x) => x.product_id },
            { label: 'Subscriptions', num: true, cell: (x) => num(x.count) },
            { label: 'Monthly (before Google\'s cut)', num: true, cell: (x) => peso(x.monthly) },
          ], d.by_product)) : null,
        h('div', { class: 'card' },
          table([
            { label: 'Owner', cell: (x) => h('a', { href: '#/owner/' + x.landlord_id }, x.name || x.email || 'Unnamed') },
            { label: 'Product', cell: (x) => x.product_id + (x.base_plan_id ? ' (' + x.base_plan_id + ')' : '') },
            { label: 'State', cell: (x) => h('span', null, stateBadge(x.state), x.test_purchase ? h('span', null, ' ', h('span', { class: 'badge' }, 'Test')) : null, !x.current ? h('span', { class: 'muted small' }, ' replaced') : null) },
            { label: 'Renews / ends', cell: (x) => date(x.expiry_time) },
            { label: 'Auto-renew', cell: (x) => (x.auto_renewing ? 'On' : 'Off') },
            { label: 'Monthly', num: true, cell: (x) => peso(x.monthly) },
            { label: 'Last update', cell: (x) => dateTime(x.updated_at) },
          ], d.rows)),
        h('p', { class: 'muted small' }, 'Revenue is an estimate from list prices; Google Play Console has the real figures. Apple subscriptions aren\'t shown yet.'));
    } catch (e) { put(body, h('div', { class: 'err' }, e.message)); }
  }

  // ---------- Activity log ----------
  const ACTIONS = { set_plan: 'Changed plan', give_trial: 'Gave free trial', add_admin: 'Added admin', remove_admin: 'Removed admin', view_owner_data: 'Opened records' };
  function change(r) {
    const b = r.before || {}, a = r.after || {};
    if (r.action === 'set_plan' || r.action === 'give_trial') {
      const fmt = (x) => (x.plan ? planLabel(x.plan) + (x.plan_until ? ' until ' + date(x.plan_until) : '') + (x.plan_source === 'play' ? ' (Play)' : '') : '—');
      return fmt(b) + ' → ' + fmt(a);
    }
    return a.email || b.email || '';
  }
  function logTable(rows, withOwner) {
    return table([
      { label: 'When', cell: (r) => dateTime(r.at) },
      { label: 'Admin', cell: (r) => r.admin_email || '—' },
      withOwner ? { label: 'Owner', cell: (r) => (r.landlord_id ? h('a', { href: '#/owner/' + r.landlord_id }, r.landlord_email || 'owner') : '—') } : null,
      { label: 'Action', cell: (r) => ACTIONS[r.action] || r.action },
      { label: 'Change', cell: change },
      { label: 'Reason', cell: (r) => r.reason },
    ].filter(Boolean), rows);
  }
  async function pageLog(params) {
    const main = shell('log');
    const page = Number(params.get('page') || 0), PAGE = 100;
    loading(main);
    try {
      const d = await rpc('admin_log_list', { p_limit: PAGE, p_offset: page * PAGE });
      const pages = Math.max(1, Math.ceil(d.total / PAGE));
      put(main, h('div', { class: 'head' }, h('h1', null, 'Activity log')),
        h('div', { class: 'card' }, h('p', { class: 'muted small' }, 'Every change made from this page, newest first.'), logTable(d.rows, true),
          pages > 1 ? h('div', { class: 'row', style: 'margin-top:12px' },
            h('a', { href: '#/log?page=' + Math.max(0, page - 1) }, 'Newer'), h('span', { class: 'muted small' }, 'Page ' + (page + 1) + ' of ' + pages),
            h('a', { href: '#/log?page=' + Math.min(pages - 1, page + 1) }, 'Older')) : null));
    } catch (e) { failed(main, e); }
  }

  // ---------- Settings ----------
  let metaCache = null;
  async function settingsMeta(fresh) {
    if (!metaCache || fresh) {
      metaCache = await rpc('admin_list');
      planLabels = Object.assign({ free: 'Free' }, metaCache.plan_labels);
    }
    return metaCache;
  }
  async function pageSettings() {
    const main = shell('settings');
    loading(main);
    try {
      const d = await settingsMeta(true);
      const email = h('input', { type: 'email', placeholder: 'their Rentify sign-in email', required: true, style: 'min-width:260px' });
      const reason = h('input', { type: 'text', placeholder: 'reason', required: true, minlength: 3 });
      const msg = h('div');
      const alertsCard = h('div', { class: 'card' });
      put(main, h('div', { class: 'head' }, h('h1', null, 'Settings')),
        h('div', { class: 'card' }, h('h2', null, 'Admins'),
          table([
            { label: 'Email', cell: (a) => a.email + (a.is_me ? ' (you)' : '') },
            { label: 'Name', cell: (a) => a.name || '—' },
            { label: 'Added', cell: (a) => date(a.added_at) + (a.added_by_email ? ' by ' + a.added_by_email : '') },
            { label: '', cell: (a) => d.admins.length > 1 ? h('button', {
                class: 'ghost',
                onclick: async () => {
                  const why = window.prompt('Remove ' + a.email + ' as admin? Give a reason:');
                  if (!why) return;
                  try { await rpc('admin_remove', { p_user: a.user_id, p_reason: why }); route(); } catch (e) { alertError(e); }
                },
              }, 'Remove') : '' },
          ], d.admins),
          h('form', {
            class: 'row', style: 'margin-top:14px',
            onsubmit: async (e) => {
              e.preventDefault();
              put(msg, );
              try {
                await rpc('admin_add', { p_email: email.value.trim(), p_reason: reason.value });
                route();
              } catch (ex) { put(msg, h('div', { class: 'err' }, ex.message)); }
            },
          }, email, reason, h('button', { type: 'submit' }, 'Add admin')), msg,
          h('p', { class: 'muted small' }, 'Admins see everything in every owner\'s account (tenants, payments, photos and files) and can change plans. They must have signed in to the Rentify app once.')),
        h('div', { class: 'card' }, h('h2', null, 'Plans'),
          h('p', null, d.plan_model === 'rent'
            ? 'Plans are priced by the owner\'s monthly rent.'
            : 'Plans are counted by rooms. The rent-based plans (migration 4100) aren\'t switched on yet; this page will follow automatically when they are.'),
          h('p', { class: 'muted small' }, 'Plan names in the database: ' + d.plan_names.map(planLabel).join(', '))),
        alertsCard);
      loadAlerts(alertsCard);
    } catch (e) { failed(main, e); }
  }

  const EVENT = { new_owner: 'New owner', upgrade: 'Plan upgrade' };
  async function loadAlerts(box) {
    put(box, h('h2', null, 'Email alerts'), h('p', { class: 'muted' }, 'Loading…'));
    try {
      const a = await rpc('admin_alert_status');
      const state = !a.configured ? h('span', { class: 'badge warn' }, 'Not set up yet')
        : !a.pg_net ? h('span', { class: 'badge warn' }, 'pg_net is off')
        : a.unsent ? h('span', { class: 'badge warn' }, a.unsent + ' waiting') : h('span', { class: 'badge paid' }, 'Working');
      put(box, h('h2', null, 'Email alerts'),
        h('p', null, 'Every admin gets an email when a new owner signs up or an owner upgrades their plan. ', state),
        a.last_error ? h('div', { class: 'err' }, 'Last error: ' + a.last_error) : null,
        table([
          { label: 'When', cell: (e) => dateTime(e.created_at) },
          { label: 'Alert', cell: (e) => EVENT[e.kind] || e.kind },
          { label: 'Owner', cell: (e) => (e.landlord_id ? h('a', { href: '#/owner/' + e.landlord_id }, e.details.name || e.details.email || 'owner') : '—') },
          { label: 'Detail', cell: (e) => (e.kind === 'upgrade' ? (e.details.from_label || e.details.from) + ' → ' + (e.details.to_label || e.details.to) : e.details.email || '') },
          { label: 'Emailed', cell: (e) => (e.sent_at ? dateTime(e.sent_at) : e.attempts ? 'failed ' + e.attempts + '×' : 'waiting') },
        ], a.recent));
    } catch (e) {
      put(box, h('h2', null, 'Email alerts'), h('p', { class: 'muted' }, 'Run the database update 20261215004300_admin_full_view_alerts.sql to turn on alerts.'));
    }
  }

  // ---------- Router ----------
  async function route() {
    const hash = location.hash.replace(/^#\/?/, '');
    const [path, query] = hash.split('?');
    const params = new URLSearchParams(query || '');
    const parts = path.split('/');
    if (!metaCache) { try { await settingsMeta(); } catch (e) { /* the page shows the error */ } }
    switch (parts[0]) {
      case 'owners': return pageOwners(params);
      case 'owner': return pageOwner(parts[1]);
      case 'subscriptions': return pageSubscriptions(params);
      case 'log': return pageLog(params);
      case 'settings': return pageSettings();
      default: return pageOverview();
    }
  }

  let signInMessage = '';
  async function onSession(session) {
    if (!session) { me = null; metaCache = null; renderSignIn(signInMessage); signInMessage = ''; return; }
    let who;
    try { who = await rpc('admin_whoami'); } catch (e) {
      renderSignIn(/admin_whoami|function/i.test(e.message) ? 'The admin database update hasn\'t been run yet.' : e.message);
      return;
    }
    if (!who || !who.is_admin) {
      signInMessage = (who && who.email ? who.email : 'This account') + ' isn\'t a Rentify admin.';
      await sb.auth.signOut();
      return;
    }
    me = who;
    if (!location.hash || location.hash === '#') history.replaceState(null, '', location.pathname + '#/overview');
    route();
  }

  let started = false;
  function start() {
    const cfg = readConfig();
    if (!cfg) { renderSetup(); return; }
    sb = window.supabase.createClient(cfg.url, cfg.key, {
      auth: { flowType: 'pkce', detectSessionInUrl: true, persistSession: true, autoRefreshToken: true, storageKey: 'rentify-admin-auth' },
    });
    let lastUser;
    sb.auth.onAuthStateChange((event, session) => {
      const uid = session ? session.user.id : null;
      if (started && uid === lastUser && event !== 'SIGNED_OUT') return; // token refreshes: nothing to redraw
      started = true;
      lastUser = uid;
      setTimeout(() => onSession(session), 0);
    });
    window.addEventListener('hashchange', () => { if (me) route(); });
  }
  start();
})();
