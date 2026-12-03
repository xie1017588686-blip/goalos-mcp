import { boardPosts } from './board-events.mjs';

const el = id => document.getElementById(id);
const node = (tag, cls, text = '') => Object.assign(document.createElement(tag), { className: cls, textContent: text });

export function dialogueView({ openDocument }) {
  const area = el('board-view');
  const feed = el('feed');
  const search = el('message-search');
  const sender = el('message-from');
  const recipient = el('message-to');
  let item, lang, faces, scope, messages, signature;
  const tr = (zh, en) => lang === 'en' ? en : zh;

  function choices(select, title, names) {
    const values = [...new Set(names)].filter(Boolean);
    const key = JSON.stringify([title, values]);
    if (select.dataset.items === key) return;
    const active = select.value;
    select.replaceChildren(new Option(title, '', false, !values.includes(active)),
      ...values.map(value => new Option(value, value, false, value === active)));
    select.setAttribute('aria-label', title);
    select.dataset.items = key;
  }

  function content(message) {
    const box = node('span', 'bubble-text');
    for (const part of message.text.split(/(\(?\bwrk_[a-fA-F0-9]{8,}\)?|(?:[\p{L}\p{N}_.-]+\/)+[\p{L}\p{N}_.-]+\.(?:html?|md)\b|《[^《》\r\n]+》|[\p{L}\p{N}_-]+\.md\b|\[[^\]\r\n]+\]\([^)\r\n]+\)|@[\p{L}\p{N}_-]+)/gu)) {
      const link = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/u);
      const file = link?.[2] ?? part.replace(/^《|》$/g, '');
      if (/^\(?wrk_[a-f0-9]{8,}\)?$/iu.test(part)) {
        box.append(node('span','trace-id',part));
        continue;
      }
      if (!link && part.includes('/') && /\.(?:html?|md)$/iu.test(part) && !Object.hasOwn(item?.files ?? {},file)) {
        const path = node('span','attachment-path');
        path.append(node('span','path-prefix',part.slice(0,part.lastIndexOf('/')+1)),document.createTextNode(part.split('/').at(-1)));
        box.append(path);
        continue;
      }
      if (Object.hasOwn(item?.files ?? {}, file)) {
        const button = node('button', 'file-link', link?.[1] ?? part);
        button.type = 'button';
        button.onclick = () => openDocument(file);
        box.append(button);
      } else box.append(part.startsWith('@') ? node('span', 'mention', part) : document.createTextNode(part));
    }
    return box;
  }

  function measure() {
    if (!feed.clientWidth) return;
    for (const post of feed.querySelectorAll('.post-detail')) {
      const bubble = post.querySelector('.bubble');
      const tall = !!bubble.querySelector('.trace-id,.path-prefix') || post.closest('.chat-row').dataset.system === 'true' || bubble.firstElementChild.scrollHeight > 3 * parseFloat(getComputedStyle(bubble).lineHeight) + 1;
      post.dataset.long = String(tall);
      const toggle = post.querySelector('.post-fold');
      toggle.hidden = !tall;
      if (!tall) post.dataset.open = 'false';
      toggle.setAttribute('aria-expanded', post.dataset.open);
    }
  }
  new ResizeObserver(measure).observe(feed);

  function draw() {
    const boardScope = item?.scope;
    const changedScope = boardScope !== scope;
    if (changedScope) {
      scope = boardScope;
      search.value = sender.value = recipient.value = '';
    }
    search.placeholder = tr('搜索留言', 'Search messages');
    search.setAttribute('aria-label', search.placeholder);
    choices(sender, tr('所有发言人', 'All senders'), messages.map(message => message.author));
    choices(recipient, tr('所有收件人', 'All recipients'), messages.flatMap(message => message.recipients));
    const query = search.value.trim().toLowerCase();
    const key = JSON.stringify([boardScope, lang, messages, query, sender.value, recipient.value, Object.keys(item?.files ?? {})]);
    if (key === signature) return;
    signature = key;
    const scroll = area.scrollTop;
    const follow = changedScope || !feed.children.length || area.scrollHeight - area.clientHeight - scroll < 72;
    const expanded = new Set(changedScope ? [] : [...feed.querySelectorAll('.post-detail[data-open=true]')].map(row => row.dataset.key));
    const expandedGroups = new Set(changedScope ? [] : [...feed.querySelectorAll('.system-events[open]')].map(group => group.dataset.key));
    const shown = messages.filter(message => (!sender.value || sender.value === message.author) &&
      (!recipient.value || message.recipients.includes(recipient.value)) &&
      (!query || [message.text, message.author].join(' ').toLowerCase().includes(query)));
    const rows = [];
    let lastDay = '';
    let previousAuthor, group, groupCount = 0;
    for (const message of shown) {
      const date = message.time ? new Date(message.time) : null;
      const dated = date && Number.isFinite(date.getTime());
      const dayDate = dated ? date : message.localTime ? new Date(message.localTime.replace(' ','T')) : null;
      const day = dayDate ? dayDate.toLocaleDateString(document.documentElement.lang, { month: 'long', day: 'numeric' }) : '';
      if (day && day !== lastDay) { rows.push(node('div','stamp',day)); previousAuthor = group = null; }
      if (day) lastDay = day;
      const row = node('article', 'chat-row');
      row.dataset.message = message.id;
      row.dataset.owner = String(message.author === 'Owner');
      const legacy = message.text.match(/^\s*[-*]?\s*\[\d{4}-\d\d-\d\d \d\d:\d\d\]\s*`?@[\p{L}\p{N}_-]+`?\s*[（(][^）)]+[）)]\s*[：:]\s*/u);
      const dispatch = ['dispatch','reply_run'].includes(message.kind) && message.workerId;
      const system = dispatch || message.kind === 'run_end' || message.kind === 'timeout';
      row.dataset.system = String(Boolean(system));
      const avatar = message.author ? node('span', 'portrait face' + (faces.get(message.author) ?? 1)) : node('i', 'unsigned');
      const details = node('div', 'post-detail');
      details.dataset.key = message.id;
      details.dataset.open = String(expanded.has(message.id));
      const summary = node('div', 'post-head');
      const byline = node('div', 'byline');
      byline.append(node('b', '', message.author ?? tr('未署名', 'Unsigned')));
      if (message.recipients.length) byline.append(node('span', 'post-to', '→ ' + message.recipients.join('、')));
      if (dated) byline.append(node('time', '', date.toLocaleTimeString(document.documentElement.lang, {
        hour: '2-digit', minute: '2-digit', hour12: false,
      })));
      else if (message.localTime) byline.append(node('time', '', message.localTime.slice(11)));
      const fold = node('button', 'post-fold');
      fold.append(node('span', 'more', tr('展开', 'Expand')), node('span', 'less', tr('收起', 'Collapse')));
      byline.append(fold);
      summary.append(byline);
      if (system) {
        const compact = node('span','receipt-label',dispatch ? tr('派发任务','Assigned') :
          message.kind === 'timeout' ? tr('等待超时','Wait timed out') : tr('进程结束','Process ended'));
        byline.insertBefore(compact,fold);
      }
      const bubble = content(legacy ? {...message,text:message.text.slice(legacy[0].length)} : message);
      if (legacy) bubble.prepend(node('span','trace-id',legacy[0]));
      const surface = node('div','bubble');
      surface.append(bubble);
      details.append(summary, surface);
      details.onclick = event => {
        if (details.dataset.long !== 'true' || event.target.closest('.file-link') || getSelection()?.toString()) return;
        details.dataset.open = String(details.dataset.open !== 'true');
        fold.setAttribute('aria-expanded', details.dataset.open);
      };
      const wrapper = node('div', 'chat-content');
      wrapper.append(details);
      row.append(avatar, wrapper);
      if (system) {
        previousAuthor = null;
        if (!group) {
          group = node('details','system-events');
          group.dataset.key = message.id;
          group.open = expandedGroups.has(message.id);
          group.append(node('summary',''));
          rows.push(group);
          groupCount = 0;
        }
        groupCount++;
        group.firstChild.textContent = tr('系统回执','System receipts') + ' · ' + groupCount;
        group.append(row);
      } else {
        row.dataset.continued = String(previousAuthor && previousAuthor === message.author);
        previousAuthor = message.author;
        group = null;
        rows.push(row);
      }
    }
    const filtered = query || sender.value || recipient.value;
    if (item?.board_partial) rows.unshift(node('p', 'stamp', tr('当前显示最近留言', 'Showing recent messages')));
    feed.replaceChildren(...(rows.length ? rows : [node('p', 'empty',
      filtered ? tr('没有匹配的留言。', 'No matching messages.') : tr('暂无留言。', 'No messages yet.'))]));
    measure();
    if (follow && !filtered) area.scrollTop = area.scrollHeight;
    else if (!changedScope) area.scrollTop = scroll;
  }

  for (const control of [search, sender, recipient]) control.oninput = draw;
  return {
    render(next, language, pictures) {
      item = next;
      lang = language;
      faces = pictures;
      const original = Object.keys(item?.files ?? {}).find(file => /^(留言板|board)\.md$/i.test(file));
      const projected = (item?.collaboration?.events ?? []).filter(event => event.source === original);
      const key = (time, text) => (time ?? '') + '\n' + text;
      const known = new Map();
      for (const event of projected) {
        const candidates = new Set([key(event.time, event.text), key(event.time, event.anchor)]);
        for (const candidate of candidates) known.set(candidate, known.has(candidate) ? null : event);
      }
      messages = boardPosts(item?.board).map((post, index) => {
        const event = known.get(key(post.time, post.text));
        const direct = post.text.match(/^\s*@([\p{L}\p{N}_-]+)/u);
        return { ...post, ...event, text: post.text, id: event?.id ?? 'board-' + index,
          recipients: event?.recipients ?? (direct ? [direct[1]] : []) };
      });
      draw();
      const source = el('open-board');
      source.disabled = !original;
      source.onclick = () => { if (original) openDocument(original); };
      return messages.length;
    },
    focus(text) {
      const match = messages?.findLast(message => message.id === text || message.text.includes(text));
      if (!match) return false;
      search.value = sender.value = recipient.value = '';
      draw();
      const row = [...feed.querySelectorAll('.chat-row')].find(entry => entry.dataset.message === match.id);
      if (!row) return false;
      const group = row.closest('.system-events');
      if (group) group.open = true;
      row.querySelector('.post-detail').dataset.open = 'true';
      measure();
      row.scrollIntoView({ block: 'nearest' });
      return true;
    },
  };
}

