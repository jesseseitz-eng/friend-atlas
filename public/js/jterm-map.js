/* Friend Atlas | CBS interactive map. Independent of external tile servers. */
(() => {
  'use strict';
  const host = document.getElementById('atlas');
  const canvas = document.getElementById('canvas');
  const pins = document.getElementById('pins');
  const ctx = canvas?.getContext('2d');

  window.JMap = { draw() {}, world() {}, zoom() {} };
  if (!host) return;

  // Natural Earth. Each path begins with a vertex count, then unsigned
  // big-endian pairs at 50 units per projected degree.
  function decode(key) {
    const data = atob(window.GEOGRAPHY[key]);
    const path = new Path2D();
    let cursor = 0;
    const read = () => data.charCodeAt(cursor++) * 256 + data.charCodeAt(cursor++);
    while (cursor < data.length) {
      const count = read();
      if (cursor + 4 * count > data.length) throw new Error('Incomplete geometry');
      for (let i = 0; i < count; i++) {
        const x = read() / 50 - 180;
        const y = read() / 50 - 180;
        if (!i) path.moveTo(x, y);
        else path.lineTo(x, y);
      }
      if (key === 'land50' || key === 'lakes') path.closePath();
    }
    return path;
  }

  let land, lakes, rivers, borders;
  try {
    if (!ctx || !pins) throw new Error('No canvas');
    land = decode('land50');
    lakes = decode('lakes');
    borders = decode('borders');
    rivers = decode('rivers');
  } catch {
    host.classList.add('map-unavailable');
    const note = document.createElement('p');
    note.textContent = 'Map unavailable. You can still search for cities and classmates.';
    host.appendChild(note);
    return;
  }

  const small = () => matchMedia('(max-width: 800px)').matches;
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(n, hi));
  const wrap = x => x - 360 * Math.floor((x + 180) / 360);
  const merc = lat => -180 / Math.PI * Math.asinh(Math.tan(clamp(lat, -85, 85) * Math.PI / 180));
  const projectX = lng => width / 2 + wrap(lng - cx) * scale;
  const projectY = lat => height / 2 + (merc(lat) - cy) * scale;
  const minScale = () => Math.max(width / 360, Math.min(width / 318, (height - 36) / 169));
  let width = 0, height = 0, dpr = 1, cx = 0, cy = 0, scale = 1, frame;
  let mode = 'world', selected = null, cities = [];
  const markers = new Map();
  const noOverlap = (a, b) => a[0] > b[2] + 5 || b[0] > a[2] + 5 || a[1] > b[3] + 5 || b[1] > a[3] + 5;

  function schedule() {
    if (!width || !height) return;
    cx = wrap(cx);
    scale = clamp(scale, minScale(), Math.max(72, width / 40));
    cy = clamp(cy, -179, 174);
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(paint);
  }

  function world() {
    mode = 'world';
    scale = minScale();
    cx = 7;
    cy = height < 175 ? 5 : -21 + (small() ? 7 : 0) / (scale || 1);
    schedule();
  }

  // Fit nearby cities on first load. The globe control still shows the whole world.
  function overview() {
    if (cities.length < 2 || !width || !height) return world();
    const xs = cities.map(g => g.lng), ys = cities.map(g => merc(g.lat));
    const west = Math.min(...xs), east = Math.max(...xs);
    const north = Math.min(...ys), south = Math.max(...ys);
    if (east-west > 170) return world();
    const top = small() ? 46 : 85, foot = small() ? 49 : 64;
    const fit = Math.min((width - (small()?106:270))/Math.max(1,east-west),
      (height-top-foot)/Math.max(1,south-north), small()?10:18);
    if (fit < minScale() && east-west > 90) return world();
    mode = 'overview';
    scale = Math.max(minScale(),fit);
    cx = (west+east)/2;
    cy = (north+south)/2 + (foot-top)/(2*scale);
    schedule();
  }
  function center() {
    if (!selected || !width) return overview();
    mode = 'focus';
    scale = small() ? Math.max(3.2, width / 105) : Math.max(5, height / 129, width / 145);
    cx = selected.lng;
    cy = merc(selected.lat) - Math.min(34, height * (height < 175 ? .07 : .11)) / scale;
    schedule();
  }

  function resize() {
    if (!host.clientWidth || !host.clientHeight) return;
    width = host.clientWidth;
    height = host.clientHeight;
    host.classList.toggle('jm-short', height < 175);
    dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    if (mode === 'focus') center();
    else if (mode === 'world') world();
    else if (mode === 'overview') overview();
    else schedule();
  }

  function draw(groups, key, focus = false) {
    cities = groups.filter(g => Number.isFinite(g.lng) && Number.isFinite(g.lat))
      .slice().sort((a, b) => b.people.length - a.people.length);
    const next = cities.find(g => g.key === key) || null;
    const changed = next?.key !== selected?.key;
    selected = next;
    if (selected) cities = [selected, ...cities.filter(g => g !== selected)];
    markers.forEach(el => el.remove());
    markers.clear();
    if (changed || focus) center();
    else schedule();
  }

  function zoom(factor, x = width / 2, y = height / 2) {
    if (!(factor > 0) || !width) return;
    mode = 'manual';
    const old = scale;
    scale = clamp(scale * factor, minScale(), Math.max(72, width / 40));
    cx += (x - width / 2) * (1 / old - 1 / scale);
    cy += (y - height / 2) * (1 / old - 1 / scale);
    schedule();
  }

  function geography() {
    const water = ctx.createLinearGradient(0, 0, width * .7, height);
    water.addColorStop(0, '#d8ebe6');
    water.addColorStop(.51, '#c4e2e1');
    water.addColorStop(1, '#b4d8dc');
    ctx.fillStyle = water;
    ctx.fillRect(0, 0, width, height);
    const latStep = scale > 14 ? 5 : scale > 6 ? 10 : 20;
    ctx.beginPath();
    for (let i = -180; i < 180; i += latStep) {
      ctx.moveTo(projectX(i), 0); ctx.lineTo(projectX(i), height);
      if (i >= -80 && i <= 80) {
        ctx.moveTo(0, projectY(i)); ctx.lineTo(width, projectY(i));
      }
    }
    ctx.strokeStyle = 'rgba(255,255,255,.33)';
    ctx.lineWidth = .8;
    ctx.stroke();
    const worlds = [0];
    if (cx - width / (2 * scale) < -180) worlds.push(-360);
    if (cx + width / (2 * scale) > 180) worlds.push(360);
    for (const offset of worlds) {
      ctx.save();
      ctx.translate(width / 2 + (offset - cx) * scale, height / 2 - cy * scale);
      ctx.scale(scale, scale);
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(49,120,119,.09)';
      ctx.lineWidth = 6 / scale;
      ctx.stroke(land);
      ctx.strokeStyle = '#93bfba';
      ctx.lineWidth = 1.4 / scale;
      ctx.stroke(land);
      ctx.fillStyle = '#fbf8ed';
      ctx.fill(land, 'evenodd');
      ctx.strokeStyle = '#cfcebf';
      ctx.lineWidth = .8 / scale;
      ctx.stroke(borders);
      ctx.strokeStyle = '#badbd9';
      ctx.lineWidth = .95 / scale;
      ctx.stroke(rivers);
      ctx.fillStyle = '#c2dedb';
      ctx.fill(lakes, 'evenodd');
      ctx.restore();
    }
    // Fade the clipped polar caps on tall screens.
    for (const direction of [1,-1]) {
      const start = height / 2 + (124 * direction - cy) * scale;
      if ((direction > 0 && start > height) || (direction < 0 && start < 0)) continue;
      const cap = ctx.createLinearGradient(0, start, 0, start + direction * 50 * scale);
      cap.addColorStop(0, 'rgba(199,225,223,0)');
      cap.addColorStop(1, direction === 1 ? '#bedede' : '#d1e8e5');
      ctx.fillStyle = cap;
      ctx.fillRect(0,0,width,height);
    }
  }

  // Geographic labels are positioned only in space left by clickable places.
  const continents = [
    ['North America', -101, 50], ['South America', -59, -10], ['Europe', 20, 51],
    ['Africa', 18, 13], ['Asia', 90, 46], ['Australia', 134, -25]
  ];
  const nations = [
    ['Canada', -106, 56], ['United States', -99, 39], ['Mexico', -103, 24],
    ['Brazil', -51, -9], ['Argentina', -65, -35], ['Peru', -75, -10], ['Colombia', -73, 4],
    ['Greenland', -43, 72], ['Russia', 85, 59], ['China', 101, 35], ['India', 79, 22],
    ['Mongolia', 103, 47], ['Kazakhstan', 67, 48], ['Iran', 54, 32], ['Saudi Arabia', 45, 23],
    ['Türkiye', 34, 39], ['Ethiopia', 40, 8], ['Sudan', 30, 16], ['Egypt', 29, 26],
    ['Libya', 17, 27], ['Mali', -3, 17], ['Algeria', 2, 28], ['Angola', 17, -12],
    ['DR Congo', 23, -3], ['South Africa', 24, -30], ['Australia', 134, -25],
    ['Spain', -4, 40], ['France', 2, 46], ['Poland', 19, 52], ['Ukraine', 31, 49],
    ['Indonesia', 117, -3], ['Sweden', 16, 62], ['Japan', 138, 36]
  ];
  const oceans = [['Pacific Ocean', -139, -1], ['Indian Ocean', 77, -17], ['Atlantic Ocean', -32, 4]];
  const seas = [['Arabian Sea', 63, 11], ['Bay of Bengal', 89, 13], ['South China Sea', 113, 12],
    ['Caribbean Sea', -75, 16], ['North Sea', 3, 56], ['Coral Sea', 155, -18]];

  function marker(group) {
    if (markers.has(group.key)) return markers.get(group.key);
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.action = 'city';
    button.dataset.key = group.key;
    const count = group.people.length;
    const shortName = group.country === 'USA' ? group.name.replace(/, [A-Z]{2}$/, '') : group.name;
    const name = shortName === 'New York City' ? 'New York' : shortName;
    button.title = [group.name, group.country].filter(Boolean).join(', ') +
      ' · ' + count + (count === 1 ? ' classmate' : ' classmates');
    button.setAttribute('aria-label', button.title);
    button.setAttribute('aria-pressed', String(group === selected));
    const faces = document.createElement('span');
    faces.className = 'jm-faces';
    faces.setAttribute('aria-hidden', 'true');
    faces.innerHTML = group.people.slice(0, group === selected ? 2 : 1).map(p => avatar(p)).join('');
    if (count) button.appendChild(faces);
    const label = document.createElement('span');
    label.className = 'jm-name';
    label.textContent = name;
    button.appendChild(label);
    if (count > 1) {
      const number = document.createElement('span');
      number.className = 'jm-count';
      number.textContent = count;
      button.appendChild(number);
    }
    markers.set(group.key, button);
    pins.appendChild(button);
    return button;
  }

  function paint() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    geography();
    const mobile = small();
    const bottom = height - (mobile ? 15 : 0);
    const blockers = mobile
      ? [[width-(height < 175 ? 48 : 125),0,width,48],[0,bottom-25,104,bottom]]
      : [[width-168,0,width,68],[0,bottom-27,115,bottom],[width-70,bottom-133,width,bottom]];
    if (mobile && height >= 175) blockers.push([width-55,bottom-85,width,bottom]);
    const free = rect => rect[0] >= 5 && rect[2] <= width-5 && rect[1] >= 5 &&
      rect[3] <= bottom-5 && blockers.every(b => noOverlap(rect, b));
    const drawn = new Set();
    // Keep the location dots fixed. Only the labels may move.
    const anchors = cities.map(g=>[projectX(g.lng),projectY(g.lat)]);
    const clearOfPins = r => !anchors.some(([x,y])=>x>=r[0]-7 && x<=r[2]+7 && y>=r[1]-7 && y<=r[3]+7);
    const sideSteps = [0,-1,1,-2,2,-3,3,-.5,.5,-1.5,1.5];
    const rowHeight = mobile ? 34 : 40;
    ctx.letterSpacing = '0px';
    const order = cities.length<=12 && !selected ? cities.slice().sort((a,b)=>b.lat-a.lat) : cities;
    for (const g of order) {
      const x = projectX(g.lng), y = projectY(g.lat);
      if (x < 0 || y < 0 || x > width || y > bottom) continue;
      const active = g === selected;
      const el = marker(g);
      ctx.font = '700 ' + (mobile ? 13 : 14) + 'px "DM Sans",sans-serif';
      const label = Math.min(mobile ? 118 : 168, Math.ceil(ctx.measureText(el.querySelector('.jm-name').textContent).width) + 4);
      const count = g.people.length;
      const faceWidth = count ? (mobile ? 32 : 38) + (active && count > 1 ? 17 : 0) : 0;
      const numberWidth = count > 1 ? 17 + String(count).length * 8 : 0;
      const bubble = label + faceWidth + numberWidth + 24;
      const rect = [x-bubble/2, y-rowHeight-12, x+bubble/2, y-10];
      const crowded = mobile && !active && cities.length<=12 && anchors.some(([xx,yy])=>
        (xx!==x || yy!==y) && Math.abs(xx-x)<bubble && Math.abs(yy-y)<65);
      let compact = crowded || !free(rect) || !clearOfPins(rect);
      let offset = false;
      if (compact && cities.length <= 60) {
        const side = x < width/2 ? -1 : 1;
        // Offer each side of the actual pin, then nearby rows for tight groups.
        const span = bubble - (mobile && count ? faceWidth : 0);
        outer: for (const step of sideSteps) {
          const py = clamp(y + step*(rowHeight+7), 6+rowHeight/2, bottom-6-rowHeight/2);
          for (const sign of [side,-side]) {
            const px = x + sign*(span/2+14);
            const box = [px-span/2,py-rowHeight/2,px+span/2,py+rowHeight/2];
            if (!free(box) || !clearOfPins(box)) continue;
            blockers.push(box);
            el.style.setProperty('--label-x', (px-x).toFixed(1)+'px');
            el.style.setProperty('--label-y', (py-y).toFixed(1)+'px');
            ctx.beginPath();
            ctx.moveTo(x,y);
            ctx.lineTo(px-sign*(span/2-14),py);
            ctx.lineWidth = 1.4;
            ctx.strokeStyle = '#356d65';
            ctx.stroke();
            compact = false;
            offset = true;
            break outer;
          }
        }
      }
      if (!compact && !offset) blockers.push(rect);
      // At crowded zooms keep every city accessible, even when only a dot fits.
      blockers.push([x-5,y-5,x+5,y+5]);
      drawn.add(g.key);
      const classes = 'jm-pin' + (active ? ' jm-selected' : '') +
        (compact ? ' jm-dot' : offset ? ' jm-offset' : '');
      if (el.className !== classes) el.className = classes;
      el.hidden = false;
      el.style.left = x.toFixed(1) + 'px';
      el.style.top = y.toFixed(1) + 'px';
    }
    markers.forEach((el,key) => { if (!drawn.has(key)) el.hidden = true; });
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    function labels(items, water, spread) {
      ctx.font = water ? 'italic 13px Georgia,serif' : '600 ' + (mobile ? 10 : 11) + 'px "DM Sans",sans-serif';
      ctx.letterSpacing = spread + 'px';
      ctx.fillStyle = water ? '#547f83' : '#858e80';
      for (const [name, lng, lat] of items) {
        const x = projectX(lng), y = projectY(lat);
        const text = water ? name : name.toUpperCase();
        const half = ctx.measureText(text).width / 2 + 4;
        const rect = [x-half,y-10,x+half,y+10];
        if (!free(rect)) continue;
        ctx.fillText(text, x, y);
        blockers.push(rect);
      }
    }
    if (mode === 'world' || scale < 3.6) labels(continents, false, mobile ? 1.15 : 2);
    else labels(nations, false, 1.35);
    labels(oceans, true, .6);
    if (scale > 6) labels(seas, true, .3);
    ctx.letterSpacing = '0px';
  }

  canvas.setAttribute('aria-label', 'Class map. Pan with arrow keys. Zoom with plus and minus. Press Home for world view.');
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    zoom(Math.exp(-clamp(e.deltaY, -100, 100) * .003), e.offsetX, e.offsetY);
  }, {passive:false});
  canvas.addEventListener('dblclick', e => zoom(1.65,e.offsetX,e.offsetY));
  canvas.addEventListener('keydown', e => {
    if (e.key === '+' || e.key === '=') zoom(1.4);
    else if (e.key === '-') zoom(1/1.4);
    else if (e.key === 'Home') world();
    else if (e.key.startsWith('Arrow')) {
      mode = 'manual';
      cx += ({ArrowLeft:-72, ArrowRight:72}[e.key] || 0) / scale;
      cy += ({ArrowUp:-72, ArrowDown:72}[e.key] || 0) / scale;
      schedule();
    } else return;
    e.preventDefault();
  });
  const touches = new Map();
  canvas.onpointerdown = e => {
    canvas.setPointerCapture(e.pointerId);
    touches.set(e.pointerId,[e.offsetX,e.offsetY]);
    canvas.classList.add('moving');
  };
  canvas.onpointermove = e => {
    if (!touches.has(e.pointerId)) return;
    const [x,y] = touches.get(e.pointerId);
    const px = e.offsetX, py = e.offsetY;
    if (touches.size === 2) {
      const [ox,oy] = [...touches].find(([id]) => id !== e.pointerId)[1];
      zoom(Math.hypot(px-ox,py-oy) / Math.max(1,Math.hypot(x-ox,y-oy)),ox,oy);
    } else {
      mode = 'manual';
      cx -= (px-x)/scale;
      cy -= (py-y)/scale;
      schedule();
    }
    touches.set(e.pointerId,[px,py]);
  };
  canvas.onpointercancel = canvas.onpointerup = canvas.onlostpointercapture = e => {
    touches.delete(e.pointerId);
    if (!touches.size) canvas.classList.remove('moving');
  };
  window.JMap = {draw,world,zoom};
  if (window.ResizeObserver) new ResizeObserver(resize).observe(host);
  else window.addEventListener('resize',resize);
  resize();
  document.fonts?.ready.then(schedule);
})();
