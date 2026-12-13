import { createHash } from 'node:crypto';
import { boardMentions } from './seat-routes.mjs';
import { taskOverview } from './task-overview.mjs';

const seat = '[\\p{L}\\p{N}_-]+';
const signature = /^(\d{4}-\d\d-\d\dT\S+) · (.+)$/u;
const inline = /^\s*(?:[-*]\s*)?\[(\d{4}-\d\d-\d\d \d\d:\d\d)\]\s+`?(@[\p{L}\p{N}_-]+)`?\s*[（(](.*)[）)]\s*[：:]\s*(.*)$/u;
const receipt = new RegExp(`^(${seat}?)(接单|签收|交稿|回稿|回传|阻塞)[｜|：:]\\s*(.*)$`, 'u');
const mention = new RegExp(`^(?:[-*]\\s+)?@(${seat})[\\s：:]\\s*(.+)$`, 'u');
const dispatch = /^(?:已通过 .+? 派发工位“([^”]+)”|Dispatched (\S+)) \((wrk_\w+)\)/u;
const ended = /\((wrk_\w+)\).*?(?:退出码|exit code|已由所有者停止|stopped by the owner)/i;
const review = /^(?:主控验收|独审验收|验收|Review)[｜|]\s*(通过|退回|accepted|returned)[｜|]/i;
const fileReference = /《([^《》]+)》|`([^`]+)`|\[[^\]\r\n]+\]\(([^)\r\n]+)\)/gu;
const maximumEvents = 160;

function boardRecords(text) {
  const rows = [];
  let entry;
  for (const line of (text ?? '').split(/\r?\n/)) {
    if (/^<!-- goalos:post [A-Za-z0-9_-]+ -->$/.test(line)) continue;
    const signed = line.match(signature);
    const legacy = line.match(inline);
    if (signed || legacy) {
      entry = signed
        ? { time: signed[1], author: signed[2], text: '' }
        : { localTime: legacy[1], author: legacy[3], text: legacy[2] + ' ' + legacy[4], anchor: line };
      rows.push(entry);
    } else if ((line.match(receipt) && (!entry?.time || entry.text.trim())) || (!entry && line.match(mention))) {
      entry = { author: line.match(receipt)?.[1], text: line };
      rows.push(entry);
    } else if (entry) {
      entry.text += '\n' + line;
    } else if (line.trim() && !/^#/.test(line)) {
      rows.push({ text: line });
    }
  }
  return rows.filter(row => row.text.trim());
}

function processRecords(text) {
  const rows = [];
  let entry;
  for (const line of (text ?? '').split(/\r?\n/)) {
    const signed = line.match(signature);
    if (signed) {
      entry = { time: signed[1], author: signed[2], text: '' };
      rows.push(entry);
    } else if (entry && !entry.text && line === '<!-- goalos:actor worker -->') {
      entry.worker = true;
    } else if (entry && !entry.text && !entry.phase && /^<!-- goalos:phase (update|working|waiting|blocked|recovered|review) -->$/.test(line)) {
      entry.phase = line.split(' ')[2];
    } else if (entry) entry.text += '\n' + line;
  }
  return rows.filter(row => row.text.trim());
}

export function referencedFiles(text) {
  return [...new Set(Array.from((text ?? '').matchAll(fileReference), match => match[1] ?? match[2] ?? match[3]))];
}

export function collaboration(item, processText, sources, followupRuns = new Map()) {
  const actors = new Map();
  const controller = item.controller?.seat ?? item.controller?.engine;
  const workers = item.workers ?? [];
  const members = item.activity?.members ?? [];
  const runs = new Map(workers.map(worker => [worker.worker_id, worker]));
  const records = boardRecords(item.board);
  const dispatchedNames = records.flatMap(row => {
    const match = row.text.trim().match(dispatch);
    return match ? [match[1] ?? match[2]] : [];
  });
  const names = new Map([...members.map(member => member.name), ...workers.map(worker => worker.name), ...dispatchedNames]
    .map(name => [name.toLowerCase(), name]));
  function actor(author) {
    if (!author) return null;
    const name = author.replace(/^@/, '').trim();
    const controllerName = name.match(/^controller\s*[（(/]\s*(.+?)[）)]?$/i)?.[1];
    if (name === '主控（当时未署名）' && !actors.has(name)) actors.set(name,{id:name,name,role:'historical'});
    if (name === '主控（当时未署名）') return name;
    const base = name.replace(/[（(](?:接任主控|执行工位)[）)]$/, '');
    const annotated = base.match(/^(.+?)[（(][^）)]+[）)]$/u)?.[1];
    const id = /^(owner|用户)$/i.test(name) ? 'Owner'
      : controllerName ? (names.get(controllerName.toLowerCase()) ?? controllerName)
      : /^(controller|主控)$/i.test(name) && controller ? controller
      : names.get(base.toLowerCase()) ?? (annotated && names.get(annotated.toLowerCase())) ?? base;
    if (id === 'all') return id;
    if (!actors.has(id)) {
      const member = members.find(person => person.name === id);
      actors.set(id, {
        id, name: id, role: id === 'Owner' ? 'owner' : (controller ? id === controller : member?.controller || controllerName || /^(controller|主控)$/i.test(name)) ? 'controller' : 'seat',
        runtime: member?.state ?? null, model: member?.model ?? null,
        workerId: workers.find(job => job.name === id)?.worker_id ?? null, assignment: member?.assignment ?? null, recent: null, work: null,
        ...(sources.duties?.has(id) ? { duty: sources.duties.get(id) } : {}),
      });
    }
    return id;
  }
  members.forEach(member => actor(member.name));
  sources.duties?.forEach((_, name) => actor(name));
  const seen = new Map();
  function event(row, source, kind, author, recipients = [], workerId) {
    const full = row.text.trim();
    const first = full.split(/\r?\n/, 1)[0];
    const time = Number.isFinite(Date.parse(row.time)) ? row.time : null;
    const key = createHash('sha256').update(JSON.stringify([source, row.time ?? row.localTime, row.author, first])).digest('hex').slice(0, 14);
    const repeat = seen.get(key) ?? 0;
    seen.set(key, repeat + 1);
    const files = [...new Set([
      ...referencedFiles(full),
      ...(full.match(/[\p{L}\p{N}_ .-]+\.md\b/giu)?.map(name => name.trim()) ?? []),
    ])].filter(file => Object.hasOwn(item.files ?? {}, file));
    return {
      id: key + '-' + repeat, source, kind, author: actor(author), signedBy: author ?? null,
      recipients: [...new Set(recipients.map(actor).filter(Boolean))],
      time, localTime: row.localTime ?? null, text: full.slice(0, 6000),
      shortened: full.length > 6000, files, workerId: workerId ?? null, anchor: (row.anchor ?? first).slice(0, 240),
    };
  }

  const requests = new Map();
  const answering = new Map();
  const board = records.map(original => {
    let row = original;
    if (sources.claims?.length && /^(controller|主控)$/i.test(original.author ?? '')) {
      const claim = sources.claims.findLast(entry => original.time && entry.time <= original.time);
      // An undated or pre-lease generic signature cannot identify today's named worker.
      row = {...original, author:claim?.name ?? (item.controller?.seat ? '主控（当时未署名）' : original.author)};
    }
    const first = row.text.trim().split(/\r?\n/, 1)[0];
    const sent = first.match(dispatch);
    if (sent) {
      const name = sent[1] ?? sent[2];
      const receipt = followupRuns.get(sent[3]);
      const seat = actor(name);
      const request = receipt?.seat === name && requests.get(name + '|' + receipt.hash);
      answering.delete(seat);
      if (request?.author) answering.set(seat, { request, runId: sent[3] });
      return { ...event(row, sources.board, receipt ? 'reply_run' : 'dispatch', row.author, [name], sent[3]),
        brief: runs.get(sent[3])?.prompt_preview?.slice(0, 360) ?? null, replyTo: request?.id ?? null };
    }
    const exit = first.match(ended);
    if (exit) {
      const name = runs.get(exit[1])?.name ?? followupRuns.get(exit[1])?.seat;
      const speaker = actor(name ?? row.author);
      if (answering.get(speaker)?.runId === exit[1]) answering.delete(speaker);
      const code = first.match(/(?:退出码|exit code)\s+(-?\d+)/i)?.[1];
      return { ...event(row, sources.board, 'run_end', row.author ?? name, [], exit[1]),
        exitCode: code === undefined ? null : Number(code) };
    }
    const acknowledged = first.match(receipt);
    const to = first.match(mention);
    const verdict = first.match(review);
    if (verdict) {
      const linked = (item.activity?.outputs ?? []).find(output =>
        output.history?.some(entry => entry.line === first && ['accepted', 'returned'].includes(entry.kind)));
      return event(row, sources.board, linked ? (/通过|accepted/i.test(verdict[1]) ? 'accepted' : 'returned') : 'review',
        row.author, linked?.seat ? [linked.seat] : []);
    }
    if (acknowledged) {
      const kind = ({ 接单: 'ack', 签收: 'ack', 交稿: 'submitted', 回稿: 'submitted', 回传: 'submitted', 阻塞: 'blocked' })[acknowledged[2]];
      return event(row, sources.board, kind, acknowledged[1],
        [...acknowledged[3].matchAll(/(?:^|\s)@([\p{L}\p{N}_-]+)/gu)].map(m => m[1]));
    }
    if (/调度监控脚本等待.*上限|watchdog.*timed? out/i.test(first)) {
      return event(row, sources.board, 'timeout', row.author, [], first.match(/\bwrk_\w+/)?.[0]);
    }
    if (to) {
      const message = event(row, sources.board, /^controller|^主控/i.test(row.author ?? '') ? 'dispatch' : 'message',
        row.author, [to[1]]);
      const address = boardMentions(first + '\n', to[1])[0];
      if (address && message.author) {
        const key = to[1] + '|' + address.hash;
        // A reused message may refer to more than one source row. Only a unique request gets a reply link.
        requests.set(key, requests.has(key) ? null : message);
      }
      return message;
    }
    const noted = event(row, sources.board, 'message', row.author);
    if (noted.author && /^(?:已)?(?:签收|接单)(?=$|[《：:\s])/u.test(first)) noted.kind = 'ack';
    if (noted.author && noted.files.length && /(?:^|[。！；，]\s*)(?:交稿|回传|已交付|已提交|交\s*\[)/u.test(row.text.trim())) {
      noted.kind = 'submitted';
    }
    const linked = answering.get(noted.author);
    if (noted.kind === 'message' && linked && noted.time) {
      const endedAt = runs.get(linked.runId)?.ended_at;
      if (!endedAt || Date.parse(noted.time) <= Date.parse(endedAt)) {
        noted.kind = 'reply';
        noted.recipients = [linked.request.author];
        noted.replyTo = linked.request.id;
        noted.workerId = linked.runId;
      }
    }
    return noted;
  });

  const pendingBrief = new Map();
  for (const entry of board) {
    if (entry.kind === 'dispatch' || entry.kind === 'reply_run') {
      for (const seat of entry.recipients) {
        pendingBrief.delete(seat);
        if (entry.workerId && !entry.brief && entry.kind === 'dispatch') pendingBrief.set(seat,entry);
      }
    } else if (entry.kind === 'ack') {
      const sent = pendingBrief.get(entry.author);
      const mentioned = entry.text.match(/\bwrk_\w+/g) ?? [];
      if (sent && (!mentioned.length || mentioned.includes(sent.workerId))) {
        sent.receiptBrief = entry.text.slice(0,240);
        pendingBrief.delete(entry.author);
      }
    }
  }

  const blocked = new Set();
  const process = processRecords(processText).sort((left, right) => Date.parse(left.time) - Date.parse(right.time)).map(row => {
    const sentences = row.text.trim().split(/[。！？\r\n]/u).map(line => line.trim()).filter(Boolean);
    const summary = sentences[0];
    const step = summary.match(/第\s*(\d+)\s*(?:步|项|岗)|\bstep\s+(\d+)/i);
    const key = JSON.stringify([actor(row.author), step?.[1] ?? step?.[2] ?? null]);
    let kind = 'progress';
    const obstacle = sentences.find(line => /(?:首次|首轮|当前|关键)?(?:遇阻|受阻|卡住|阻塞)(?:[：:]|。|$|，)|\bblocked\b/i.test(line) &&
      !/未遇阻|无阻塞|已解除阻塞|已恢复|\bnot blocked\b|\bunblocked\b/i.test(line));
    if (obstacle) {
      blocked.add(key);
      kind = 'blocked';
    } else if (blocked.has(key) && /恢复|解除|完成实测|验证通过|(?:本岗|第\s*\d+\s*(?:步|项|岗)[^。]*?)完成|\brecovered\b|\bunblocked\b/i.test(summary)) {
      blocked.delete(key);
      kind = 'recovered';
    }
    const next = sentences.findLastIndex(line => /仍待|还需|接下来|下一步|等待|^待|^next\b|\bawaiting\b/i.test(line));
    const lead = next > 1 ? sentences[next - 1].split(/[，；]/u).at(-1).trim() : '';
    const preview = obstacle || (lead ? lead + '。' + sentences[next] : null);
    if (row.phase === 'blocked' || row.phase === 'recovered') kind = row.phase;
    return { ...event(row, sources.process, kind, row.author), phase: row.phase ?? null, preview, step: step?.[1] ?? step?.[2] ?? null };
  });
  // Undated records keep their original position relative to dated records in the same file.
  const timed = list => {
    let anchor = list.find(entry => entry.time)?.time;
    return list.map(entry => {
      anchor = entry.time ?? anchor;
      return { entry, order: anchor ? Date.parse(anchor) : -Infinity };
    });
  };
  const ordered = [...timed(board), ...timed(process)].sort((a, b) => a.order - b.order).map(row => row.entry);
  for (const entry of ordered) {
    if (entry.kind === 'dispatch' && entry.workerId) {
      for (const recipient of entry.recipients) {
        const assignee = actors.get(recipient);
        if (assignee) assignee.work = entry.id;
      }
    }
    const member = actors.get(entry.author);
    if (member && entry.source === sources.process) member.reportedPhase = entry.phase && entry.phase !== 'update'
      ? { phase: entry.phase, time: entry.time, event: entry.id } : null;
    if (!member || ['run_end', 'reply_run'].includes(entry.kind)) continue;
    member.recent = entry.id;
    if (['ack', 'progress', 'blocked', 'recovered', 'submitted'].includes(entry.kind)) member.work = entry.id;
  }
  const overview = taskOverview(item.activity ?? {}, ordered, sources.goal ?? null);
  const visible = ordered.slice(-maximumEvents);
  if (ordered.length > maximumEvents) {
    const ids = new Set([...overview.issues, ...overview.active.map(run => run.latest)]);
    overview.earlierEvidence = ordered.slice(0, -maximumEvents).filter(event => ids.has(event.id));
  }
  const transfers = visible.filter(entry => entry.source === sources.board && entry.author &&
    !['reply_run','run_end'].includes(entry.kind) && entry.recipients.some(id => id !== 'all' && id !== entry.author));
  const lastReport = visible.findLast(entry => entry.phase ||
    entry.source === sources.board && ['message','submitted','reply','accepted','returned'].includes(entry.kind));
  return { actors: [...actors.values()], events: visible, overview, panel: {
    hasSubmission: ordered.some(entry => entry.kind === 'submitted'), transfers: transfers.map(entry => entry.id), lastReport: lastReport?.id ?? null,
  },
    partial: !!sources.partial || ordered.length > maximumEvents };
}
