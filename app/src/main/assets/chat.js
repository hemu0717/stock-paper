/* Ask Claude: requests go to the project's GitHub repo as issues; Claude reads them,
   updates the app or your models, and replies. Replies and model changes come back here. */
'use strict';

const REPO = 'hemu0717/stock-paper';
const OWNER = 'hemu0717';
const RAW = `https://raw.githubusercontent.com/${REPO}/main/remote/`;

/* ---------- Remote commands: model changes Claude sends to this phone ---------- */
let applied = load('appliedCmds', []);
function findModel(match) {
  if (!match) return null;
  if (match.id) return byId(match.id);
  const n = String(match.name || '').toLowerCase();
  return lab.find(m => m.name.toLowerCase() === n) || null;
}
function applySet(m, set) {
  if (!set) return;
  if (set.name) m.name = set.name;
  if (set.type && Models[set.type] && set.type !== m.type) { m.type = set.type; m.params = clone(Models[set.type].params); }
  if (set.params) {
    const w = set.params.weights;
    Object.assign(m.params, set.params);
    if (w) m.params.weights = Object.assign({}, m.params.weights || {}, w);
  }
  if (Array.isArray(set.syms)) m.syms = set.syms.slice();
  if (set.sizePct) m.sizePct = set.sizePct;
  if (typeof set.auto === 'boolean') m.auto = set.auto;
}
function applyCommand(c) {
  const out = [];
  for (const a of c.actions || []) {
    try {
      if (a.op === 'addModel') {
        const d = a.def; const m = makeModel(d.type, d.name || 'New model', d.syms || ALL_STOCKS, { auto: false });
        applySet(m, d); lab.push(m); modelLog(m, 'Created by Claude: ' + (c.title || '')); out.push(`Added model "${m.name}"`);
      } else if (a.op === 'updateModel') {
        const m = findModel(a.match); if (!m) { out.push(`Model "${(a.match || {}).name}" not found`); continue; }
        applySet(m, a.set); modelLog(m, 'Changed by Claude: ' + (c.title || '')); out.push(`Updated "${m.name}"`);
      } else if (a.op === 'cloneModel') {
        const src = findModel(a.from); if (!src) { out.push('Model to copy not found'); continue; }
        const m = Object.assign(clone(src), { id: uid(), name: src.name + ' (copy)', parentId: src.id, created: Date.now(), acct: newModelAccount(), log: [], auto: false });
        applySet(m, a.set); lab.push(m); modelLog(m, 'Cloned by Claude: ' + (c.title || '')); out.push(`Made "${m.name}" from "${src.name}"`);
      } else if (a.op === 'resetAccount') {
        const m = findModel(a.match); if (m) { m.acct = newModelAccount(); modelLog(m, 'Account reset by Claude'); out.push(`Reset "${m.name}" account`); }
      } else if (a.op === 'note') out.push(a.text);
    } catch (e) { out.push('Could not apply one change: ' + e.message); }
  }
  return out;
}
async function checkCommands(manual) {
  try {
    const r = await fetch(RAW + 'commands.json?t=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) return;
    const list = (await r.json()).commands || [];
    const fresh = list.filter(c => c.id && !applied.includes(c.id));
    if (!fresh.length) { if (manual) toast('No new changes from Claude'); return; }
    const notes = [];
    for (const c of fresh) { notes.push(...applyCommand(c)); applied.push(c.id); }
    save('appliedCmds', applied); saveLab();
    banner(`<span>Claude updated your models: ${esc(notes.join('; '))}</span><button id="cmdOk">OK</button>`);
    $('cmdOk').onclick = () => $('updBanner').classList.add('hidden');
    if (tab === 'model') renderLab();
    runAllModels(false);
  } catch (e) { if (manual) toast('Could not check for changes'); }
}

/* ---------- Chat screen ---------- */
const TEMPLATES = [
  'Change "Balanced score": buy level 55, sell level 40, and turn auto on',
  'Add a new factor: … and give it …% weight in "Balanced score"',
  'Make a copy of "Buy the dip" with stop-loss 5% and test it',
  'Add stock TCS to "Buy the dip"',
];
function modelSnapshot() {
  return lab.map(m => ({ name: m.name, type: m.type, auto: m.auto, syms: m.syms, sizePct: m.sizePct, params: m.params,
    value: Math.round(modelEquity(m)), trades: m.acct.trades.length }));
}
function renderChat() {
  $('chatTpl').innerHTML = TEMPLATES.map((t, i) => `<button data-t="${i}">${esc(t)}</button>`).join('');
  $('chatTpl').querySelectorAll('button').forEach(b => b.onclick = () => { $('chatIn').value = TEMPLATES[b.dataset.t]; $('chatIn').focus(); });
  loadThreads();
}
/* ---------- GitHub connection (one-time, per device) ---------- */
const ghToken = () => load('ghToken', '');
function ghHeaders() { const h = { Accept: 'application/vnd.github+json' }; if (ghToken()) h.Authorization = 'Bearer ' + ghToken(); return h; }
function renderConnect() {
  const t = ghToken();
  $('chatConn').innerHTML = t
    ? `<div class="row between small"><span class="up">✓ Connected: requests send straight from the app</span><button id="ghChange" class="link">Change</button></div>`
    : `<div class="card small"><b>One-time setup (2 minutes)</b>
        <p>So requests send from inside the app, connect it to your GitHub repo once on this device:</p>
        <ol><li>On GitHub open <a href="https://github.com/settings/personal-access-tokens/new" target="_blank">Settings → Developer settings → Fine-grained tokens → Generate new token</a>.</li>
        <li>Name: <i>Stock Paper app</i>. Expiration: 1 year. Repository access: <b>Only select repositories → stock-paper</b>.</li>
        <li>Permissions → Repository permissions → <b>Issues: Read and write</b>. Nothing else.</li>
        <li>Tap Generate, copy the token, paste it below.</li></ol>
        <input id="ghTok" placeholder="github_pat_..." autocomplete="off" autocapitalize="none">
        <button id="ghSave" class="btn wide1" style="margin-top:8px">Save</button>
        <p class="muted">The token stays only on this device and can only create and read requests on your stock-paper repo.</p></div>`;
  if (t) $('ghChange').onclick = () => { save('ghToken', ''); renderConnect(); };
  else $('ghSave').onclick = async () => {
    const v = $('ghTok').value.trim();
    if (!/^(github_pat_|ghp_)/.test(v)) { toast('That does not look like a GitHub token'); return; }
    const r = await fetch(`https://api.github.com/repos/${REPO}/issues?per_page=1`, { headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + v } }).catch(() => null);
    if (!r || !r.ok) { toast('GitHub did not accept this token'); return; }
    save('ghToken', v); renderConnect(); toast('Connected');
  };
}

/* Claude is woken as soon as a request or reply arrives (GitHub Action on the repo).
   If that did not happen, the hourly check is the fallback. */
function nextCheck() {
  const n = istNow(); const h = (Math.floor(n.mins / 60) + 1) % 24;
  const t = h === 0 ? '12 AM' : h === 12 ? '12 PM' : h > 12 ? `${h - 12} PM` : `${h} AM`;
  return 'around ' + t;
}
const START_GRACE = 10 * 60 * 1000; // how long "Claude is starting" shows before falling back to the hourly note

$('chatSend').onclick = async () => {
  const text = $('chatIn').value.trim();
  if (!text) { toast('Write what you want first'); return; }
  const a = appInfo();
  const who = load('chatName', '');
  const body = `${text}\n\n---\n_Sent from the Stock Paper app${a ? ` ${a.versionName}, screens v${a.webVersion}` : ' (website)'}${who ? ` by ${who}` : ''}._\n\n<details><summary>Models on this device</summary>\n\n\`\`\`json\n${JSON.stringify(modelSnapshot())}\n\`\`\`\n</details>`;
  const title = text.length > 70 ? text.slice(0, 67) + '...' : text;
  if (!ghToken()) {
    let url = `https://github.com/${REPO}/issues/new?labels=app-request&title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
    if (url.length > 6000) url = `https://github.com/${REPO}/issues/new?labels=app-request&title=${encodeURIComponent(title)}&body=${encodeURIComponent(text)}`;
    window.location.href = url; return;
  }
  $('chatSend').textContent = 'Sending...'; $('chatSend').disabled = true;
  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}/issues`, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, ghHeaders()), body: JSON.stringify({ title, body, labels: ['app-request'] }) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    $('chatIn').value = '';
    toast('Sent. Claude is starting on it now.');
    loadThreads();
  } catch (e) { toast('Could not send: ' + e.message); }
  $('chatSend').textContent = 'Send to Claude'; $('chatSend').disabled = false;
};
$('chatRefresh').onclick = () => { loadThreads(); checkCommands(true); };

let pendingWork = false;
async function loadThreads(quiet) {
  if (!quiet) { renderConnect(); $('chatList').innerHTML = '<p class="small muted">Loading your requests...</p>'; }
  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}/issues?labels=app-request&state=all&creator=${OWNER}&per_page=15`, { headers: ghHeaders(), cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const issues = await r.json();
    if (!issues.length) { $('chatList').innerHTML = '<p class="small muted">No requests yet.</p>'; return; }
    const html = []; let pending = false;
    for (const is of issues) {
      let replies = [];
      if (is.comments) {
        const cr = await fetch(is.comments_url + '?per_page=30', { headers: ghHeaders(), cache: 'no-store' });
        if (cr.ok) replies = await cr.json();
      }
      const working = (is.labels || []).some(l => l.name === 'in-progress');
      const last = replies[replies.length - 1], asked = last && /Generated by \[Claude Code\]/.test(last.body);
      const lastAt = new Date(last ? last.created_at : is.created_at).getTime();
      const waiting = is.state === 'open' && !working && !asked;
      if (is.state === 'open' && (working || waiting)) pending = true;
      const status = is.state === 'closed' ? '<span class="up">✓ Done</span>'
        : asked && !working ? '<span class="acc">Claude replied: please answer below</span>'
        : working ? '<span class="acc">● In progress: Claude is working on it</span>'
        : Date.now() - lastAt < START_GRACE ? '<span class="acc">● Sent · Claude is starting</span>'
        : `<span class="muted">Waiting · Claude picks it up ${nextCheck()}</span>`;
      const ask = esc((is.body || is.title || '').split('\n---\n')[0]);
      const msgs = replies.map(c => {
        const fromClaude = /Generated by \[Claude Code\]/.test(c.body);
        const txt = esc(c.body.replace(/\n---\n_Generated by[\s\S]*$/, '')).replace(/\n/g, '<br>');
        return `<div class="bubble ${fromClaude ? '' : 'me'}">${fromClaude ? '<b>Claude:</b> ' : ''}${txt}</div>`;
      }).join('');
      const reply = is.state === 'open' && ghToken() ? `<div class="row gap" style="margin-top:8px"><input data-reply="${is.number}" placeholder="Reply to Claude"><button class="btn" data-send="${is.number}">Send</button></div>` : '';
      html.push(`<div class="card"><div class="row between small"><span class="muted">${new Date(is.created_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>${status}</div>
        <div class="bubble me">${ask}</div>${msgs}${reply}</div>`);
    }
    $('chatList').innerHTML = html.join(''); pendingWork = pending;
    $('chatList').querySelectorAll('[data-send]').forEach(b => b.onclick = async () => {
      const n = b.dataset.send, inp = $('chatList').querySelector(`[data-reply="${n}"]`), text = inp.value.trim(); if (!text) return;
      b.disabled = true;
      const r = await fetch(`https://api.github.com/repos/${REPO}/issues/${n}/comments`, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, ghHeaders()), body: JSON.stringify({ body: text }) }).catch(() => null);
      if (r && r.ok) { toast('Reply sent'); loadThreads(); } else { toast('Could not send reply'); b.disabled = false; }
    });
  } catch (e) { if (quiet) return; $('chatList').innerHTML = `<p class="small down">Could not load requests (${esc(e.message)}). Check your internet.</p>`; }
}

/* While Claude is on a request, refresh the list every 30 s so the status and reply show up by themselves.
   Skipped while you are typing a reply, so nothing you write is lost. */
setInterval(() => {
  if (tab !== 'chat' || document.hidden || !pendingWork || !ghToken()) return;
  const a = document.activeElement;
  if (a && a.closest && a.closest('#chatList') && a.value) return;
  loadThreads(true);
}, 30000);
