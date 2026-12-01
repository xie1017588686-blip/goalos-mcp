const TAU = Math.PI * 2;
const node = (tag, cls, text = '') => Object.assign(document.createElement(tag), { className: cls, textContent: text });
const addButton = (text, click, cls = 'follow-button') => Object.assign(node('button', cls, text), { type: 'button', onclick: click });
const hasEdge = event => event && !['reply_run', 'run_end'].includes(event.kind);
const dateOf = event => Date.parse(event?.time ?? '');
const cadence = (first, next) => {
  const milliseconds = dateOf(next) - dateOf(first);
  return Math.min(2300, 1400 + 120 * Math.log2(1 + Math.max(0, milliseconds || 0) / 1000));
};

export function relationshipGraph({ tr, label, eventTime, avatar, preview, openEvent }) {
  let live = [], history = null, queue = [];
  let cursor = 0, timer, frame, playing = false, filter = '';
  let current, highlightStart, highlighted = [], lastRendered;
  let width = 0, height = 0, ratio = 1;
  const motion = new Set();
  const actors = new Map();
  const locations = new Map();
  const marks = new Map();
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const panel = node('section', 'collab-panel graph-panel');
  const title = node('div', 'graph-heading');
  const mode = node('span', 'graph-mode');
  title.append(node('h2', '', tr('协作关系', 'Collaboration')), mode);
  const field = node('div', 'collab-map');
  const canvas = node('canvas', '');
  canvas.setAttribute('aria-hidden', 'true');
  field.append(canvas);
  const empty = node('p', 'graph-empty', tr('暂无定向消息', 'No directed messages'));
  const caption = node('div', 'graph-event');
  const position = node('span', 'graph-position');
  const range = node('input', '');
  range.type = 'range';
  range.min = '0';
  range.setAttribute('aria-label', tr('回放位置', 'Replay position'));
  range.oninput = () => seek(Number(range.value));
  const previous = addButton(tr('上条', 'Previous'), () => seek(cursor - 1));
  const next = addButton(tr('下条', 'Next'), () => seek(cursor + 1));
  const play = addButton(tr('回放', 'Replay'), togglePlayback, 'follow-button graph-play');
  const follow = addButton(tr('跟随实时', 'Follow live'), followLive, 'follow-button graph-live');
  const tools = node('div', 'graph-controls');
  const transport = node('div', 'graph-transport');
  const scrubber = node('div', 'graph-scrubber');
  transport.append(previous, play, next);
  scrubber.append(range, position);
  tools.append(transport, scrubber, follow);
  panel.append(title, field, tools, caption);

  function cancelTimer() {
    clearTimeout(timer);
    timer = undefined;
  }

  function holdHistory() {
    cancelTimer();
    playing = false;
    queue = [];
    history ??= live;
  }

  function seek(value) {
    holdHistory();
    cursor = Math.max(0, Math.min(history.length, value));
    render(history.slice(0, cursor), false);
  }

  function togglePlayback() {
    if (playing) {
      cancelTimer();
      playing = false;
      updateControls();
      return;
    }
    holdHistory();
    if (!history.length) return;
    if (!cursor || cursor >= history.length) cursor = 1;
    playing = true;
    advanceReplay();
  }

  function advanceReplay() {
    render(history.slice(0, cursor), true);
    if (cursor >= history.length) {
      playing = false;
      updateControls();
      return;
    }
    timer = setTimeout(() => {
      cursor++;
      advanceReplay();
    }, cadence(history[cursor - 1], history[cursor]));
  }

  function followLive() {
    cancelTimer();
    playing = false;
    history = null;
    queue = [];
    cursor = live.length;
    render(live, false);
  }

  function advanceLive() {
    const entry = queue.shift();
    if (!entry) {
      timer = undefined;
      return;
    }
    const index = live.findIndex(event => event.id === entry.id);
    if (index < 0) {
      advanceLive();
      return;
    }
    cursor = index + 1;
    render(live.slice(0, cursor), true);
    timer = setTimeout(advanceLive, cadence(entry, queue[0]));
  }

  function updateControls() {
    const count = (history ?? live).length;
    mode.dataset.live = String(!history);
    mode.textContent = history
      ? playing ? tr('正在回放', 'Playing history') : tr('查看历史', 'History')
      : tr('定向消息 · 实时', 'Directed messages · Live');
    range.max = String(count);
    range.value = String(cursor);
    range.disabled = !count;
    position.textContent = `${cursor} / ${count}`;
    previous.disabled = cursor < 1;
    next.disabled = cursor >= count;
    play.disabled = !count;
    play.textContent = playing ? tr('暂停', 'Pause') : history && cursor > 0 && cursor < count
      ? tr('继续', 'Continue') : tr('回放', 'Replay');
    follow.setAttribute('aria-pressed', String(!history));
  }

  function updateCaption(entry) {
    if (!entry) {
      caption.replaceChildren(empty);
      return;
    }
    const people = node('div', 'graph-event-meta');
    if (entry.author) people.append(avatar(entry.author), node('strong', '', actors.get(entry.author)?.name ?? entry.author));
    if (entry.recipients.length) people.append(node('span', 'graph-recipients',
      '→ ' + entry.recipients.map(id => id === 'all' ? tr('全体', 'Everyone') : id).join('、')));
    people.append(node('span', 'event-tag', label(entry.kind)), eventTime(entry));
    const summary = node('p', 'graph-preview', entry.kind === 'dispatch' && entry.workerId
      ? entry.brief || (entry.receiptBrief ? tr('签收摘录 · ','Receipt · ') + entry.receiptBrief : tr('原派单未附任务说明','No brief attached')) : preview(entry));
    summary.textContent = summary.textContent.replace(/(?:[（(]\s*wrk_\w+\s*[）)]|[，,]\s*wrk_\w+|\bwrk_\w+)/gu,'').trim();
    const record = addButton(tr('查看记录', 'Open record'), () => openEvent(entry.id), 'event-link');
    caption.dataset.kind = entry.kind;
    caption.replaceChildren(people, summary, record);
  }

  function placeActors(next) {
    for (const actor of next) actors.set(actor.id, actor);
    const added = next.filter(actor => !locations.has(actor.id));
    for (const [id, mark] of marks) mark.hidden = !next.some(actor => actor.id === id);
    if (!added.length) return;
    if (!locations.size) {
      added.forEach((actor, index) => locations.set(actor.id, index / next.length * TAU));
    } else {
      for (const actor of added) {
        const angles = [...locations.values()].sort((a, b) => a - b);
        const gaps = angles.map((angle, index) => [(angles[index + 1] ?? angles[0] + TAU) - angle, angle]);
        const [size, start] = gaps.reduce((best, gap) => gap[0] > best[0] ? gap : best);
        locations.set(actor.id, (start + size / 2) % TAU);
      }
    }
    for (const actor of next) {
      const angle = locations.get(actor.id);
      let mark = marks.get(actor.id);
      if (!mark) {
        mark = addButton('', () => {
          filter = filter === actor.id ? '' : actor.id;
          render((history ?? live).slice(0, cursor), false);
        }, 'graph-member');
        mark.dataset.actor = actor.id;
        mark.append(avatar(actor.id), node('span', '', actor.name));
        mark.title = actor.name;
        field.append(mark);
        marks.set(actor.id, mark);
      }
      const centered = locations.size === 1;
      mark.style.left = (centered ? 50 : 50 + 32 * Math.sin(angle)) + '%';
      mark.style.top = (centered ? 50 : 50 - 35 * Math.cos(angle)) + '%';
    }
  }

  function point(id) {
    const angle = locations.get(id);
    if (locations.size === 1) return [width / 2, height / 2];
    return [width * (.5 + .32 * Math.sin(angle)), height * (.5 - .35 * Math.cos(angle))];
  }

  let edges = [];
  let paths = [];
  canvas.onclick = event => {
    const rect = canvas.getBoundingClientRect();
    const x = (event.clientX - rect.left) * ratio, y = (event.clientY - rect.top) * ratio;
    const ctx = canvas.getContext('2d');
    ctx.save();
    ctx.lineWidth = 12;
    const hit = paths.findLast(edge => ctx.isPointInStroke(edge.path, x, y));
    ctx.restore();
    if (hit) openEvent(hit.id);
  };
  function render(visible, animate) {
    const entry = visible.at(-1);
    const present = new Set(visible.flatMap(event => [event.author, ...event.recipients]));
    const links = new Map();
    for (const record of visible) {
      if (!hasEdge(record)) continue;
      for (const to of record.recipients) {
        if (record.author === to || !marks.has(record.author) || !marks.has(to)) continue;
        if (filter && record.author !== filter && to !== filter) continue;
        const key = JSON.stringify([record.author, to]);
        const count = (links.get(key)?.count ?? 0) + 1;
        links.set(key, { from: record.author, to, count, id: record.id });
      }
    }
    edges = [...links.values()].map(link => ({ ...link, mutual: links.has(JSON.stringify([link.to, link.from])) }));
    const recipients = new Set(entry?.recipients);
    const related = new Set([filter, ...edges.flatMap(edge => [edge.from, edge.to])]);
    for (const [id, mark] of marks) {
      mark.dataset.role = id === entry?.author ? 'sender' : recipients.has(id) ? 'recipient' : '';
      mark.dataset.inactive = String(history ? !present.has(id) : !!filter && !related.has(id));
      mark.setAttribute('aria-pressed', String(id === filter));
    }
    if (lastRendered !== entry?.id || !caption.childElementCount) {
      lastRendered = entry?.id;
      updateCaption(entry);
    }
    highlighted = hasEdge(entry) ? edges.filter(edge => edge.from === entry.author && recipients.has(edge.to)) : [];
    if (entry?.id !== current?.id || animate) {
      current = entry;
      highlightStart = animate && !reduced.matches ? performance.now() : null;
    }
    for (const animation of motion) animation.cancel();
    motion.clear();
    if (animate && highlighted.length && !reduced.matches) {
      const pulse = (id, delay) => {
        const mark = marks.get(id);
        const animation = mark.animate([
          { boxShadow: '0 0 0 0 rgba(38,137,103,.45)' },
          { boxShadow: '0 0 0 9px rgba(38,137,103,0)' }
        ], { duration: 420, delay, easing: 'ease-out' });
        motion.add(animation);
      };
      pulse(entry.author, 0);
      for (const edge of highlighted) pulse(edge.to, 730);
    }
    updateControls();
    cancelAnimationFrame(frame);
    draw(performance.now());
  }

  function draw(now) {
    const ctx = canvas.getContext('2d');
    if (!ctx || !width || !height) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.lineCap = 'round';
    const trail = highlightStart === null ? 1 : Math.min(1, (now - highlightStart) / 880);
    paths = [];
    for (const edge of edges) {
      const [ax, ay] = point(edge.from), [bx, by] = point(edge.to);
      const bend = edge.mutual ? .14 : .065;
      const cx = (ax + bx) / 2 - (by - ay) * bend, cy = (ay + by) / 2 + (bx - ax) * bend;
      const active = highlighted.some(link => link.from === edge.from && link.to === edge.to);
      ctx.strokeStyle = active ? '#8df4c5' : '#678d84';
      ctx.lineWidth = active ? 2.4 : Math.min(5, 1.4 + Math.log2(edge.count));
      ctx.setLineDash([]);
      const path = new Path2D();
      path.moveTo(ax, ay);
      path.quadraticCurveTo(cx, cy, bx, by);
      ctx.stroke(path);
      paths.push({path,id:edge.id});
      {
        const t = .48, u = 1 - t;
        const lx = u*u*ax + 2*u*t*cx + t*t*bx, ly = u*u*ay + 2*u*t*cy + t*t*by;
        ctx.fillStyle = '#182d2b';
        ctx.fillRect(lx-9, ly-9, 18, 16);
        ctx.fillStyle = active ? '#ddfff1' : '#b7cfc7';
        ctx.font = '600 11px system-ui';
        ctx.textAlign = 'center';
        ctx.fillText(String(edge.count), lx, ly+3);
        const angle = Math.atan2(by - cy, bx - cx);
        const mark = marks.get(edge.to);
        const offset = Math.min((mark.offsetWidth / 2 + 4) / Math.max(.01, Math.abs(Math.cos(angle))),
          (mark.offsetHeight / 2 + 4) / Math.max(.01, Math.abs(Math.sin(angle))));
        const x = bx - Math.cos(angle) * offset, y = by - Math.sin(angle) * offset;
        ctx.beginPath();
        ctx.moveTo(x - 7 * Math.cos(angle - .5), y - 7 * Math.sin(angle - .5));
        ctx.lineTo(x, y);
        ctx.lineTo(x - 7 * Math.cos(angle + .5), y - 7 * Math.sin(angle + .5));
        ctx.stroke();
      }
      if (!active || trail >= 1) continue;
      const t = trail * trail * (3 - 2 * trail);
      for (let i = 5; i > 0; i--) {
        const at = Math.max(0, t - i * .018), v = 1 - at;
        ctx.fillStyle = 'rgba(153,255,208,' + (.38 - i * .052) + ')';
        ctx.beginPath();
        ctx.arc(v*v*ax + 2*v*at*cx + at*at*bx, v*v*ay + 2*v*at*cy + at*at*by, 4.4-i*.38, 0, TAU);
        ctx.fill();
      }
      const u = 1 - t;
      const x = u * u * ax + 2 * u * t * cx + t * t * bx;
      const y = u * u * ay + 2 * u * t * cy + t * t * by;
      ctx.fillStyle = '#f1fff9';
      ctx.beginPath();
      ctx.arc(x, y, 4.2, 0, TAU);
      ctx.fill();
    }
    if (trail < 1) frame = requestAnimationFrame(draw);
  }

  const resize = new ResizeObserver(() => {
    ({ width, height } = field.getBoundingClientRect());
    ratio = Math.min(devicePixelRatio || 1, 2);
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    cancelAnimationFrame(frame);
    draw(performance.now());
  });
  resize.observe(field);

  return {
    panel,
    update(model) {
      const messages = (model.panel?.transfers ?? []).map(id => model.byId.get(id)).filter(Boolean);
      const participants = new Set(messages.flatMap(entry => [entry.author, ...entry.recipients]));
      placeActors(model.actors.filter(actor => participants.has(actor.id)));
      const old = live;
      live = messages;
      if (history) {
        render(history.slice(0, cursor), false);
        return;
      }
      if (!old.length) {
        followLive();
        return;
      }
      const previousIds = new Set(old.map(entry => entry.id));
      const boundary = live.findIndex(entry => entry.id === old.at(-1).id);
      const candidates = boundary >= 0 ? live.slice(boundary + 1) : live.filter(entry => dateOf(entry) >= dateOf(old.at(-1)));
      queue.push(...candidates.filter(entry => !previousIds.has(entry.id)));
      if (queue.length && !timer) advanceLive();
      else if (!timer) followLive();
      else updateControls();
    },
    destroy() {
      cancelTimer();
      cancelAnimationFrame(frame);
      for (const animation of motion) animation.cancel();
      resize.disconnect();
    },
  };
}
