import { diskBoardPosts } from './board.mjs';

const seatName = '[\\p{L}\\p{N}_-]+';
const launch = /^(?:已通过 .+? 派发工位“([^”]+)”|Dispatched (\S+)) \((wrk_\w+)\)/u;
const header = /^(\d{4}-\d\d-\d\dT\S+) · (.+)$/u;
const declared = new RegExp(`^\\s*[-*+]\\s+@?(${seatName})[｜：:]\\s*(.+)$`, 'u');
const order = new RegExp(`^@(${seatName})\\s+(职责|改派职责)[｜：:]\\s*(.+)$`, 'u');
const signedRun = new RegExp(`^[^（(]+[（(]@?(${seatName})[,，].*?(wrk_\\w+)[）)](?:\\s*→.*)?$`, 'u');
const genericSeat = /^(?:worker|executor|research|verifier)(?:[-_]?\d+)?$/iu;
const followup = /续单|返修|补件|补做|更新件|追问|resume|follow[- ]?up/i;
const ack = /^(?:\*\*[^*\n]{1,70}[｜|](?:执行)?(?:签收|接单)\*\*\s*|(?:已)?(?:签收|接单)(?=$|[\s。｜：:《]))/u;
const work = /^(?:接手|负责|取证|(?:按|对照|根据).{0,36}(?:查|核|做|审|制作|交付)|[查核做审]|制作|实现|撰写|调研|复核|独审|build\b|implement\b|review\b|research\b)/iu;
const decorative = /[\x60*]/g;

function summary(text) {
  const value = text.replace(decorative, '').split(/[。；;\n]/u, 1)[0].trim();
  if (!value || value.length > 100 || /^(?:工作区|工作目录|cwd\b|[a-z]:[/\\]|(?:\.\.?\/|\/)|RFC\s)/iu.test(value)) return '';
  return value.replace(/^接手/u, '负责');
}

function signedRows(lines) {
  const rows = [];
  for (let index = 0; index < lines.length - 1; index++) {
    const signature = lines[index].match(header);
    if (signature && Number.isFinite(Date.parse(signature[1]))) {
      rows.push({ date: Date.parse(signature[1]), author: signature[2], index: index + 1, line: lines[index + 1] });
    }
  }
  return rows;
}

export function seatDuties({ source, board, workers, briefs, claims, replyRuns }) {
  const lines = board.split(/\r?\n/u);
  const rows = signedRows(lines);
  const posts = diskBoardPosts(lines);
  const runs = new Map(workers.map(worker => [worker.worker_id, worker.name]));
  const isLead = row => {
    const post = posts.get(row.index);
    const claim = claims.findLast(value => Date.parse(value.time) <= row.date);
    return /^(?:Owner|用户|(?:controller|主控)(?:\s*[（(][^）)]+[）)])?)$/iu.test(row.author)
      || post?.sender_role === 'controller' || claim?.name === row.author;
  };
  for (const row of rows) {
    const sent = isLead(row) && row.line.match(launch);
    if (sent && !runs.has(sent[3])) runs.set(sent[3], sent[1] ?? sent[2]);
  }
  const results = new Map([...runs.values()].map(seat => [seat, null]));
  const declaredBy = new Map();
  const evidence = (text, file, anchor) => ({ text, source: file, anchor });
  const boardEvidence = (text, row) => {
    const first = lines.indexOf(row.line);
    const last = lines.lastIndexOf(row.line);
    const separator = board.includes('\r\n') ? '\r\n' : '\n';
    const anchor = first === last ? row.line : lines.slice(row.index - 1, row.index + 1).join(separator);
    return evidence(text, source, anchor);
  };
  for (const { file, text } of briefs) {
    for (const line of text.split(/\r?\n/u)) {
      const entry = line.match(declared);
      if (!entry) continue;
      const name = results.has(entry[1]) ? entry[1] : entry[1].replace(/岗$/u, '');
      if (!results.has(name) || genericSeat.test(name)) continue;
      const duty = summary(entry[2]);
      if (!duty || !(entry[1].endsWith('岗') || work.test(duty))) continue;
      const prior = declaredBy.get(name);
      if (prior === undefined) declaredBy.set(name, evidence(duty, file, line));
      else if (prior?.text !== duty) declaredBy.set(name, null);
    }
  }
  for (const [seat, duty] of declaredBy) results.set(seat, duty);

  const orders = new Map();
  for (const row of rows) {
    const explicit = row.line.match(order);
    if (explicit && isLead(row) && results.has(explicit[1])) {
      const [, seat, verb, value] = explicit;
      const duty = summary(value);
      const previous = orders.get(seat);
      if (duty && (!previous || verb === '改派职责' && row.date >= previous.date)) {
        orders.set(seat, { date: row.date, duty: boardEvidence(duty, row) });
      }
      continue;
    }
    const prefix = row.line.match(ack);
    if (!prefix) continue;
    const post = posts.get(row.index);
    if (post && !post.verified_worker) continue;
    const author = row.author.replace(/^@/u, '').trim();
    const identity = author.match(signedRun);
    const name = post?.sender ?? identity?.[1] ?? author.replace(/[（(](?:Codex|执行工位)[）)]$/u, '');
    const run = post?.worker_id ?? identity?.[2] ?? row.line.match(/^签收\s+(wrk_\w+)/u)?.[1];
    if (!results.has(name) || results.get(name) || declaredBy.has(name) || genericSeat.test(name)) continue;
    if (run && (runs.get(run) !== name || replyRuns.has(run))) continue;
    const opening = row.line.slice(prefix[0].length).trim();
    const clauses = opening.split(/[。；]/u).map(part => part.replace(/^[｜：:。\s]+/u, '').trim());
    if (followup.test(clauses[0])) continue;
    const clause = clauses.find(part => work.test(part));
    const duty = clause && summary(clause.replace(/[，,]\s*(?:稿件|在本单目录|本岗资产|只写|只交|资产仅写).*$/u, ''));
    if (duty) results.set(name, boardEvidence(duty, row));
  }
  for (const [seat, order] of orders) results.set(seat, order.duty);
  return results;
}
