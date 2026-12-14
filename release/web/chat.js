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
$('chatSend').onclick = () => {
  const text = $('chatIn').value.trim();
  if (!text) { toast('Write what you want first'); return; }
  const a = appInfo();
  const body = `${text}\n\n---\n_Sent from the Stock Paper app${a ? ` ${a.versionName}, screens v${a.webVersion}` : ''}._\n\n<details><summary>My models right now</summary>\n\n\`\`\`json\n${JSON.stringify(modelSnapshot())}\n\`\`\`\n</details>`;
  const title = text.length > 70 ? text.slice(0, 67) + '...' : text;
  let url = `https://github.com/${REPO}/issues/new?labels=app-request&title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
  if (url.length > 6000) url = `https://github.com/${REPO}/issues/new?labels=app-request&title=${encodeURIComponent(title)}&body=${encodeURIComponent(text + '\n\n---\n_Sent from the Stock Paper app._')}`; // very long links get cut by phones
  window.location.href = url; // opens GitHub; tap "Submit new issue" there
  $('chatIn').value = '';
  $('chatHint').textContent = 'Tap "Submit new issue" on the GitHub page, then come back here. Claude checks every hour from 8 AM to 11 PM.';
};
$('chatRefresh').onclick = () => { loadThreads(); checkCommands(true); };

async function loadThreads() {
  $('chatList').innerHTML = '<p class="small muted">Loading your requests...</p>';
  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}/issues?labels=app-request&state=all&creator=${OWNER}&per_page=15`, { headers: { Accept: 'application/vnd.github+json' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const issues = await r.json();
    if (!issues.length) { $('chatList').innerHTML = '<p class="small muted">No requests yet.</p>'; return; }
    const html = [];
    for (const is of issues) {
      let replies = [];
      if (is.comments) {
        const cr = await fetch(is.comments_url + '?per_page=20', { headers: { Accept: 'application/vnd.github+json' } });
        if (cr.ok) replies = await cr.json();
      }
      const status = is.state === 'closed' ? '<span class="up">Done</span>' : replies.length ? '<span class="acc">Replied</span>' : '<span class="muted">Waiting for Claude</span>';
      const ask = esc((is.body || '').split('\n---\n')[0]);
      html.push(`<div class="card"><div class="row between small"><span class="muted">${new Date(is.created_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>${status}</div>
        <div class="bubble me">${ask}</div>
        ${replies.map(c => `<div class="bubble">${esc(c.body.replace(/\n---\n_Generated by[\s\S]*$/, '')).replace(/\n/g, '<br>')}</div>`).join('')}</div>`);
    }
    $('chatList').innerHTML = html.join('');
  } catch (e) { $('chatList').innerHTML = `<p class="small down">Could not load requests (${esc(e.message)}). Check your internet.</p>`; }
}
