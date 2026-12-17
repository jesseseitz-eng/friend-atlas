(() => {
'use strict';
const $=s=>document.querySelector(s);
const ICONS={
 moon:'M21 13.3A9.3 9.3 0 1 1 10.7 3 7.5 7.5 0 0 0 21 13.3Z',
 share:'M12 15V2m-5 5 5-5 5 5M5 10H3v11h18V10h-2',back:'M20 12H4l7-7m-7 7 7 7',next:'M9 6l6 6-6 6',
 map:'M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3z M9 3v15M15 6v15',
 people:'M15 21v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2 M12.5 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M16 3a4 4 0 0 1 0 8M17 14a6 6 0 0 1 5 6v1',
 bookmark:'M5 5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16l-7-4.5L5 21z',
 plus:'M12 5v14M5 12h14',minus:'M5 12h14',x:'M6 6l12 12M18 6L6 18',
 info:'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M12 11v5M12 7.4v.2',
 search:'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0M16 16l5 5',
 globe:'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M2 12h20M12 2q-9 10 0 20 9-10 0-20',
 chat:'M21 11.5a9 9 0 0 1-13 8L3 21l1.5-5a9 9 0 1 1 16.5-4.5ZM8.5 11.7h.1M12 11.7h.1M15.5 11.7h.1',
 meet:'M4 5h13v8a6 6 0 0 1-6 6h-1a6 6 0 0 1-6-6ZM17 7h1a4 4 0 0 1 0 8h-1M3 22h15',
 tip:'M10 13l4-4M14 9l-1 4-3 1-1-1 1-3 4-1ZM22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
 plane:'M3 10l7-2 4-5q2-2 3 0l-1 6 5 4v2l-7-1-3 5 2 2-1 1-4-2-3-4 1-1 3 1 2-4-8-1z',
 pin:'M20 10q0 5-8 12Q4 15 4 10a8 8 0 0 1 16 0ZM15 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
 copy:'M10 8h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2ZM4 15a2 2 0 0 1-1-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2',
 check:'M4 13l5 5L20 6',edit:'M4 16l12-12q2-2 4 0t0 4L8 20l-5 1zM14 6l4 4'
};
function svg(k){return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.85" aria-hidden="true"><path d="'+ICONS[k]+'"/></svg>'}
const icon=k=>'<i>'+svg(k)+'</i>';
document.querySelectorAll('[data-icon]').forEach(i=>i.innerHTML=svg(i.dataset.icon));
const esc=s=>String(s??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[ch]);
const norm=s=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
const aliases={'nyc':'new york city','new york':'new york city','bombay':'mumbai','bangalore':'bengaluru','sf':'san francisco','la':'los angeles','cdmx':'mexico city','bogota':'bogota','rio':'rio de janeiro','hk':'hong kong','new delhi':'delhi'};

const demo = !!window.JTERM_DEMO;
const feed = $('#feed'), query = $('#query'), modal = $('#modal');
const savedKey = demo ? 'fa-demo-bookmarks-v2' : 'fa-jterm-bookmarks';
const types = {
  home_often:['From here · Visits often','Hometown, back often'],
  hometown:['From here','Hometown'], current:['Lives here','I live here'],
  often:['Visits often','I visit often'], lived:['Used to live here','I used to live here'],
  know:['Knows the city','I know it well']
};
const recTypes = {eat:'Food', drink:'Drinks', coffee:'Coffee', do:'Things to do', stay:'Stay', tip:'Tip'};
const header = new URLSearchParams(location.hash.slice(1));
const requestedTrip = new URLSearchParams(location.search).get('trip') || '';
let inviteTrip, joinedPin;
const contributionToken = header.get('invite') || undefined;
// Turn old class and trip URLs into shareable CBS links. Never expose invite or admin fragments.
if (!demo && (location.pathname !== '/cbs' || header.has('admin') || contributionToken)) {
  const hash = header.has('admin') || contributionToken ? '' : location.hash;
  history.replaceState(null, '', '/cbs' + location.search + hash);
}
let db, mine, groups, selected, draft, saved = [], timer, busy = false;
let scope = 'all', visibleProfiles = [];
let tab = 'explore', filter = 'all', suggestions = [], editSuggestions = [];
try {
  const list = JSON.parse(localStorage.getItem(savedKey) || '[]');
  saved = list.filter(c => typeof c.name === 'string' && typeof c.country === 'string' &&
    typeof c.key === 'string' && Number.isFinite(c.lng) && Number.isFinite(c.lat));
} catch { /* Browsing is available when storage is disabled. */ }

const cityKey = p => JSON.stringify([norm(p.city || p.name), norm(p.country || '')]);
const byId = id => db.profiles.find(p => p.id === id);
const at = (p,g) => p.places.find(pin => cityKey(pin) === g.key);
const lookup = key => groups.find(g => g.key === key) || saved.find(g => g.key === key) || suggestions.find(g => g.key === key);
const count = n => n + (n === 1 ? ' classmate' : ' classmates');
const first = p => p.name.split(' ')[0];
const isSaved = g => saved.some(c => g.key === c.key);
const isMumbai = g => norm(g.name.split(',')[0]) === 'mumbai' && norm(g.country) === 'india';
const detail = g => ({name:g.name, country:g.country, lat:g.lat, lng:g.lng, key:g.key, people:[]});

// Common experiences are optional, and belong to a person across all their cities.
const typesOfTags = {
  groups: {title:'Trips, clubs & groups', input:'trip', example:'e.g. Brazil GIP or Ski Club', max:20},
  courses: {title:'Classes', input:'course', example:'e.g. Negotiations', max:40}
};
const labelsFor = (p,k) => p?.[k] ?? (k==='groups' && p?.trip ? p.trip.split(' · ') : []);
const isJTerm = s => /^j[\s‐‑–-]*term$/.test(norm(s));
const tagKey = s => isJTerm(s) ? 'j-term' : norm(s).replace(/[’']/g,'').replace(/\s+/g,' ');
const tagMatch = (label,q) => tagKey(label).includes(tagKey(q));
const overlap = (p,k) => !mine || p.mine ? [] : labelsFor(p,k).filter(t=>labelsFor(mine,k).some(m=>tagKey(m)===tagKey(t)));
const common = p => [...overlap(p,'courses'),...overlap(p,'groups')];
const fullTags = p => [...labelsFor(p,'groups'),...labelsFor(p,'courses')];
function tagLink(t,shared=false) {
  return `<button type="button" class="topic ${shared?'shared':''}" data-action="trip" data-key="${esc(t)}" title="Find classmates · ${esc(t)}">${esc(t)}</button>`;
}
function profileTopics(p,match) {
  const classes = labelsFor(p,'courses'), trips=labelsFor(p,'groups'), both=common(p);
  const links=a=>a.map(t=>tagLink(t,both.includes(t))).join('');
  const shared = both.length ? `<div class="mutual">In common · ${both.map(esc).join(' · ')}</div>` : '';
  const tripList = trips.length ? `<div class="topics">${links(trips)}</div>` : '';
  const expanded = classes.length<=4 || (match && classes.some(t=>tagMatch(t,match)));
  return shared+tripList+(classes.length?`<details class="classList" ${expanded?'open':''}><summary>${classes.length} ${classes.length===1?'class':'classes'}</summary>
    <div class="topics">${links(classes)}</div></details>`:'');
}
function cardTopics(p) {
  const together=common(p), trips=labelsFor(p,'groups'), classes=labelsFor(p,'courses');
  const label=together[0] || trips[0] || classes[0];
  if(!label) return '';
  const more=together.length ? together.length-1 : trips.length+classes.length-1;
  return `<button class="trip ${together.length?'shared':''}" data-action="trip" data-key="${esc(label)}" data-id="${esc(p.id)}">${together.length?'Both · ':trips.length?icon('plane'):''}${esc(label)}</button>`+
    (more>0?`<button class="moreTopics" data-action="person" data-id="${esc(p.id)}" aria-label="Show ${more} more ${together.length?'in common':'classes and groups'}">+${more}</button>`:'');
}

let edits;
function optionalEditor(){
  edits={groups:[...labelsFor(mine,'groups')],courses:[...labelsFor(mine,'courses')]};
  return `<details id="extras"><summary>Classes, trips & clubs <span>Optional</span></summary>
    <p class="hint">Tap a suggestion or type your own. To add several at once, separate them with semicolons.</p>
    ${Object.entries(typesOfTags).map(([k,c])=>`<section class="tagEdit">
      <label for="${c.input}">${c.title}</label>
      <div class="tagRow"><input id="${c.input}" autocomplete="off" data-topic="${k}" placeholder="${c.example}" enterkeyhint="done">
      <button class="round" type="button" data-action="addTopic" data-kind="${k}" aria-label="${k==='courses'?'Add class':'Add trip or group'}">${icon('plus')}</button></div>
      <div id="pick-${k}" class="topics choices"></div>
      <div id="chosen-${k}" class="topics" aria-live="polite"></div>
    </section>`).join('')}
  </details>`;
}
function topicSuggestions(k) {
  const q=$('#'+typesOfTags[k].input).value.trim(),used=new Set(edits[k].map(tagKey));
  const counts=new Map();
  for(const p of db.profiles) {
    for(const t of labelsFor(p,k)){
      const id=tagKey(t);
      if(used.has(id) || (k==='groups' && isJTerm(t)) || (q&&!tagMatch(t,q)))continue;
      if(!counts.has(id))counts.set(id,{label:t,n:0});
      counts.get(id).n++;
    }
  }
  const results=[...counts.values()].sort((a,b)=>b.n-a.n || a.label.localeCompare(b.label)).slice(0,6);
  $('#pick-'+k).innerHTML=results.map(({label})=>`<button class="topic" type="button" data-action="addTopic" data-kind="${k}" data-key="${esc(label)}">+ ${esc(label)}</button>`).join('');
}
function drawTopics(k){
  $('#chosen-'+k).innerHTML=edits[k].map((t,i)=>`<button type="button" class="topic shared" data-action="removeTopic" data-kind="${k}" data-index="${i}" aria-label="Remove ${esc(t)}">${esc(t)} ${icon('x')}</button>`).join('');
  topicSuggestions(k);
  if (k==='groups' && $('#jtermTopic')) {
    const on = edits.groups.some(isJTerm);
    $('#jtermTopic').setAttribute('aria-pressed',String(on));
    $('#jtermTopic').innerHTML = icon(on?'check':'plus') + 'J-Term';
  }
  if (k==='groups' && $('#inviteTopic')) {
    const added = edits.groups.some(t=>tagKey(t)===tagKey(inviteTrip));
    $('#inviteTopic').setAttribute('aria-pressed',String(added));
    $('#inviteTopic').innerHTML = icon(added?'check':'plus') + esc(inviteTrip) + (added?' · Added':'');
  }
}
function addTopic(k,custom) {
  const c=typesOfTags[k], el=$('#'+c.input);
  const parts=custom!==undefined?[custom]:el.value.split(/[\n;·]+/);
  const next=[...edits[k]];
  for(const s of parts) {
    const t=isJTerm(s)?'J-Term':s.trim().replace(/\s+/g,' ');
    if(!t || next.some(a=>tagKey(a)===tagKey(t)))continue;
    if(t.length>100 || next.length>=c.max){
      fail(`Keep ${c.title.toLowerCase()} to ${c.max} entries of up to 100 characters each.`);
      return false;
    }
    next.push(t);
  }
  edits[k]=next;
  if(custom===undefined) el.value='';
  $('#error').textContent='';
  drawTopics(k);
  return true;
}


function avatar(p) {
  if (demo && p.photo?.startsWith('data:image/jpeg;base64,')) return `<img class="avatar" alt="" src="${esc(p.photo)}">`;
  const tones = [['#cfe9df','#15544a'],['#f8d9c6','#884120'],['#f5e7bf','#695325'],['#d6e4f5','#344b7a'],['#ebe0f4','#704081']];
  const [bg,fg] = tones[p.name.charCodeAt(0) % tones.length] || tones[0];
  const initials = p.name.split(/\s+/).slice(0,2).map(w => [...w][0]).join('').toUpperCase();
  return `<span class="avatar" style="--tone:${bg};--fg:${fg}">${esc(initials)}</span>`;
}
window.avatar = avatar;
window.esc = esc;
async function api(path, method='GET', body) {
  if (demo) return window.JTERM_DEMO(path, { method, body });
  let res;
  try {
    res = await fetch(path, { method, credentials:'same-origin', headers:body ? {'Content-Type':'application/json'} : {}, body:JSON.stringify(body) });
  } catch { throw Error('Check your connection and try again.'); }
  const json = await res.json().catch(() => null);
  if (!res.ok || !json) throw Error(json?.error || 'Couldn’t reach Friend Atlas. Please try again.');
  return json;
}
function toast(msg) {
  clearTimeout(timer);
  $('#toast').textContent = msg;
  timer = setTimeout(() => $('#toast').textContent = '', 3200);
}
function dialog(title,body) {
  modal.innerHTML = `<div class="cap"><h2 id="dialogTitle">${esc(title)}</h2>
    <button class="round" type="button" data-action="close" aria-label="Close">${icon('x')}</button></div>
    <div class="inside">${body}</div>`;
  if (!modal.open) modal.showModal();
  modal.scrollTop = 0;
}
function resetSearch() {
  query.value = '';
  $('#matches').hidden = true;
  suggestions = [];
}
// Filtering is purely for browsing. Keep the full directory for editing and tag suggestions.
function rebuildMap(focusKey) {
  visibleProfiles = scope==='jterm' ? db.profiles.filter(p=>labelsFor(p,'groups').some(isJTerm)) : db.profiles;
  const table = new Map();
  for (const p of visibleProfiles) {
    for (const pin of p.places) {
      const key = cityKey(pin);
      if (!table.has(key)) table.set(key,detail({...pin, name:pin.city, key}));
      const people = table.get(key).people;
      if (!people.includes(p)) people.push(p);
    }
  }
  groups = [...table.values()].sort((a,b) => b.people.length-a.people.length || a.name.localeCompare(b.name));
  selected = focusKey === undefined && demo ? groups.find(isMumbai) : lookup(focusKey);
}
async function refresh(focusKey) {
  try {
    db = await api('/api/jterm/profiles');
    mine = db.profiles.find(p => p.mine);
    // An invitation may suggest an existing group. Only a deliberate tap adds it.
    inviteTrip = requestedTrip.trim() && requestedTrip.length<=100
      ? (isJTerm(requestedTrip) ? 'J-Term' : db.profiles.flatMap(p=>labelsFor(p,'groups')).find(t=>tagKey(t)===tagKey(requestedTrip))) : '';
    rebuildMap(focusKey);
    $('#myPlaces').innerHTML = mine ? icon('edit')+'My profile' : icon('plus')+'Add yourself';
    $('#myPlaces').disabled = query.disabled = false;
    if (demo) {
      $('.share').dataset.action = 'about';
      $('.share').setAttribute('aria-label','About this private preview');
      $('.share').innerHTML = icon('info')+'<span>Sample data</span>';
    }
    render(true);
  } catch (e) {
    $('#myPlaces').disabled = query.disabled = true;
    feed.innerHTML = `<h1>We couldn’t load the map.</h1><p>${esc(e.message)}</p><button class="primary" data-action="retry">Try again</button>`;
  }
}
function cityRow(g, action='city') {
  const tips = action==='city' ? g.people.reduce((n,p)=>n+(at(p,g)?.recommendations?.length || 0),0) : 0;
  const guide = tips ? ' · '+tips+(tips===1?' recommendation':' recommendations') : '';
  return `<button type="button" class="row" data-action="${action}" data-key="${esc(g.key)}">
    <span class="spot">${icon('pin')}</span><span class="flex"><b>${esc(g.name)}</b><small>${esc(g.country)}${guide}</small></span>
    <span class="stack">${g.people.slice(0,3).map(avatar).join('')}</span>
    ${g.people.length ? `<b class="num">${g.people.length}</b>` : ''}${icon('next')}</button>`;
}
function personRow(p) {
  const q=query.value.trim();
  const matched=q && fullTags(p).find(t=>tagMatch(t,q));
  const together=common(p);
  const subtitle=matched || (together.length?'Both · '+together[0]:labelsFor(p,'groups')[0]);
  return `<button type="button" class="row" data-action="person" data-id="${esc(p.id)}">${avatar(p)}
    <span class="flex"><b>${esc(p.name)}${p.mine?' (you)':''}</b>
    <small>${esc([subtitle,...p.places.map(x=>x.city)].filter(Boolean).join(' · '))}</small></span>${icon('next')}</button>`;
}
function status(pin) {
  return `<div class="badges">${pin.meet ? icon('meet')+'Meet up' : ''}${pin.tips ? icon('tip')+'Local tips' : ''}</div>`;
}
function card(p, g) {
  const pin = at(p,g);
  const can = pin.meet || pin.tips;
  const recs = pin.recommendations.length;
  return `<article><button class="person" data-action="person" data-id="${esc(p.id)}">
    ${avatar(p)}<span class="flex"><b>${esc(p.name)}${p.mine?' (you)':''}</b>
    <small>${esc(types[pin.pinType]?.[0] || 'Knows the city')}</small></span></button>
    <button class="round reach" data-action="${p.mine?'edit':can?'chat':'person'}" data-id="${esc(p.id)}"
      aria-label="${p.mine?'Edit':can?'Draft a message to':'View'} ${esc(p.name)}">${icon(p.mine?'edit':can?'chat':'next')}</button>
    <div class="details">${pin.note ? `<p>${esc(pin.note)}</p>` : ''}
    <div class="meta">${cardTopics(p)}
      ${status(pin)}</div>
    ${recs || p.mine ? `<button class="link" data-action="person" data-guide="true" data-id="${esc(p.id)}">${recs?recs+' recommendation'+(recs===1?'':'s'):'Add a recommendation'} ${icon('next')}</button>`:''}
    </div></article>`;
}
function art() {
  return `<img class="art" src="${window.JTERM_COVER || '/jterm-mumbai.jpg'}" alt="">`;
}
function destination(g) {
  const savedNow = isSaved(g);
  const people = g.people.filter(p => filter==='all' || at(p,g)[filter]);
  return `<div class="hero ${isMumbai(g)?'illustrated':''}">${isMumbai(g)?art():''}
    <div class="heroButtons"><button data-action="home">${icon('back')}All cities</button>
    <button class="round book" data-action="save" aria-pressed="${savedNow}" aria-label="${savedNow?'Unsave':'Save'} ${esc(g.name)}">${icon('bookmark')}</button></div>
    <div><span class="kicker">${esc(g.country)}</span><h1>${esc(g.name)}</h1></div></div>
    ${g.people.length ? `<div class="filters"><h2>${count(g.people.length)}</h2>
    <div>${Object.entries({all:'All',meet:'Meet up',tips:'Local tips'}).map(([k,v])=>
      `<button data-action="filter" data-filter="${k}" aria-pressed="${filter===k}">${v}</button>`).join('')}</div></div>` : ''}
    ${welcome(g)}
    ${people.map(p=>card(p,g)).join('') || `<div class="empty"><h2>${g.people.length?'No matches for that filter':scope==='jterm'?'No J-Term classmates here yet':'Nobody here yet'}</h2>
    ${g.people.length?'<button class="link" data-action="reset">Show all classmates</button>':scope==='jterm'?'<button class="link" data-action="scope" data-scope="all">Show all CBS here</button>':'<p>Someone in the group might still know the city.</p>'}
    ${!g.people.length && !blocked() && (mine?.places.length||0)<32 ? `<button data-action="listHere" class="primary">${icon('plus')}Add this city to my profile</button>` : ''}
    <button data-action="ask" class="secondary">${icon('chat')}Ask a group chat</button></div>`}`;
}
function welcome(g) {
  const pin = mine && at(mine,g);
  if (!pin || pin.id!==joinedPin || blocked()) return '';
  return `<section class="invite welcome">
    <button class="round" data-action="dismiss" aria-label="Dismiss suggestion">${icon('x')}</button>
    <div class="kicker">You’re on the map</div>
    <h2>What would you tell a friend that Google wouldn’t?</h2>
    <div class="topics">
      <button class="topic" data-action="recommend" data-pin="${pin.id}" data-kind="tip">${icon('tip')}A local tip</button>
      <button class="topic" data-action="recommend" data-pin="${pin.id}" data-kind="night">${icon('moon')}A night out</button>
    </div>
  </section>`;
}
function tripInvite() {
  if(!inviteTrip) return '';
  const matches = p=>labelsFor(p,'groups').some(t=>tagKey(t)===tagKey(inviteTrip));
  const member = matches(mine);
  const people = visibleProfiles.filter(matches);
  return `<section class="invite"><div class="kicker">Columbia Business School</div>
    <h1>${esc(inviteTrip)}</h1>
    <p>${member?'Find each other the next time you travel.':'Where should we hit you up? Add your name and one city.'}</p>
    ${!member&&!blocked()?`<button class="primary" data-action="edit">${icon('plus')}${mine?'Edit my groups':'Add my city'}</button>`:''}
    ${people.length?`<button class="link" data-action="trip" data-key="${esc(inviteTrip)}">See ${count(people.length)} ${icon('next')}</button>`:''}
  </section>`;
}
function emptyCohort() {
  return `<section class="empty"><h2>No J-Term tags yet</h2>
    <p>Only people who add J-Term to their profile appear here.</p>
    ${!blocked()?'<button class="primary" data-action="edit" data-join="jterm">Add yourself to J-Term</button>':''}
    <button class="link" data-action="scope" data-scope="all">View all CBS</button></section>`;
}
function home() {
  if (scope==='jterm' && !visibleProfiles.length) return emptyCohort();
  const invite = tripInvite();
  if (invite) return invite + cityList();
  return `<div class="intro"><p class="kicker">Columbia Business School</p>
    <h1>Where are you headed?</h1><p>Find classmates who live there, grew up there or keep going back.</p></div>
    ${scope==='all' && db.profiles.length<4 ? `<button class="hero illustrated teaser" data-action="example">${art()}
      <span class="kicker">See an example</span><strong>A trip to Mumbai ${icon('next')}</strong></button>`:''}
    ${cityList()}`;
}
function cityList() {
  return `${groups.length ? `<h2 class="sectionTitle">${groups.length} ${groups.length===1?'city':'cities'} <small>${count(visibleProfiles.length)}</small></h2>` : '<button class="primary" data-action="edit">Add the first city</button>'}
    ${groups.map(g=>cityRow(g)).join('')}`;
}
function render(focus=false) {
  document.body.dataset.tab = tab;
  $('.scope').hidden = false;
  document.querySelectorAll('.scope button').forEach(b=>b.setAttribute('aria-pressed',String(scope===b.dataset.scope)));
  document.querySelectorAll('[data-tab]').forEach(b => {
    if (b.tagName==='BUTTON') b.setAttribute('aria-pressed', String(tab === b.dataset.tab));
  });
  let page;
  if (tab==='people') page = `<h1>Classmates</h1><p>Find someone by name, city, class, trip or club.</p>` +
    (scope==='jterm' && !visibleProfiles.length ? emptyCohort() : visibleProfiles.slice().sort((a,b)=>a.name.localeCompare(b.name)).map(personRow).join(''));
  else if (tab==='saved') page = `<h1>Saved cities</h1><p>Only you can see these in this browser.</p>` +
    (saved.map(c=>cityRow(lookup(c.key))).join('') || `<div class="empty">${icon('bookmark')}<h2>Planning a trip?</h2><p>Tap the bookmark on a city to keep it here.</p><button class="secondary" data-action="home">Explore the map</button></div>`);
  else page = selected ? destination(selected) : home();
  feed.innerHTML = page + `<footer><button data-action="about">${icon('info')}${demo?'Private preview · Sample data':'Who can see this map?'}</button>
    ${db.isOwner ? `<a href="/join/${encodeURIComponent(db.code)}">Manage map</a>`:''}</footer>`;
  feed.scrollTop = 0;
  const points = selected && !groups.some(g=>g.key===selected.key) ? [...groups,selected] : groups;
  window.JMap?.draw(points,selected?.key || null,focus);
}
function openView(city, nextTab='explore') {
  if (modal.open) modal.close();
  selected = city;
  tab = nextTab;
  filter = 'all';
  resetSearch();
  query.blur();
  render(true);
}
function toggleSave() {
  const remove = isSaved(selected);
  const next = remove ? saved.filter(g=>g.key!==selected.key) : [detail(selected),...saved];
  try { localStorage.setItem(savedKey, JSON.stringify(next)); }
  catch { return toast('Allow local storage to save cities in this browser.'); }
  saved = next;
  const button = $('.book');
  button.setAttribute('aria-pressed', String(!remove));
  button.setAttribute('aria-label', (remove?'Save ':'Unsave ')+selected.name);
  toast(remove ? 'Removed from saved cities' : 'Saved '+selected.name);
}


function recommendationList(pin, own, expanded = false) {
  const recs=pin.recommendations;
  function row(r) {
    const name = /^https?:\/\//i.test(r.url||'') ? `<a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.name)}</a>` : esc(r.name);
    return `<div class="rec">
      ${own && Number.isInteger(r.id) ? `<button class="round change" data-action="editRec" data-pin="${pin.id}" data-rec="${r.id}" aria-label="Edit ${esc(r.name)}">${icon('edit')}</button>` : ''}
      <b>${recs.length<=5?esc(recTypes[r.category] || 'Tip')+' · ':''}${name}</b>
      ${r.note?`<p>${esc(r.note)}</p>`:''}</div>`;
  }
  if (recs.length<=5) return recs.map(row).join('');
  const sections = new Map();
  for (const r of recs) {
    const label=Object.hasOwn(recTypes,r.category)?recTypes[r.category]:'Tip';
    if(!sections.has(label)) sections.set(label,[]);
    sections.get(label).push(r);
  }
  return `<div class="recGroups">${[...sections].map(([label,list])=>
    `<details${expanded?' open':''}><summary>${esc(label)} <span>${list.length}</span><small>${list.slice(0,3).map(r=>esc(r.name)).join(' · ')}</small></summary>${list.map(row).join('')}</details>`
  ).join('')}</div>`;
}
function showProfile(p,match='',guide=false) {
  const places = p.places.slice().sort((a,b)=>Number(cityKey(b)===selected?.key)-Number(cityKey(a)===selected?.key));
  dialog(p.name, `<div class="summary">${avatar(p)}<div><b>Columbia Business School</b><small>${places.length} ${places.length===1?'city':'cities'}</small></div>
    ${p.mine?'<button class="secondary" data-action="edit">Edit profile</button>':''}</div>`+profileTopics(p,match)+
    places.map(pin => `<div class="place">
      <button class="placeName" data-action="city" data-key="${esc(cityKey(pin))}">${esc(pin.city)} ${icon('next')}</button>
      <small>${esc(types[pin.pinType]?.[0] || 'Knows the city')} · ${esc(pin.country)}</small>
      ${pin.note?`<p>${esc(pin.note)}</p>`:''}${status(pin)}
      ${p.mine ? `<button class="link" data-action="recommend" data-pin="${Number(pin.id)}">${icon('plus')}Add a recommendation</button>` :
        (pin.meet || pin.tips ? `<button class="link" data-action="chat" data-id="${esc(p.id)}" data-pin="${Number(pin.id)}">${icon('chat')}Message ${esc(first(p))}</button>` : '')}
      ${recommendationList(pin,p.mine,guide && cityKey(pin)===selected?.key)}
      </div>`).join(''));
}
function compose(title, value, help, label='Copy message') {
  dialog(title, `<p>${esc(help)}</p><textarea id="message" aria-label="Text to copy" rows="5">${esc(value)}</textarea>
    <button class="primary full" data-action="copy">${icon('copy')}${label}</button><small id="copied" role="status">Nothing gets sent automatically.</small>`);
}
function chat(p,pin) {
  if (!pin || !(pin.meet || pin.tips)) return showProfile(p);
  const course=overlap(p,'courses')[0], group=overlap(p,'groups')[0];
  const intro = course ? `It’s ${first(mine)}. I saw we both took ${course} at CBS. ` :
    group ? `It’s ${first(mine)} from ${group}. ` : '';
  const greeting = `Hey ${first(p)}! ${intro}I’m heading to ${pin.city} and saw you on the CBS map. `;
  const ask = pin.meet && (!pin.tips || filter!=='tips') ?
    'Any chance you’ll be around? Would love to grab a drink and catch up.' :
    'If you had one night there, where would you go for dinner?';
  compose('Message '+first(p),greeting+ask,`Copy this, then look up ${p.name} in a shared CBS chat and send it privately.`);
}
function about() {
  dialog('About Friend Atlas', `<p>Search by city, name, class, club or trip. J-Term shows people who added that tag. Filters don’t change who can see your profile. A coffee cup means they’re up for meeting if you overlap. A compass means they’re happy to share local tips.</p>
    <h3>Who can see this?</h3><p>${demo?'This offline preview uses fictional profiles. Your changes stay in this browser.':'Anyone with the link can see your name, cities, classes, trips, groups, notes and tips. Share only what you’re comfortable posting. Open this browser to edit or remove your entry.'}</p>
    <p>Locations are city-level. We don’t track where you are or collect travel dates.</p>
    ${db?.ownerContact?`<p>Organizer · ${esc(db.ownerContact)}</p>`:''}
    <p class="credits">Map data from Natural Earth. ${demo?'':'<a href="/privacy">Privacy</a>'}</p>`);
}
function blocked() {
  if (db.contributionsLocked) return 'The organizer paused contributions.';
  if (!db.isOwner && db.contributionTokenRequired && !contributionToken) return 'Use the latest invite from the organizer to add or edit cities.';
  return '';
}
const formEnd = label => `<p id="error" role="alert"></p><button class="primary full" type="submit">${label}</button>`;
function recommend(pin, rec, kind) {
  if (!pin) return;
  const locked = blocked();
  if (locked && !rec) return dialog('Contributions paused',`<p>${esc(locked)}</p>`);
  const night = kind==='night';
  const category = rec?.category || (night?'do':'tip');
  dialog(rec?'Edit recommendation':(night?'A night out in ':'A tip for ')+pin.city, `<form id="recommend" data-pin="${pin.id}" data-rec="${rec?.id || ''}">
    ${!rec?`<p class="hint">${night?'Where would you start, and where would you take us next?':'What would you tell a friend that Google wouldn’t?'}</p>
      <div class="topics prompts"><button type="button" class="topic" data-action="format" data-kind="tip" aria-pressed="${!night}">Local tip</button><button type="button" class="topic" data-action="format" data-kind="night" aria-pressed="${night}">Night out</button></div>`:''}
    <label>${night?'Your stops':'Place or tip'}<input name="name" maxlength="160" required placeholder="${night?'Dinner → vinyl bar → dancing':'A favorite spot or local secret'}" value="${esc(rec?.name)}"></label>
    <label>Category<select name="category">${Object.entries(recTypes).map(([k,v])=>`<option value="${k}" ${category===k?'selected':''}>${v}</option>`).join('')}</select></label>
    <label>${night?'How to do it':'Why go?'} (optional)<textarea name="note" rows="3" maxlength="500" placeholder="${night?'Dinner first, then a tiny vinyl bar. Go early to get a seat.':'Best time, what to order or who to bring'}">${esc(rec?.note)}</textarea></label>
    <p class="hint">${esc(locked || (demo?'Saved only in this browser.':'Anyone with the link can read this.'))}</p>
    ${locked?'<p id="error" role="alert"></p>':formEnd(rec?'Save changes':'Save recommendation')}
    ${rec?'<button class="danger" data-action="deleteRec" type="button">Remove this recommendation</button>':''}</form>`);
}
function edit() {
  draft = (mine?.places || []).map(({recommendations,...pin})=>({...pin}));
  const remove = mine ? '<button type="button" class="danger" data-action="delete">Remove my profile</button>' : '';
  const myTips=mine?`<button type="button" class="link myTips" data-action="person" data-id="${esc(mine.id)}">${icon('tip')}View profile & manage tips ${icon('next')}</button>`:'';
  if (blocked()) return dialog('My cities',`<p>${esc(blocked())}</p>${myTips}${remove}<p id="error" role="alert"></p>`);
  const suggest = inviteTrip && !isJTerm(inviteTrip) && !labelsFor(mine,'groups').some(t=>tagKey(t)===tagKey(inviteTrip));
  dialog(mine?'My profile':'Add yourself', `<form id="profile">
    ${myTips}
    <label>Your name<input id="name" name="name" autocomplete="name" enterkeyhint="${mine?'done':'next'}" required maxlength="100" value="${esc(mine?.name)}" placeholder="First and last name"></label>
    <div id="draft"></div>
    <button type="button" class="link" id="moreCities" data-action="moreCities" hidden>${icon('plus')}Add another city</button>
    <label id="addLabel"><span id="cityLabel">Your hometown or a city you know</span><input id="addCity" autocomplete="off" enterkeyhint="done" maxlength="100" placeholder="Start typing a city"></label>
    <div id="choices" hidden></div>
    <div class="tripChoice">
      ${suggest?'<button class="topic" id="inviteTopic" type="button" data-action="inviteTopic"></button>':''}
      <button class="topic" id="jtermTopic" type="button" data-action="jtermTopic"></button>
      <small>Optional</small>
    </div>
    ${mine?optionalEditor():''}
    <p class="hint">${demo?'Private preview. Only this browser sees what you add.':'Anyone with the link can see your entry. Use this browser to edit it later.'}</p>
    ${formEnd(mine?'Save changes':'Add me to the map')}
    ${mine?remove:optionalEditor()}</form>`);
  renderDraft();
  for(const k of Object.keys(typesOfTags))drawTopics(k);
}
function renderDraft() {
  $('#draft').innerHTML = draft.map((pin,i) => `<fieldset data-index="${i}">
    <div class="line"><b>${esc(pin.city)} <small>${esc(pin.country)}</small></b>
    <button type="button" class="round" data-action="remove" data-index="${i}" aria-label="Remove ${esc(pin.city)}">${icon('x')}</button></div>
    <select data-field="pinType" aria-label="Your connection to ${esc(pin.city)}">${Object.entries(types).map(([k,v])=>`<option value="${k}" ${k===pin.pinType?'selected':''}>${v[1]}</option>`).join('')}</select>
    <div class="checks">${['meet','tips'].map(k=>`<label><input type="checkbox" data-field="${k}" ${pin[k]?'checked':''}>${k==='meet'?'Meet up':'Give local tips'}</label>`).join('')}</div>
    <details class="pinNote" ${pin.note?'open':''}><summary>Add a note</summary>
      <textarea aria-label="Note for ${esc(pin.city)}" data-field="note" maxlength="500" rows="2" placeholder="Back a few times a year. Text me if you’re in town!">${esc(pin.note)}</textarea>
    </details>
    </fieldset>`).join('');
  const compact = !mine && draft.length>0 && !$('#addCity').value;
  $('#moreCities').hidden = !compact || draft.length>=32;
  $('#addLabel').hidden = compact || draft.length>=32;
  $('#cityLabel').textContent=draft.length?'Add another city':'Your hometown or a city you know';
}
function addCity(g) {
  const input = $('#addCity');
  if (draft.some(x=>cityKey(x)===g.key)) return fail('You already have that city.');
  const old = mine?.places.find(x=>cityKey(x)===g.key);
  const pin = old ? {...old} : {city:g.name,country:g.country,lat:g.lat,lng:g.lng,pinType:'know',meet:false,tips:false,note:''};
  delete pin.recommendations;
  draft.push(pin);
  input.value = '';
  $('#choices').hidden = true;
  $('#error').textContent = '';
  renderDraft();
  input.blur();
  $('#draft').lastElementChild.scrollIntoView({block:'nearest'});
}
function fail(text) {
  $('#error').textContent = text;
  $('#error').scrollIntoView({block:'nearest'});
}
async function submit(form, deleting=false) {
  if (busy) return;
  let body, key;
  const rec = form?.id==='recommend';
  const recId = rec && Number(form.dataset.rec);
  const joining = !mine && !rec && !deleting;
  if (rec) {
    body = Object.fromEntries(new FormData(form));
    body.friendId = Number(form.dataset.pin);
    const pin=mine.places.find(pin=>pin.id===body.friendId);
    const original=pin?.recommendations.find(r=>r.id===recId);
    if(!pin || (recId && !original)) return fail('This tip has changed. Refresh and try again.');
    if (deleting) {
      if (!original || !confirm(`Remove “${original.name}” from ${pin.city}? This cannot be undone.`)) return;
      body={friendId:pin.id};
    }
    key = cityKey(pin);
  } else {
    const places = deleting ? [] : draft;
    if (!deleting && $('#addCity').value.trim()) return fail('Pick a city from the results or clear the search before saving.');
    if (!deleting && !places.length) return fail(mine?'Add a city or use Remove my profile.':'Add a city to get started.');
    const removed = (mine?.places || []).filter(pin=>!places.some(x=>x.id===pin.id));
    if (removed.length && !confirm(`Remove ${deleting?'your profile':removed.map(x=>x.city).join(', ')} and all recommendations for ${removed.length===1?'this city':'these cities'}? This cannot be undone.`)) return;
    if (!deleting && (!addTopic('groups') || !addTopic('courses'))) return;
    body = {name:deleting?'':$('#name').value.trim(),trip:deleting?'':edits.groups[0] || '',
      ...(!deleting ? edits : {}),places,removedIds:removed.map(p=>p.id)};
    key = places.length ? cityKey(places.find(p=>!p.id) || places[0]) : null;
  }
  busy = true;
  modal.querySelectorAll('input,button,select,textarea').forEach(el=>el.disabled=true);
  try {
    const path = rec ? '/api/jterm/recommendation'+(recId?'/'+recId:'') : '/api/jterm/profile';
    const method = !rec?'PUT':deleting?'DELETE':recId?'PATCH':'POST';
    await api(path,method,{...body,contributionToken});
    modal.close();
    resetSearch();
    tab='explore';
    if (!rec && (deleting || !edits.groups.some(isJTerm))) scope='all';
    filter='all';
    joinedPin=null;
    await refresh(key);
    if (joining && mine && selected && !demo) {
      joinedPin=at(mine,selected)?.id;
      render();
    }
    toast(rec?(deleting?'Recommendation removed':'Recommendation saved'):deleting?'Profile removed':demo?'Saved in this preview':joining?'You’re on the map':'Changes saved');
  } catch (e) {
    fail(e.message);
  } finally {
    modal.querySelectorAll('input,button,select,textarea').forEach(el=>el.disabled=false);
    busy=false;
  }
}


let searchTimer;
function search(input) {
  clearTimeout(searchTimer);
  const editing = input.id==='addCity';
  const host = $(editing?'#choices':'#matches');
  const text = norm(input.value);
  if (!text || !db) { host.hidden=true; return; }
  const term = Object.hasOwn(aliases,text) ? aliases[text] : text;
  const people = editing ? [] : visibleProfiles.filter(p=>norm(p.name).includes(text) || fullTags(p).some(t=>tagMatch(t,text)));
  const cities = groups.filter(g=>[text,term].some(s=>norm(g.name+', '+g.country).includes(s))).slice(0,10);
  host.hidden=false;
  function show(extra=[],message='') {
    if (host.hidden || norm(input.value)!==text || !host.isConnected) return;
    const list = cities.concat(extra.filter(g=>!cities.some(c=>c.key===g.key)));
    if (editing) editSuggestions=list;
    else suggestions=list;
    const results = list.map(g=>cityRow(g,editing?'choose':'city')).join('');
    host.innerHTML = (people.length ? `<div class="kicker">Classmates</div>${people.map(personRow).join('')}`:'')+
      (results ? `<div class="kicker">Cities</div>${results}`:'')+
      (list.length || people.length?'':`<p role="status">${esc(message || 'No matches. Try another spelling or a nearby city.')}</p>`);
  }
  show([],text.length<2?'Type another letter to find a city.':'Looking for cities…');
  if (text.length<2) return;
  searchTimer=setTimeout(async()=>{
    try {
      const {results}=await api('/api/places/search?q='+encodeURIComponent(text));
      show(results.map(place=>{
        const g = {...place,name:[place.name,place.region].filter(Boolean).join(', ')};
        return detail({...g,key:cityKey(g)});
      }));
    } catch { show([],'City search is unavailable. Try again in a moment.'); }
  },demo?0:220);
}
document.addEventListener('input', e=>{
  const el = e.target;
  if (el===query || el.id==='addCity') search(el);
  if (el.dataset.topic) topicSuggestions(el.dataset.topic);
  if (el.dataset.field) {
    const pin = draft[Number(el.closest('fieldset').dataset.index)];
    pin[el.dataset.field] = el.type==='checkbox' ? el.checked : el.value;
  }
});
query.addEventListener('focus',()=>search(query));
modal.addEventListener('cancel',e=>{ if (busy) e.preventDefault(); });
document.addEventListener('keydown',e=>{
  if (e.key==='Enter' && !e.isComposing && e.target.id==='name' && !draft.length) {
    e.preventDefault(); $('#addCity').focus(); return;
  }
  if (e.key==='Enter' && e.target.dataset?.topic && !e.isComposing){
    e.preventDefault(); addTopic(e.target.dataset.topic); return;
  }
  if (e.key==='/' && !modal.open && e.target!==query && !e.metaKey && !e.ctrlKey) {
    e.preventDefault(); query.focus();
  }
  if (e.key==='Escape' && !modal.open) { resetSearch(); query.blur(); }
  if (e.target===query || e.target.id==='addCity') {
    if(e.isComposing) return;
    const target = $(e.target===query?'#matches':'#choices');
    if (!target.hidden && (e.key==='Enter'||e.key==='ArrowDown')) {
      e.preventDefault();
      const suggestion = target.querySelector('button');
      if (suggestion) e.key==='Enter' ? suggestion.click() : suggestion.focus();
    }
  }
});
document.addEventListener('submit',e=>{ e.preventDefault(); submit(e.target); });
document.addEventListener('click',async e=>{
  const b = e.target.closest('[data-action]');
  if (!e.target.closest('.searchbox')) $('#matches').hidden=true;
  if (!b || busy) return;
  const {action, id, key, pin} = b.dataset;
  if (action==='close') return modal.close();
  if (action==='retry') return refresh();
  if (action==='about') return about();
  if (action==='plus' || action==='minus') return window.JMap?.zoom(action==='plus'?1.5:1/1.5);
  if (!db) return;
  switch (action) {
    case 'scope': {
      if (scope===b.dataset.scope) break;
      const city = selected;
      scope = b.dataset.scope;
      resetSearch();
      rebuildMap(city?.key);
      openView(selected || (city ? detail(city) : null), tab);
      break;
    }
    case 'home': openView(null); break;
    case 'world': openView(null); window.JMap?.world(); break;
    case 'tab': openView(null,b.dataset.tab); break;
    case 'city': openView(lookup(key) || (selected?.key===key ? selected : null)); break;
    case 'save': toggleSave(); break;
    case 'clear': resetSearch(); query.focus(); break;
    case 'filter': case 'reset': filter = b.dataset.filter || 'all'; render(); break;
    case 'person': {
      const match=query.value; resetSearch(); showProfile(byId(id),match,b.dataset.guide==='true'); break;
    }
    case 'trip':
      if(modal.open)modal.close();
      query.value=key || byId(id).trip;
      query.focus(); search(query); break;
    case 'addTopic': addTopic(b.dataset.kind,key); break;
    case 'jtermTopic': {
      const idx = edits.groups.findIndex(isJTerm);
      if (idx<0) addTopic('groups','J-Term');
      else { edits.groups.splice(idx,1); drawTopics('groups'); }
      break;
    }
    case 'inviteTopic': {
      const idx=edits.groups.findIndex(t=>tagKey(t)===tagKey(inviteTrip));
      if(idx<0) addTopic('groups',inviteTrip);
      else { edits.groups.splice(idx,1); drawTopics('groups'); }
      break;
    }
    case 'dismiss': joinedPin=null; b.closest('section').remove(); break;
    case 'moreCities':
      b.hidden=true; $('#addLabel').hidden=false; $('#addCity').focus(); break;
    case 'removeTopic':
      edits[b.dataset.kind].splice(Number(b.dataset.index),1);
      drawTopics(b.dataset.kind); break;
    case 'chat': {
      const p=byId(id);
      chat(p,pin ? p.places.find(x=>x.id===Number(pin)) : at(p,selected));
      break;
    }
    case 'ask': compose('Ask the group',`Anyone from CBS going to be in ${selected.name} soon, or have a favorite spot there? Would love to catch up if we overlap!`,'Paste this into your group chat.'); break;
    case 'share': {
      const url=location.origin+'/cbs';
      const info='Anyone with the link can see the whole map. Please keep it within CBS.'+(db.contributionTokenRequired?' The organizer’s invite is required to add a profile.':'');
      compose('Share the map',url+(inviteTrip?'?trip='+encodeURIComponent(inviteTrip):''),info,'Copy link');
      const options=[...new Set([inviteTrip,...labelsFor(mine,'groups')].filter(Boolean))];
      if (options.length) {
        const picker=document.createElement('div');
        picker.className='topics';
        picker.innerHTML=['',...options].map(t=>`<button class="topic" data-action="shareGroup" data-key="${esc(t)}" aria-pressed="${t===(inviteTrip||'')}">${esc(t||'All CBS')}</button>`).join('');
        $('#message').before(picker);
      }
      break;
    }
    case 'shareGroup':
      $('#message').value=location.origin+'/cbs'+(key?'?trip='+encodeURIComponent(key):'');
      modal.querySelectorAll('[data-action="shareGroup"]').forEach(el=>el.setAttribute('aria-pressed',String(el===b)));
      $('#copied').textContent=key?'Suggests the group as an optional tag.':'Nothing gets sent automatically.';
      break;
    case 'copy': {
      const field=$('#message');
      try {
        await navigator.clipboard.writeText(field.value);
        $('#copied').textContent='Copied. Paste it into your chat.';
      } catch { field.focus(); field.select(); $('#copied').textContent='Text selected. Choose Copy, then paste it into your chat.'; }
      break;
    }
    case 'example': dialog('A trip to Mumbai', `<div class="hero illustrated">${art()}</div><p class="kicker">Example · Brazil GIP</p><p>You spent a day together in Brazil. Three years later, you’re going to Mumbai and up pops a classmate you’d forgotten grew up there.</p><blockquote>“I’m back a few times a year. Text me if you’re in town!”</blockquote><p>That’s your invitation. Find them in a shared CBS chat and say hi.</p><button class="primary full" data-action="edit">Add your cities</button>`); break;
    case 'edit':
      resetSearch();
      edit();
      if (b.dataset.join==='jterm' && $('#jtermTopic')) addTopic('groups','J-Term');
      break;
    case 'listHere':
      if(selected && !blocked()){
        resetSearch(); edit(); addCity(selected);
        if(!mine) $('#name').focus();
      }
      break;
    case 'choose': addCity(editSuggestions.find(g=>g.key===key)); break;
    case 'remove': draft.splice(Number(b.dataset.index),1); renderDraft(); break;
    case 'delete': await submit(null,true); break;
    case 'recommend': recommend(mine.places.find(x=>x.id===Number(pin)),null,b.dataset.kind); break;
    case 'format': {
      if(b.getAttribute('aria-pressed')==='true') break;
      const form=$('#recommend');
      const city=mine.places.find(x=>x.id===Number(form.dataset.pin));
      const values=Object.fromEntries(new FormData(form));
      recommend(city,null,b.dataset.kind);
      for(const name of ['name','note']) $('#recommend [name="'+name+'"]').value=values[name];
      break;
    }
    case 'editRec': {
      const place=mine.places.find(x=>x.id===Number(pin));
      const r=place?.recommendations.find(x=>x.id===Number(b.dataset.rec));
      if (r) recommend(place,r);
      break;
    }
    case 'deleteRec': await submit($('#recommend'),true); break;
  }
});
async function init() {
  query.disabled = true;
  query.placeholder='Search cities, people, classes or trips';
  query.setAttribute('aria-label','Search for a city, classmate, class, club or trip');
  if (!demo && header.has('admin')) {
    try { await api('/api/jterm/claim-owner','POST',{key:header.get('admin')}); }
    catch (e) { toast(e.message); }
    header.delete('admin');
  }
  await refresh();
}
init();
})();

