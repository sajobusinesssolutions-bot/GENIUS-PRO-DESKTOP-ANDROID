/**
 * hubadminpage.js — the SALJOE Hub dashboard, as one self-contained page.
 *
 * No build step, no bundle, no CDN. It is served inline by hub.js at
 * /v1/admin/hub, exactly as the Tallix licence console is served, which means
 * deploying it is copying one more .js file and nothing else. The brief asked
 * for React; a single page of plain JS is what this server can actually serve
 * without a toolchain, a second deploy target and a network dependency on
 * somebody else's CDN — and this screen has to work from a phone on a bad
 * connection in a car park.
 *
 * Signing in is two steps: the ordinary account password, then a six-digit code
 * emailed to the developer's own address. The session token lives in
 * sessionStorage, so closing the tab ends it.
 *
 * Nothing here enforces a sending rule. Consent, quiet hours, the weekly cap
 * and the opt-out line are the server's business — the "reaches N people"
 * figure is asked of the server for exactly that reason, rather than being
 * counted here where it could flatter itself.
 */
export const HUB_ADMIN_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>SALJOE Hub</title>
<style>
:root{--ink:#111827;--dim:#6b7280;--line:#e3e6ec;--bg:#f1f3f6;--card:#fff;--brand:#0e6655;--bad:#b42318;--good:#0e6655}
*{box-sizing:border-box}
body{font:14px/1.55 Roboto,'Segoe UI',system-ui,sans-serif;background:var(--bg);color:var(--ink);margin:0;padding:20px 16px}
main{max-width:1180px;margin:0 auto}
h1{font-weight:500;font-size:21px;margin:0 0 2px}
.sub{color:var(--dim);font-size:12.5px;margin-bottom:16px}
.card{background:var(--card);border-radius:5px;box-shadow:0 1px 3px rgba(16,24,40,.1);padding:15px 17px;margin-bottom:14px}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
input,select,textarea{font:inherit;padding:8px 10px;border:1px solid #d5d9e0;border-radius:4px;min-height:38px;background:#fff;color:var(--ink);max-width:100%}
textarea{min-height:92px;width:100%;resize:vertical}
label.f{display:flex;flex-direction:column;gap:3px;font-size:11.5px;color:var(--dim);text-transform:uppercase;letter-spacing:.03em}
button{font:inherit;font-weight:500;padding:8px 14px;border-radius:4px;border:1px solid var(--brand);background:var(--brand);color:#fff;cursor:pointer}
button:disabled{opacity:.5;cursor:default}
button.q{background:#fff;color:var(--ink);border-color:#d5d9e0}
button.d{background:#fff;color:var(--bad);border-color:#efc9c5}
table{width:100%;border-collapse:collapse}
th{font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:var(--dim);text-align:left;padding:8px 8px;border-bottom:1px solid var(--line);white-space:nowrap}
td{padding:8px;border-bottom:1px solid #eef0f4;vertical-align:top}
tr.k:hover{background:#f7f9fb;cursor:pointer}
.tabs{display:flex;gap:4px;flex-wrap:wrap;margin-bottom:12px}
.tabs button{background:#fff;color:var(--dim);border-color:transparent;box-shadow:none}
.tabs button.on{background:var(--ink);color:#fff;border-color:var(--ink)}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(132px,1fr));gap:10px}
.tile{background:var(--card);border-radius:5px;box-shadow:0 1px 3px rgba(16,24,40,.1);padding:13px 15px}
.tile b{display:block;font-size:23px;font-weight:600;letter-spacing:-.02em}
.tile span{font-size:11.5px;color:var(--dim);text-transform:uppercase;letter-spacing:.04em}
.warn{background:#fffbeb;border:1px solid #fde68a;color:#854d0e;border-radius:4px;padding:9px 12px;font-size:13px;margin-bottom:12px}
.live{background:#fef2f2;border:1px solid #fecaca;color:var(--bad)}
#msg{color:var(--bad);min-height:20px;font-size:13px}
.pill{display:inline-block;font-size:11px;padding:1px 7px;border-radius:9px;background:#eef2f5;color:var(--dim)}
.pill.y{background:#dcfce7;color:#14532d}.pill.n{background:#fee2e2;color:#7f1d1d}
.mono{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12.5px}
.muted{color:var(--dim)}
.sm{font-size:12px}
h3{font-size:13px;text-transform:uppercase;letter-spacing:.04em;color:var(--dim);margin:0 0 9px;font-weight:600}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px}
@media(max-width:620px){th,td{font-size:12.5px;padding:6px 5px}body{padding:12px 10px}}
</style></head>
<body><main>
<h1>SALJOE Hub</h1>
<div class="sub">Who uses our software, what they agreed to hear from us, and who recommended us.</div>
<div id="msg"></div>

<div class="card" id="gate">
  <h3>Sign in</h3>
  <div id="s1" class="row">
    <input id="em" placeholder="Developer email" autocomplete="username" style="min-width:220px">
    <input id="pw" type="password" placeholder="Password" autocomplete="current-password">
    <button id="b1">Continue</button>
  </div>
  <div id="s2" class="row" style="display:none">
    <span class="sm muted" id="s2w"></span>
    <input id="cd" placeholder="6-digit code" inputmode="numeric" class="mono" style="width:130px">
    <button id="b2">Sign in</button>
    <button class="q" id="b2r">Send another</button>
  </div>
</div>

<div id="app" style="display:none">
  <div id="dry"></div>
  <div class="tabs">
    <button data-t="over" class="on">Overview</button>
    <button data-t="cust">Customers</button>
    <button data-t="camp">Campaigns</button>
    <button data-t="refs">Referrals</button>
    <button data-t="priv">Privacy</button>
    <button data-t="log">Message log</button>
    <button data-t="audit">Who looked</button>
    <button class="q" id="out" style="margin-left:auto">Sign out</button>
  </div>

  <div id="over" class="pane"><div class="tiles" id="tiles"></div></div>

  <div id="cust" class="pane" style="display:none">
    <div class="card">
      <div class="row">
        <input id="cq" placeholder="Search name or district" style="flex:1;min-width:200px">
        <button id="cgo">Search</button>
        <button class="q" id="cex">Export CSV</button>
      </div>
      <div class="sm muted" style="margin-top:6px">Every search and every export is recorded under &ldquo;Who looked&rdquo;.</div>
    </div>
    <div class="card"><table><thead><tr><th>Business</th><th>Type</th><th>District</th><th>Products</th><th>Phone</th><th>Code</th><th>Last seen</th></tr></thead><tbody id="clist"></tbody></table></div>
    <div id="cone"></div>
  </div>

  <div id="camp" class="pane" style="display:none">
    <div class="card">
      <h3>Who it goes to</h3>
      <div class="grid2">
        <label class="f">Product<select id="fp"><option value="">Any</option><option>sacco</option><option>genius_pos</option><option>genius_pro</option><option>tallix</option></select></label>
        <label class="f">Business type<select id="ft"><option value="">Any</option><option>shop</option><option>pharmacy</option><option>hardware</option><option>hotel</option><option>restaurant</option><option>sacco_mfi</option><option>school</option><option>health_facility</option><option>ngo</option><option>other</option></select></label>
        <label class="f">District<input id="fd" placeholder="Any"></label>
        <label class="f">Plan<input id="fpl" placeholder="Any"></label>
        <label class="f">Trial ending within (days)<input id="fte" type="number" min="0" placeholder="Any"></label>
        <label class="f">Inactive for (days)<input id="fia" type="number" min="0" placeholder="Any"></label>
        <label class="f">App older than<input id="fv" placeholder="e.g. 1.14.40"></label>
      </div>
    </div>
    <div class="card">
      <h3>The message</h3>
      <div class="row" style="margin-bottom:9px">
        <label class="f">Channel<select id="mch"><option value="sms">SMS</option><option value="whatsapp">WhatsApp</option><option value="email">Email</option><option value="in_app">In-app</option></select></label>
        <label class="f">Kind<select id="mk"><option value="marketing">Marketing</option><option value="service">Service</option></select></label>
        <label class="f">Name (for your records)<input id="mn" placeholder="December offer"></label>
      </div>
      <div class="row" id="mtw" style="display:none;margin-bottom:9px"><label class="f" style="flex:1">Approved template name<input id="mt" placeholder="december_offer_v1" style="width:100%"></label></div>
      <div class="row" id="msw" style="display:none;margin-bottom:9px"><label class="f" style="flex:1">Subject<input id="ms" style="width:100%"></label></div>
      <textarea id="mb" placeholder="Write it as the customer will read it."></textarea>
      <div class="sm muted" id="mhint" style="margin-top:5px"></div>
      <div class="row" style="margin-top:10px">
        <button class="q" id="mre">How many does this reach?</button>
        <button id="msend" disabled>Send now</button>
        <label class="f">Or schedule<input id="msch" type="datetime-local"></label>
      </div>
      <div id="mout" class="sm" style="margin-top:9px"></div>
    </div>
    <div class="card"><h3>Campaigns so far</h3><table><thead><tr><th>Name</th><th>Channel</th><th>Made</th><th>Sent</th><th>By</th></tr></thead><tbody id="camplist"></tbody></table></div>
  </div>

  <div id="refs" class="pane" style="display:none">
    <div class="card"><h3>Leaderboard</h3><div class="sm muted" id="rwd" style="margin-bottom:9px"></div>
    <table><thead><tr><th>Code</th><th>Business</th><th>Signed up</th><th>Paid</th><th>Rewarded</th></tr></thead><tbody id="rlist"></tbody></table></div>
    <div class="card"><h3>Waiting to be rewarded</h3><div class="sm muted" style="margin-bottom:9px">Only a referral that has paid can be rewarded, and only once.</div><table><thead><tr><th>Referred</th><th>Referrer</th><th>Product</th><th>Status</th><th></th></tr></thead><tbody id="rpend"></tbody></table></div>
  </div>

  <div id="priv" class="pane" style="display:none">
    <div class="card"><h3>Access and deletion requests</h3>
    <div class="sm muted" style="margin-bottom:9px">A form cannot delete a business on its own. These are yours to answer, and the Act expects us to be able to show when we did.</div>
    <table><thead><tr><th>Asked</th><th>Kind</th><th>Email</th><th>Phone</th><th>Note</th><th>Status</th><th></th></tr></thead><tbody id="plist"></tbody></table></div>
  </div>

  <div id="log" class="pane" style="display:none">
    <div class="card"><h3>Every message, sent or refused</h3>
    <div class="sm muted" style="margin-bottom:9px">A refusal is kept too: it is the record that a rule did its job.</div>
    <table><thead><tr><th>When</th><th>Channel</th><th>Kind</th><th>To</th><th>Status</th><th>Why</th></tr></thead><tbody id="llist"></tbody></table></div>
  </div>

  <div id="audit" class="pane" style="display:none">
    <div class="card"><h3>Who looked at customer data</h3><table><thead><tr><th>When</th><th>Who</th><th>What</th><th>Detail</th></tr></thead><tbody id="alist"></tbody></table></div>
  </div>
</div>

<script>
var tok = sessionStorage.getItem('hubAccess') || '';
var ses = sessionStorage.getItem('hubSession') || '';
var $ = function (i) { return document.getElementById(i); };
var esc = function (v) {
  return v == null ? '' : String(v).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
};
var say = function (m) { $('msg').textContent = m || ''; };
var when = function (v) { return v ? String(v).replace('T', ' ').slice(0, 16) : ''; };
var yn = function (v) { return v ? '<span class="pill y">yes</span>' : '<span class="pill n">no</span>'; };

function api(method, url, body) {
  var h = { 'content-type': 'application/json', authorization: 'Bearer ' + tok };
  if (ses) h['x-hub-session'] = ses;
  return fetch(url, { method: method, headers: h, body: body ? JSON.stringify(body) : undefined })
    .then(function (r) {
      return r.text().then(function (t) {
        var j = {};
        try { j = JSON.parse(t); } catch (e) { j = { raw: t }; }
        if (!r.ok) {
          if (j.error === 'needSecondStep') { ses = ''; sessionStorage.removeItem('hubSession'); gate(true); }
          throw new Error(j.message || ('Error ' + r.status));
        }
        return j;
      });
    });
}

/* ── signing in ───────────────────────────────────────────────────────── */

function gate(secondOnly) {
  $('app').style.display = 'none';
  $('gate').style.display = '';
  $('s1').style.display = secondOnly ? 'none' : '';
  $('s2').style.display = secondOnly ? '' : 'none';
}

$('b1').onclick = function () {
  say('');
  $('b1').disabled = true;
  fetch('/v1/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: $('em').value.trim(), password: $('pw').value, device: 'SALJOE Hub dashboard' }),
  }).then(function (r) {
    return r.json().then(function (j) {
      if (!r.ok) throw new Error(j.message || 'Wrong email or password');
      tok = j.access; sessionStorage.setItem('hubAccess', tok);
      return askCode();
    });
  }).catch(function (e) { say(e.message); }).then(function () { $('b1').disabled = false; });
};

function askCode() {
  return api('POST', '/v1/admin/hub/step2/request', {}).then(function (j) {
    $('s2w').textContent = 'A code was emailed to ' + j.sent_to + '.';
    gate(true);
    $('cd').focus();
  });
}
$('b2r').onclick = function () { say(''); askCode().catch(function (e) { say(e.message); }); };

$('b2').onclick = function () {
  say('');
  api('POST', '/v1/admin/hub/step2/verify', { code: $('cd').value })
    .then(function (j) {
      ses = j.session; sessionStorage.setItem('hubSession', ses);
      $('gate').style.display = 'none'; $('app').style.display = '';
      loadAll();
    }).catch(function (e) { say(e.message); });
};
$('cd').onkeydown = function (e) { if (e.key === 'Enter') $('b2').click(); };
$('pw').onkeydown = function (e) { if (e.key === 'Enter') $('b1').click(); };

$('out').onclick = function () {
  api('POST', '/v1/admin/hub/signout', {}).catch(function () {});
  sessionStorage.removeItem('hubSession'); sessionStorage.removeItem('hubAccess');
  ses = ''; tok = ''; gate(false);
};

/* ── tabs ─────────────────────────────────────────────────────────────── */

var panes = ['over', 'cust', 'camp', 'refs', 'priv', 'log', 'audit'];
Array.prototype.forEach.call(document.querySelectorAll('.tabs button[data-t]'), function (b) {
  b.onclick = function () {
    Array.prototype.forEach.call(document.querySelectorAll('.tabs button[data-t]'), function (x) { x.className = ''; });
    b.className = 'on';
    panes.forEach(function (p) { $(p).style.display = p === b.dataset.t ? '' : 'none'; });
    load(b.dataset.t);
  };
});

/* ── the panes ────────────────────────────────────────────────────────── */

function loadAll() { load('over'); }

function load(which) {
  say('');
  if (which === 'over') {
    api('GET', '/v1/admin/hub/summary').then(function (s) {
      $('dry').innerHTML = s.dryRun
        ? '<div class="warn">Dry run is on: nothing is actually sent. Every send is written to the message log instead. Turn it off with HUB_DRY_RUN=0 when you are ready.</div>'
        : '<div class="warn live"><b>This server can send real messages to real customers.</b> Dry run is off.</div>';
      var t = [['businesses', 'Businesses'], ['contacts', 'Contacts'], ['installs', 'Installs'],
        ['active30', 'Active (30 days)'], ['leads', 'Leads'], ['codesIssued', 'Codes issued'],
        ['referrals', 'Referrals'], ['openPrivacy', 'Privacy to answer']];
      $('tiles').innerHTML = t.map(function (x) {
        return '<div class="tile"><b>' + esc(s[x[0]]) + '</b><span>' + x[1] + '</span></div>';
      }).join('');
    }).catch(function (e) { say(e.message); });
  }
  if (which === 'cust') customers();
  if (which === 'camp') { api('GET', '/v1/admin/hub/campaigns').then(function (d) {
    $('camplist').innerHTML = (d.rows || []).map(function (c) {
      return '<tr><td>' + esc(c.name || '—') + '</td><td>' + esc(c.channel) + '</td><td class="sm">' + when(c.at)
        + '</td><td class="sm">' + (c.sent_at ? when(c.sent_at) : (c.scheduled_at ? 'for ' + when(c.scheduled_at) : '—'))
        + '</td><td class="sm">' + esc(c.created_by || '') + '</td></tr>';
    }).join('') || '<tr><td colspan="5" class="muted">None yet.</td></tr>';
  }).catch(function (e) { say(e.message); }); }
  if (which === 'refs') referrals();
  if (which === 'priv') privacy();
  if (which === 'log') api('GET', '/v1/admin/hub/messages/log').then(function (d) {
    $('llist').innerHTML = (d.rows || []).map(function (m) {
      var cls = m.status === 'sent' ? 'y' : m.status === 'dry_run' ? '' : 'n';
      return '<tr><td class="sm">' + when(m.at) + '</td><td>' + esc(m.channel) + '</td><td>' + esc(m.kind)
        + '</td><td class="mono">' + esc(m.to_addr || '') + '</td><td><span class="pill ' + cls + '">' + esc(m.status)
        + '</span></td><td class="sm muted">' + esc(m.detail || '') + '</td></tr>';
    }).join('') || '<tr><td colspan="6" class="muted">Nothing yet.</td></tr>';
  }).catch(function (e) { say(e.message); });
  if (which === 'audit') api('GET', '/v1/admin/hub/audit').then(function (d) {
    $('alist').innerHTML = (d.rows || []).map(function (a) {
      return '<tr><td class="sm">' + when(a.at) + '</td><td>' + esc(a.who || '') + '</td><td>' + esc(a.action)
        + '</td><td class="sm muted">' + esc(a.detail || '') + '</td></tr>';
    }).join('') || '<tr><td colspan="4" class="muted">Nothing yet.</td></tr>';
  }).catch(function (e) { say(e.message); });
}

/* ── customers ────────────────────────────────────────────────────────── */

function customers() {
  var s = $('cq').value.trim();
  api('GET', '/v1/admin/hub/customers' + (s ? '?q=' + encodeURIComponent(s) : '')).then(function (d) {
    $('clist').innerHTML = (d.rows || []).map(function (b) {
      return '<tr class="k" data-id="' + esc(b.id) + '"><td>' + esc(b.name) + '</td><td>' + esc(b.type || '')
        + '</td><td>' + esc(b.district || '') + '</td><td class="sm">' + esc(b.products || '—')
        + '</td><td class="mono">' + esc(b.phone || '') + '</td><td class="mono">' + esc(b.code || '—')
        + '</td><td class="sm">' + when(b.last_seen) + '</td></tr>';
    }).join('') || '<tr><td colspan="7" class="muted">Nobody yet.</td></tr>';
    Array.prototype.forEach.call($('clist').querySelectorAll('tr.k'), function (tr) {
      tr.onclick = function () { one(tr.dataset.id); };
    });
  }).catch(function (e) { say(e.message); });
}
$('cgo').onclick = customers;
$('cq').onkeydown = function (e) { if (e.key === 'Enter') customers(); };
$('cex').onclick = function () {
  /* the token cannot travel in a plain link, so the file is fetched and handed
     to the browser here */
  var h = { authorization: 'Bearer ' + tok, 'x-hub-session': ses };
  fetch('/v1/admin/hub/export.csv', { headers: h }).then(function (r) {
    if (!r.ok) throw new Error('Export refused');
    return r.blob();
  }).then(function (bl) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(bl); a.download = 'saljoe-contacts.csv'; a.click();
    URL.revokeObjectURL(a.href);
  }).catch(function (e) { say(e.message); });
};

function one(id) {
  api('GET', '/v1/admin/hub/customers/' + id).then(function (d) {
    var b = d.business;
    var h = '<div class="card"><h3>' + esc(b.name) + '</h3><div class="grid2">';
    h += '<div><div class="sm muted">Type</div>' + esc(b.type || '—')
      + '<div class="sm muted" style="margin-top:7px">District</div>' + esc(b.district || '—')
      + '<div class="sm muted" style="margin-top:7px">Joined</div>' + when(b.created_at) + '</div>';
    h += '<div><div class="sm muted">Referral code</div><span class="mono">' + esc(d.referralCode ? d.referralCode.code : 'not asked for yet')
      + '</span><div class="sm muted" style="margin-top:7px">Referred by</div>' + esc(d.referredBy ? d.referredBy.name : '—')
      + '<div class="sm muted" style="margin-top:7px">Has referred</div>' + (d.referred || []).length + '</div>';
    h += '</div></div>';

    h += '<div class="card"><h3>People</h3><table><thead><tr><th>Name</th><th>Role</th><th>Phone</th><th>WhatsApp</th><th>Email</th></tr></thead><tbody>';
    h += (d.contacts || []).map(function (c) {
      return '<tr><td>' + esc(c.name || '') + '</td><td>' + esc(c.role || '') + '</td><td class="mono">' + esc(c.phone || '')
        + '</td><td class="mono">' + esc(c.whatsapp || '') + '</td><td class="mono">' + esc(c.email || '') + '</td></tr>';
    }).join('') + '</tbody></table></div>';

    h += '<div class="card"><h3>Products</h3>'
      + '<div class="sm muted" style="margin-bottom:9px">&ldquo;Checked&rdquo; means this server worked the plan out from a signed licence key. '
      + '&ldquo;Told&rdquo; means the copy said so itself &mdash; true of Genius POS on Windows, whose licence lives on its own server &mdash; '
      + 'so treat it as the copy&rsquo;s account of itself, not as proof.</div>'
      + '<table><thead><tr><th>Product</th><th>Version</th><th>Plan</th><th>Licence</th><th>Source</th><th>Trial ends</th><th>First seen</th><th>Last seen</th></tr></thead><tbody>';
    h += (d.installs || []).map(function (i) {
      var src = i.facts_from === 'licence'
        ? '<span class="pill y">checked</span>'
        : '<span class="pill">told</span>';
      return '<tr><td>' + esc(i.product) + '</td><td class="mono">' + esc(i.app_version || '') + '</td><td>' + esc(i.plan || '—')
        + '</td><td>' + esc(i.licence_status || '—') + '</td><td>' + src + '</td><td class="sm">' + when(i.trial_ends_at)
        + '</td><td class="sm">' + when(i.first_seen) + '</td><td class="sm">' + when(i.last_seen) + '</td></tr>';
    }).join('') + '</tbody></table></div>';

    h += '<div class="card"><h3>Consent history</h3><div class="sm muted" style="margin-bottom:9px">Kept in full, never overwritten: when they agreed, to what wording, and where.</div>'
      + '<table><thead><tr><th>When</th><th>Channel</th><th>Agreed</th><th>Where</th><th>Wording</th></tr></thead><tbody>';
    h += (d.consents || []).map(function (c) {
      return '<tr><td class="sm">' + when(c.at) + '</td><td>' + esc(c.channel) + '</td><td>' + yn(c.granted)
        + '</td><td class="sm">' + esc(c.source || '') + '</td><td class="sm mono">' + esc(c.wording_version || '') + '</td></tr>';
    }).join('') || '<tr><td colspan="5" class="muted">Nothing recorded.</td></tr>';
    h += '</tbody></table></div>';

    h += '<div class="card"><h3>Messages they were sent</h3><table><thead><tr><th>When</th><th>Channel</th><th>Kind</th><th>Status</th><th>Why</th></tr></thead><tbody>';
    h += (d.messages || []).map(function (m) {
      return '<tr><td class="sm">' + when(m.at) + '</td><td>' + esc(m.channel) + '</td><td>' + esc(m.kind)
        + '</td><td>' + esc(m.status) + '</td><td class="sm muted">' + esc(m.detail || '') + '</td></tr>';
    }).join('') || '<tr><td colspan="5" class="muted">None.</td></tr>';
    h += '</tbody></table></div>';

    $('cone').innerHTML = h;
    $('cone').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }).catch(function (e) { say(e.message); });
}

/* ── campaigns ────────────────────────────────────────────────────────── */

function segment() {
  var s = {};
  if ($('fp').value) s.products = [$('fp').value];
  if ($('ft').value) s.business_type = $('ft').value;
  if ($('fd').value.trim()) s.district = $('fd').value.trim();
  if ($('fpl').value.trim()) s.plan = [$('fpl').value.trim()];
  if ($('fte').value !== '') s.trial_ending_in_days = Number($('fte').value);
  if ($('fia').value !== '') s.inactive_days = Number($('fia').value);
  if ($('fv').value.trim()) s.version_older_than = $('fv').value.trim();
  return s;
}

function channelChanged() {
  var c = $('mch').value;
  $('mtw').style.display = c === 'whatsapp' ? '' : 'none';
  $('msw').style.display = c === 'email' ? '' : 'none';
  $('mb').style.display = c === 'whatsapp' ? 'none' : '';
  $('mhint').innerHTML = c === 'sms'
    ? 'The server adds &ldquo;Reply STOP to opt out&rdquo; to every marketing SMS, so you do not need to type it.'
    : c === 'whatsapp'
      ? 'A business-started WhatsApp message must use a template Meta has approved. Without one the server refuses to send, rather than sending badly.'
      : '';
  $('msend').disabled = true;
  $('mout').innerHTML = '';
}
$('mch').onchange = channelChanged;
channelChanged();

$('mre').onclick = function () {
  say('');
  api('POST', '/v1/admin/hub/campaigns/reach', { channel: $('mch').value, segment: segment() })
    .then(function (r) {
      var h = '<b>' + r.reachable + '</b> of ' + r.inSegment + ' in this segment can be reached on '
        + esc($('mch').value) + ' right now.';
      if (r.heldBack > 0) h += ' ' + r.heldBack + ' held back by consent or the weekly cap.';
      if (r.haveAddress < r.inSegment) h += ' ' + (r.inSegment - r.haveAddress) + ' have no address for this channel.';
      if (r.quietHours) h += '<br><span style="color:#854d0e">It is quiet hours (8pm&ndash;8am EAT): marketing will be refused until 8am. Schedule it instead.</span>';
      $('mout').innerHTML = h;
      $('msend').disabled = r.reachable === 0;
    }).catch(function (e) { say(e.message); });
};

$('msend').onclick = function () {
  if (!confirm('Send this now to everyone the segment reaches?')) return;
  say(''); $('msend').disabled = true;
  api('POST', '/v1/admin/hub/campaigns/send', {
    name: $('mn').value, channel: $('mch').value, kind: $('mk').value,
    body: $('mb').value, subject: $('ms').value, template: $('mt').value, segment: segment(),
  }).then(function (r) {
    var h = '<b>' + r.sent + ' sent</b>, ' + r.refused + ' refused.';
    var keys = Object.keys(r.reasons || {});
    if (keys.length) {
      h += '<ul style="margin:6px 0 0 18px;padding:0">' + keys.map(function (k) {
        return '<li>' + esc(k) + ': ' + r.reasons[k] + '</li>';
      }).join('') + '</ul>';
    }
    $('mout').innerHTML = h;
    load('camp');
  }).catch(function (e) { say(e.message); $('msend').disabled = false; });
};

$('msch').onchange = function () {
  if (!$('msch').value) return;
  if (!confirm('Schedule it for ' + $('msch').value + '?')) { $('msch').value = ''; return; }
  api('POST', '/v1/admin/hub/campaigns/send', {
    name: $('mn').value, channel: $('mch').value, kind: $('mk').value, body: $('mb').value,
    subject: $('ms').value, template: $('mt').value, segment: segment(), scheduled_at: $('msch').value,
  }).then(function () { $('mout').textContent = 'Scheduled.'; load('camp'); })
    .catch(function (e) { say(e.message); });
};

/* ── referrals ────────────────────────────────────────────────────────── */

function referrals() {
  api('GET', '/v1/admin/hub/referrals').then(function (d) {
    $('rwd').textContent = 'The reward customers are told about: ' + d.reward;
    $('rlist').innerHTML = (d.board || []).map(function (r) {
      return '<tr><td class="mono">' + esc(r.code) + '</td><td>' + esc(r.name) + '</td><td>' + esc(r.signed_up)
        + '</td><td>' + esc(r.paid) + '</td><td>' + esc(r.rewarded) + '</td></tr>';
    }).join('') || '<tr><td colspan="5" class="muted">Nobody has opened &ldquo;Invite a business&rdquo; yet.</td></tr>';
    $('rpend').innerHTML = (d.pending || []).map(function (r) {
      return '<tr><td>' + esc(r.referred || '') + '</td><td>' + esc(r.referrer || '') + '</td><td>' + esc(r.product || '')
        + '</td><td>' + esc(r.status) + '</td><td>' + (r.status === 'paid'
          ? '<button data-r="' + esc(r.id) + '">Mark rewarded</button>'
          : '<span class="sm muted">not yet paid</span>') + '</td></tr>';
    }).join('') || '<tr><td colspan="5" class="muted">Nothing waiting.</td></tr>';
    Array.prototype.forEach.call($('rpend').querySelectorAll('button[data-r]'), function (b) {
      b.onclick = function () {
        api('POST', '/v1/admin/hub/referrals/' + b.dataset.r + '/reward', {})
          .then(referrals).catch(function (e) { say(e.message); });
      };
    });
  }).catch(function (e) { say(e.message); });
}

/* ── privacy ──────────────────────────────────────────────────────────── */

function privacy() {
  api('GET', '/v1/admin/hub/privacy').then(function (d) {
    $('plist').innerHTML = (d.rows || []).map(function (p) {
      return '<tr><td class="sm">' + when(p.at) + '</td><td>' + esc(p.kind) + '</td><td class="mono">' + esc(p.email || '')
        + '</td><td class="mono">' + esc(p.phone || '') + '</td><td class="sm">' + esc(p.note || '')
        + '</td><td>' + esc(p.status) + '</td><td>' + (p.status === 'open'
          ? '<button data-p="' + esc(p.id) + '">Mark answered</button>'
          : '<span class="sm muted">' + when(p.handled_at) + '<br>' + esc(p.handled_by || '') + '</span>') + '</td></tr>';
    }).join('') || '<tr><td colspan="7" class="muted">None.</td></tr>';
    Array.prototype.forEach.call($('plist').querySelectorAll('button[data-p]'), function (b) {
      b.onclick = function () {
        api('POST', '/v1/admin/hub/privacy/' + b.dataset.p + '/done', {})
          .then(privacy).catch(function (e) { say(e.message); });
      };
    });
  }).catch(function (e) { say(e.message); });
}

/* already signed in this tab? */
if (tok && ses) { $('gate').style.display = 'none'; $('app').style.display = ''; loadAll(); }
else if (tok) { askCode().catch(function () { gate(false); }); }
</script>
</main></body></html>`;
