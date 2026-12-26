import {reportSchema} from './report-profile.mjs'

const kinds = new Set(['text', 'report', 'html'])
const chapterText = /^第[ \t　]*([〇零一二三四五六七八九十百千万两０-９\d]+)[ \t　]*[章回节](?![〇零一二三四五六七八九十百千万两０-９\d])/
const bookAppendix = /^(?:[附正文批末卷终本轮第\d· ]*)?(?:附记|附录|后记|交稿附记|创作说明|作者说明|返修说明|卷末说明|编者按|考据与复盘)/
const chineseDigit = new Map([...('零一二三四五六七八九')].map((character, number) => [character, number]))
chineseDigit.set('〇', 0)
chineseDigit.set('两', 2)
const chineseUnit = new Map([['十', 10], ['百', 100], ['千', 1000], ['万', 10000]])
const maxTextLength = 6 * 1024 * 1024
const maxBlockText = 10000
const tablePageRows = 30

function document(kind, suppliedTitle, fallback, metadata = {}) {
  const title = typeof suppliedTitle === 'string' && suppliedTitle.trim()
    ? suppliedTitle.trim().slice(0, 200)
    : fallback || '本地作品'
  return { title, kind, supported: true, sections: [], metadata }
}

function unsupported(kind, title, reason) {
  return { ...document(kind, title, '正文不可用'), supported: false, reason }
}

function newSection(reading, title, line, properties = {}) {
  const section = {
    id: 's' + (reading.sections.length + 1),
    title, line, endLine: line, role: 'section', blocks: [], ...properties,
  }
  reading.sections.push(section)
  return section
}

function block(section, type, text, line, endLine = line, extra) {
  if (!text && !extra?.rows) return
  const value = { type, text, line, endLine, ...extra }
  section.blocks.push(value)
  section.endLine = Math.max(section.endLine, endLine)
}

function proseBlock(section, type, text, line, { sourceLines = false, endLine = line, ...extra } = {}) {
  if (!text) return
  let at = 0
  let begin = line
  let column = 1
  while (at < text.length) {
    let end = Math.min(text.length, at + maxBlockText)
    if (end < text.length) {
      const nearEnd = at + Math.floor(maxBlockText / 2) + 1
      const newline = text.slice(nearEnd, end).lastIndexOf('\n')
      if (newline >= 0) end = nearEnd + newline + 1
      if (text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) end -= 1
    }
    const piece = text.slice(at, end)
    const linesBeforeLast = sourceLines ? (piece.match(/\n/g)?.length ?? 0) : 0
    const endsOnNextLine = sourceLines && piece.endsWith('\n')
    const last = sourceLines ? begin + linesBeforeLast - Number(endsOnNextLine) : endLine
    block(section, type, piece, begin, last, {
      ...(sourceLines && { sourceLines: true, column }),
      ...extra,
    })
    if (sourceLines) {
      begin += linesBeforeLast
      column = linesBeforeLast ? piece.length - piece.lastIndexOf('\n') : column + piece.length
    }
    at = end
  }
}

function tableBlocks(section, rows, rowLines, {
  header = true, line = rowLines[0], endLines = rowLines, label,
} = {}) {
  if (!rows.length) return
  const firstData = header ? 1 : 0
  for (let start = firstData; start < Math.max(rows.length, firstData + 1); start += tablePageRows) {
    const end = Math.min(start + tablePageRows, rows.length)
    const data = rows.slice(start, end)
    const lines = rowLines.slice(start, end)
    const lastLines = endLines.slice(start, end)
    if (header) {
      data.unshift(rows[0])
      lines.unshift(rowLines[0])
      lastLines.unshift(endLines[0])
    }
    const at = start === firstData ? line : rowLines[start]
    const last = Math.max(at, ...lastLines)
    block(section, 'table', data.map(row => row.join('\t')).join('\n'), at, last, {
      rows: data, rowLines: lines, rowEndLines: lastLines, header, ...(label && { label }),
    })
  }
}

function chapterNumber(raw) {
  const word = raw.normalize('NFKC')
  if (/^\d{1,6}$/.test(word)) return Number(word) || undefined
  if (word.length > 9 || [...word].some(c => !chineseDigit.has(c) && !chineseUnit.has(c))) return undefined
  if ([...word].every(c => chineseDigit.has(c))) {
    return Number([...word].map(c => chineseDigit.get(c)).join('')) || undefined
  }
  let result = 0
  let part = 0
  let digit = 0
  for (const character of word) {
    if (chineseDigit.has(character)) {
      digit = chineseDigit.get(character)
    } else if (character === '万') {
      result += (part + digit || 1) * 10000
      part = digit = 0
    } else {
      part += (digit || 1) * chineseUnit.get(character)
      digit = 0
    }
  }
  return result + part + digit || undefined
}

function chapterHeading(text, explicit = true) {
  if (text.length > 120) return undefined
  const prefix = chapterText.exec(text)
  if (!prefix) return undefined
  if (!explicit && text.length > prefix[0].length && !/^[\s　:：·—]|^[-–]/.test(text.slice(prefix[0].length))) {
    return undefined
  }
  return chapterNumber(prefix[1])
}

function markdownHeading(text) {
  const match = /^ {0,3}(#{1,6})[ \t]+(.+)$/.exec(text)
  if (!match) return null
  const title = match[2].replace(/[ \t]+#+[ \t]*$/, '').trim()
  return title ? { depth: match[1].length, title, chapter: chapterHeading(title) } : null
}

function openingFence(text) {
  const match = /^ {0,3}(\u0060{3,}|~{3,})(.*)$/.exec(text)
  if (!match || (match[1][0] === '\u0060' && match[2].includes('\u0060'))) return null
  return match[1]
}

function closesFence(text, open) {
  const mark = text.trim()
  return mark.length >= open.length && [...mark].every(c => c === open[0])
}

function markdownPlan(lines) {
  let fence = null
  let chapterDepth = Infinity
  let firstHeading = null
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (fence) {
      if (closesFence(line, fence)) fence = null
      continue
    }
    fence = openingFence(line)
    if (fence) continue
    const heading = markdownHeading(line)
    if (heading && !firstHeading) firstHeading = { ...heading, line: index + 1 }
    if (heading?.chapter && !bookAppendix.test(heading.title)) chapterDepth = Math.min(chapterDepth, heading.depth)
  }
  const cover = firstHeading && firstHeading.depth === 1 && !firstHeading.chapter &&
    lines.slice(0, firstHeading.line - 1).every(line => !line.trim()) ? firstHeading : null
  return { cover, chapterDepth }
}

function markdownCells(line) {
  if (!line.includes('|')) return null
  const trimmed = line.trim()
  const cells = []
  let codeFence = 0
  let current = ''
  for (let i = 0; i < trimmed.length; i += 1) {
    const character = trimmed[i]
    if (character === '\\' && trimmed[i + 1] === '|') {
      current += '|'
      i += 1
    } else if (character === '\u0060') {
      const begin = i
      while (trimmed[i + 1] === '\u0060') i += 1
      const count = i - begin + 1
      codeFence = codeFence === count ? 0 : codeFence || count
      current += trimmed.slice(begin, i + 1)
    } else if (character === '|' && !codeFence) {
      cells.push(current.trim())
      current = ''
    } else {
      current += character
    }
  }
  cells.push(current.trim())
  if (trimmed.startsWith('|')) cells.shift()
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) cells.pop()
  return cells.length > 1 ? cells : null
}

function markdownTable(lines, start) {
  const header = markdownCells(lines[start])
  const separator = markdownCells(lines[start + 1] || '')
  if (!header || !separator || header.length !== separator.length || !separator.every(cell => /^:?-{1,}:?$/.test(cell))) {
    return null
  }
  const rows = [header]
  const rowLines = [start + 1]
  let next = start + 2
  for (; next < lines.length; next += 1) {
    const cells = markdownCells(lines[next])
    if (!cells || cells.length !== header.length) break
    rows.push(cells)
    rowLines.push(next + 1)
  }
  return { rows, rowLines, next }
}

function parseText(text, title, { useCover = true } = {}) {
  const lines = text.split('\n')
  const { chapterDepth, cover: possibleCover } = markdownPlan(lines)
  const cover = useCover && possibleCover
  const hasChapters = Number.isFinite(chapterDepth) || lines.some((line, index) =>
    (!index || !lines[index - 1].trim()) && chapterHeading(line.trim(), false))
  const reading = document('text', title, cover?.title || '', { lineCount: lines.length, chapters: 0 })
  const headingLimit = Number.isFinite(chapterDepth) ? chapterDepth : 2
  let current
  let appendix = false
  let pending = []
  let paragraphLine = 1
  const keep = () => current ??= newSection(reading, hasChapters ? '卷首' : reading.title, paragraphLine, { role: 'section' })
  const flush = () => {
    if (!pending.length) return
    proseBlock(keep(), 'p', pending.join('\n'), paragraphLine, { sourceLines: true })
    pending = []
  }

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i]
    const line = i + 1
    const trimmed = raw.trim()
    if (!trimmed) {
      flush()
      continue
    }
    const fence = openingFence(raw)
    if (fence) {
      flush()
      paragraphLine = line
      const start = i + 1
      while (i + 1 < lines.length && !closesFence(lines[i + 1], fence)) i += 1
      const fenced = lines.slice(start, i + 1).join('\n')
      if (fenced) proseBlock(keep(), 'pre', fenced, start + 1, { sourceLines: true })
      if (i + 1 < lines.length) i += 1
      continue
    }
    const heading = markdownHeading(raw)
    const plainChapter = !heading && (!i || !lines[i - 1].trim()) ? chapterHeading(trimmed, false) : undefined
    if (heading || plainChapter) {
      flush()
      paragraphLine = line
      if (cover?.line === line) continue
      const name = heading?.title || trimmed
      const chapter = heading?.chapter ?? plainChapter
      const depth = heading?.depth ?? headingLimit
      const isAppendix = hasChapters && bookAppendix.test(name) && depth <= headingLimit
      const isChapter = chapter && depth <= headingLimit && (!appendix || Boolean(heading))
      if (isChapter) {
        appendix = false
        current = newSection(reading, name, line, { role: 'chapter', chapter })
        reading.metadata.chapters += 1
      } else if (isAppendix || heading?.depth <= headingLimit) {
        appendix = Boolean(isAppendix || appendix)
        current = newSection(reading, name, line, { role: appendix ? 'appendix' : 'section' })
      } else {
        block(keep(), 'h', name, line, line, { level: Math.max(2, depth) })
      }
      continue
    }

    const table = raw.includes('|') ? markdownTable(lines, i) : null
    if (table) {
      flush()
      paragraphLine = line
      tableBlocks(keep(), table.rows, table.rowLines)
      i = table.next - 1
      continue
    }
    if (/^ {0,3}(?:[-_*]\s*){3,}$/.test(raw)) {
      flush()
      continue
    }
    const quote = /^ {0,3}> ?(.*)$/.exec(raw)
    const item = /^ {0,3}(?:[-*+]|\d+[.)])[ \t]+(.*)$/.exec(raw)
    if (quote || item) {
      flush()
      paragraphLine = line
      proseBlock(keep(), quote ? 'quote' : 'item', (quote ?? item)[1], line, { sourceLines: true })
      continue
    }
    if (!pending.length) paragraphLine = line
    pending.push(raw)
  }
  flush()
  return reading
}

const entities = new Map([
  ['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"], ['nbsp', '\u00a0'],
  ['ndash', '–'], ['mdash', '—'], ['hellip', '…'], ['middot', '·'],
  ['lsquo', '‘'], ['rsquo', '’'], ['ldquo', '“'], ['rdquo', '”'], ['times', '×'],
  ['minus', '−'], ['bull', '•'], ['le', '≤'], ['ge', '≥'], ['copy', '©'], ['reg', '®'],
])
function decodeEntities(value) {
  return value.replace(/&(#x[0-9a-f]{1,8}|#[0-9]{1,9}|[a-z][a-z0-9]{1,16});/gi, (original, code) => {
    if (code[0] !== '#') return entities.get(code.toLowerCase()) ?? original
    const hex = code[1].toLowerCase() === 'x'
    const number = parseInt(code.slice(hex ? 2 : 1), hex ? 16 : 10)
    return number > 0 && number <= 0x10ffff && !(number >= 0xd800 && number <= 0xdfff)
      ? String.fromCodePoint(number) : '\uFFFD'
  })
}
const voidTags = new Set(['area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr'])
const invisibleTags = new Set([
  'head','nav','noscript','template','svg','math','iframe','object','canvas','form','applet','frameset','audio','video',
  'button','select','dialog','picture',
])
const rawInvisible = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'plaintext'])
const paragraphTags = new Set(['p', 'pre', 'blockquote', 'li', 'summary', 'dd', 'dt'])
const boundaries = new Set(['div','aside','article','header','footer','ul','ol','dl','figure','figcaption','address','details'])
function htmlAttributes(attributes) {
  const result = new Map()
  const fields = /([^\s=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`=]+)))?/g
  for (const match of attributes.matchAll(fields)) {
    result.set(match[1].toLowerCase(), match[2] ?? match[3] ?? match[4] ?? '')
  }
  return result
}
function isInvisible(attrs) {
  return attrs.has('hidden') || attrs.has('inert') || attrs.get('aria-hidden')?.toLowerCase().trim() === 'true' ||
    /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)(?:\s|!|;|$)/i.test(attrs.get('style') || '')
}

// Bounded tokenization for text extraction. There is no DOM, URL resolution,
// network access, or handling of script from the document.
function htmlTokens(text, { controls = false } = {}) {
  const result = []
  const hidden = []
  const tagPattern = /<(\/?)([a-z][a-z0-9:_-]*)(?=[\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)>/iy
  let position = 0
  let line = 1

  function consume(end) {
    const portion = text.slice(position, end)
    line += portion.match(/\n/g)?.length ?? 0
    position = end
    return portion
  }
  function emit(type, properties, at, endLine) {
    if (!hidden.length) result.push({ type, line: at, endLine, ...properties })
  }
  function skipRaw(tag, after) {
    if (tag === 'plaintext') {
      consume(text.length)
      return
    }
    const close = new RegExp('</' + tag + '\\s*>', 'gi')
    close.lastIndex = after
    const end = close.exec(text)
    consume(end ? close.lastIndex : text.length)
  }

  while (position < text.length) {
    const at = line
    if (text[position] !== '<') {
      const next = text.indexOf('<', position)
      const value = consume(next < 0 ? text.length : next)
      if (!hidden.length) emit('text', { value: decodeEntities(value) }, at, line)
      continue
    }
    if (text.startsWith('<!--', position)) {
      const end = text.indexOf('-->', position + 4)
      consume(end < 0 ? text.length : end + 3)
      continue
    }
    if (text.startsWith('<!', position) || text.startsWith('<?', position)) {
      const end = text.indexOf('>', position + 2)
      consume(end < 0 ? text.length : end + 1)
      continue
    }
    tagPattern.lastIndex = position
    const match = tagPattern.exec(text)
    if (!match) {
      const malformed = /^<(script|style|textarea|title|xmp|plaintext)\b/i.exec(text.slice(position, position + 16))
      if (malformed) {
        skipRaw(malformed[1].toLowerCase(), position + malformed[0].length)
        continue
      }
      consume(position + 1)
      emit('text', { value: '<' }, at, line)
      continue
    }
    const close = Boolean(match[1])
    const tag = match[2].toLowerCase()
    const end = tagPattern.lastIndex
    if (!close && rawInvisible.has(tag)) {
      skipRaw(tag, end)
      continue
    }
    consume(end)
    const single = voidTags.has(tag) || /\/\s*$/.test(match[3])
    if (close) {
      if (hidden.length) {
        if (hidden.at(-1) === tag) hidden.pop()
      } else {
        emit('end', { tag }, at, line)
      }
      continue
    }
    const attrs = hidden.length ? null : htmlAttributes(match[3])
    const controlTag = controls && (tag === 'button' || tag === 'nav')
    if (hidden.length || (invisibleTags.has(tag) && !controlTag) || isInvisible(attrs)) {
      if (!single) hidden.push(tag)
      continue
    }
    const id = tag === 'section' || tag === 'article' ? attrs.get('id') : undefined
    emit('start', { tag, id }, at, line)
    if (single && !voidTags.has(tag)) emit('end', { tag }, at, line)
  }
  return result
}

function plainHtml(value, preserve = false) {
  if (preserve) return value
  return value.split('\n').map(line => line.replace(/[ \t\f]+/g, ' ').trim()).join('\n').trim()
}
function htmlSectionRole(id) {
  if (/^g[1-9]\d{0,2}$/.test(id ?? '')) return { role: 'group', group: Number(id.slice(1)) }
  if (id === 'g0') return { role: 'overview' }
  if (id === 'lookup') return { role: 'lookup' }
  if (id === 'links') return { role: 'relations' }
  return { role: 'section' }
}

// A canvas app may have no prose. Require a complete, labelled main control
// before including footer actions. Never use attributes or script as labels.
function staticControls(text, reading) {
  let inMain = false, inFooter = false, hasMainControl = false
  let button = null
  const labels = []
  for (const { type, tag, value, line, endLine } of htmlTokens(text, { controls: true })) {
    if (tag === 'main' || tag === 'footer') {
      button = null
      if (tag === 'main') inMain = type === 'start'
      else inFooter = type === 'start'
    } else if (tag === 'button' && type === 'start' && (inMain || inFooter)) {
      button = { line, text: '' }
    } else if (button && type === 'text') {
      button.text += value
    } else if (button && tag === 'br') {
      button.text += ' '
    } else if (button && tag === 'button' && type === 'end') {
      const label = decodeSourceWhitespace(button.text).trim()
      if (/[\p{L}\p{N}]/u.test(label)) {
        labels.push({ text: label, line: button.line, endLine })
        if (inMain) hasMainControl = true
      }
      button = null
    }
  }
  if (!hasMainControl) return
  reading.metadata.format = 'static-controls'
  const section = newSection(reading, '界面按钮（静态文字）', labels[0].line)
  for (const label of labels) proseBlock(section, 'item', label.text, label.line, { endLine: label.endLine })
}

function parseHtml(text, title) {
  const tokens = htmlTokens(text)
  const onlyMain = tokens.some(token => token.type === 'start' && token.tag === 'main')
  const articles = tokens.filter(token => token.type === 'start' && token.tag === 'article')
  const daily = articles.length === 14 && articles.every(({ id }, index) => id === 'r' + index)
  const reading = document('html', title, '', { lineCount: text.split('\n').length, groups: 0, industries: 0 })
  if (daily) reading.metadata.format = 'daily'
  const sections = []
  let current = null
  let capture = null
  let table = null
  let mainDepth = 0
  let dailyArticle = null
  let firstTitle = true
  const ensure = line => current ??= newSection(reading, reading.title, line)
  const append = (chunk, line, endLine) => {
    const part = decodeSourceWhitespace(chunk, capture?.type === 'pre')
    if (!capture) {
      if (!part.trim()) return
      capture = { tag: '', type: 'p', text: '', line, endLine }
    }
    capture.text += part
    capture.endLine = Math.max(capture.endLine, endLine)
  }
  function flush() {
    if (!capture) return
    const { tag, level, line, endLine, type, text: raw } = capture
    capture = null
    const body = plainHtml(raw, type === 'pre')
    if (!body.trim()) return
    if (tag === 'h1' && firstTitle && !title) reading.title = body.slice(0, 200)
    if (level) {
      const industry = dailyArticle?.depth > 0 && /^.+[\s　](\d{6})$/.exec(body)
      if (industry && current?.role === 'group' && !dailyArticle.codes.has(industry[1])) {
        dailyArticle.codes.add(industry[1])
        current.industries = (current.industries ?? 0) + 1
        reading.metadata.industries += 1
      }
      firstTitle = false
      if (sections.length && !current.title) {
        current.title = body
        if (!current.blocks.length) current.line = line
        current.endLine = Math.max(current.endLine, endLine)
        return
      }
      if (!sections.length && level <= 2) {
        current = newSection(reading, body, line, { endLine })
        return
      }
    }
    proseBlock(ensure(line), type, body, line, { endLine, ...(level && { level }) })
  }
  function htmlCloseCell() {
    if (!table?.cell) return
    table.row?.push(plainHtml(table.cell.text))
    if (table.cell.tag === 'th' && !table.rows.length) table.firstHeader = true
    table.cell = null
  }
  function htmlCloseRow(endLine) {
    if (!table?.row) return
    htmlCloseCell()
    if (table.row.length) {
      table.rows.push(table.row)
      table.lines.push(table.rowLine)
      table.lastLines.push(endLine)
    }
    table.row = null
  }
  function writeTable(endLine) {
    htmlCloseRow(endLine)
    if (table.rows.length) {
      const part = ensure(table.line)
      tableBlocks(part, table.rows, table.lines, {
        header: table.firstHeader, line: table.line, endLines: table.lastLines,
      })
      if (part.role === 'group') {
        const count = table.rows.length - Number(table.firstHeader)
        part.industries = (part.industries ?? 0) + count
        reading.metadata.industries += count
      }
      part.endLine = Math.max(part.endLine, endLine)
    }
    table = null
  }
  function htmlTableToken(type, tag, line, endLine, value) {
    if (tag === 'table') {
      if (type === 'start') table.depth += 1
      else if (--table.depth === 0) writeTable(endLine)
      return
    }
    if (table.depth !== 1) return
    if (tag === 'tr' && type === 'start') {
      htmlCloseRow(line)
      table.row = []
      table.rowLine = line
    } else if (tag === 'tr' && type === 'end') {
      htmlCloseRow(endLine)
    } else if ((tag === 'td' || tag === 'th') && type === 'start') {
      htmlCloseCell()
      table.cell = { tag, text: '' }
    } else if ((tag === 'td' || tag === 'th') && type === 'end') {
      htmlCloseCell()
    } else if (table.cell && tag === 'br' && type === 'start') {
      table.cell.text += '\n'
    } else if (table.cell && type === 'text') {
      table.cell.text += decodeSourceWhitespace(value)
    }
  }

  for (const { type, tag, line, endLine, value, id } of tokens) {
    if (tag === 'main') {
      mainDepth += type === 'start' ? 1 : -1
      if (!mainDepth) flush()
      continue
    }
    if (onlyMain && mainDepth < 1) continue
    if (table) {
      htmlTableToken(type, tag, line, endLine, value)
      continue
    }
    if (type === 'text') {
      append(value, line, endLine)
      continue
    }
    if (tag === 'br' && type === 'start') {
      if (capture) {
        capture.text += '\n'
        capture.endLine = Math.max(capture.endLine, endLine)
      }
      continue
    }
    if (daily && tag === 'article') {
      flush()
      if (type === 'start') {
        sections.push(current)
        const role = htmlSectionRole('g' + id.slice(1))
        if (role.group) reading.metadata.groups += 1
        current = newSection(reading, '', line, role)
        dailyArticle = { codes: new Set(), depth: 0 }
      } else if (dailyArticle) {
        current.endLine = Math.max(current.endLine, endLine)
        current = sections.pop()
        dailyArticle = null
      }
      continue
    }
    if (tag === 'section') {
      flush()
      if (dailyArticle) {
        dailyArticle.depth = Math.max(0, dailyArticle.depth + (type === 'start' ? 1 : -1))
        continue
      }
      if (type === 'start') {
        sections.push(current)
        const role = htmlSectionRole(id)
        if (role.group) reading.metadata.groups += 1
        current = newSection(reading, '', line, role)
      } else if (sections.length) {
        current.endLine = Math.max(current.endLine, endLine)
        current = sections.pop()
      }
      continue
    }
    if (tag === 'table' && type === 'start') {
      flush()
      table = { line, depth: 1, rows: [], lines: [], lastLines: [], firstHeader: false }
      continue
    }
    const level = /^h[1-6]$/.test(tag) ? Number(tag[1]) : tag === 'summary' ? 3 : 0
    if (level || paragraphTags.has(tag)) {
      if (type === 'start') {
        if (capture?.tag === 'blockquote' && tag === 'p') {
          if (capture.text.trim()) capture.text += '\n'
          continue
        }
        flush()
        const type = level ? 'h' : tag === 'li' || tag === 'dd' ? 'item'
          : tag === 'pre' ? 'pre' : tag === 'blockquote' ? 'quote' : 'p'
        capture = { tag, type, level, text: '', line, endLine }
      } else if (capture?.tag === tag) {
        capture.endLine = Math.max(capture.endLine, endLine)
        flush()
      }
    } else if (boundaries.has(tag) && capture && !capture.tag) {
      flush()
    }
  }
  if (table) writeTable(tokens.at(-1)?.endLine || table.line)
  flush()
  reading.sections = reading.sections.filter(section => section.title || section.blocks.length)
  for (const section of reading.sections) if (!section.title) section.title = '正文'
  if (!reading.sections.length && onlyMain && /<button[\s/>]/i.test(text)) staticControls(text, reading)
  return reading
}

function decodeSourceWhitespace(value, preserve = false) {
  return preserve ? value : value.replace(/[ \t\f\n]+/g, ' ')
}

export function parseReading({ text, kind = 'text', title } = {}) {
  if (!kinds.has(kind)) return unsupported('text', title, 'unsupported_kind')
  if (typeof text !== 'string') return unsupported(kind, title, 'invalid_source_text')
  if (text.length > maxTextLength) return unsupported(kind, title, 'source_too_large')
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (kind === 'report') return parseReport(normalized, title)
  if (kind === 'html') return parseHtml(normalized, title)
  return parseText(normalized, title)
}

const queryFold = value => value.normalize('NFKC').toLowerCase().replace(/[\s|\p{P}\p{Z}]+/gu, '')
const graphemes = new Intl.Segmenter('und', { granularity: 'grapheme' })
function searchSpan(text, query, normalizedQuery) {
  const direct = text.indexOf(query)
  if (direct >= 0) return { start: direct, end: direct + query.length }
  const folded = queryFold(text)
  const index = folded.indexOf(normalizedQuery)
  if (index < 0) return null
  let normalizedAt = 0
  let begin = null
  for (const { segment, index: sourceAt } of graphemes.segment(text)) {
    const next = normalizedAt + queryFold(segment).length
    if (begin === null && next > index) begin = sourceAt
    if (begin !== null && next >= index + normalizedQuery.length) {
      return { start: begin, end: sourceAt + segment.length }
    }
    normalizedAt = next
  }
  return null
}

function excerpt(text, start, end) {
  let before = Math.max(0, start - 56)
  let after = Math.min(text.length, end + 86)
  if (text.charCodeAt(before) >= 0xdc00 && text.charCodeAt(before) <= 0xdfff) before -= 1
  if (text.charCodeAt(after) >= 0xdc00 && text.charCodeAt(after) <= 0xdfff) after += 1
  return (before > 0 ? '…' : '') + text.slice(before, after) + (after < text.length ? '…' : '')
}

function hitsFor(reading, query, filter) {
  const normalized = queryFold(query)
  if (!normalized) return { hits: [], hitsPartial: false }
  const hits = []
  const counts = new Set()
  const maximum = 30
  let partial = false
  for (const section of reading.sections) {
    if (filter && filter !== section.id) continue
    function add(text, from, to, offset, options = {}) {
      if (!text) return
      const span = searchSpan(text, query, normalized)
      if (!span) return
      const line = options.sourceLines ? from + (text.slice(0, span.start).match(/\n/g)?.length ?? 0) : from
      const endLine = options.sourceLines ? line + (text.slice(span.start, span.end).match(/\n/g)?.length ?? 0) : to
      const signature = [section.id, line, text].join('\0')
      if (counts.has(signature)) return
      if (hits.length >= maximum) {
        partial = true
        return
      }
      counts.add(signature)
      hits.push({ section: section.id, title: section.title, offset, line, endLine,
        text: excerpt(text, span.start, span.end), ...(options.row !== undefined && { row: options.row }) })
    }

    add(section.title, section.line, section.line, 0)
    for (const [offset, content] of section.blocks.entries()) {
      if (content.rows) {
        for (const [row, data] of content.rows.entries()) {
          add(data.join('　'), content.rowLines[row], content.rowEndLines[row], offset, { row })
          if (partial) break
        }
      } else {
        add(content.text, content.line, content.endLine, offset, content)
      }
      if (partial) break
    }
    if (partial) break
  }
  return { hits, hitsPartial: partial }
}

function tocEntry(section) {
  const { id, title, line, endLine, role, chapter, group, industries } = section
  return {
    id, title, line, endLine, role, count: section.blocks.length,
    ...(chapter && { chapter }), ...(group && { group }), ...(industries && { industries }),
  }
}

export function readSection(reading, { section, offset = 0, limit = 24, query } = {}) {
  const { title, kind, supported, reason, metadata } = reading
  const result = { title, kind, supported, ...(reason && { reason }), metadata, toc: reading.sections.map(tocEntry) }
  if (typeof section === 'string' && section) {
    const selected = reading.sections.find(item => item.id === section)
    if (!selected) return { ...result, reason: reason || 'unknown_section', ...(query && { hits: [], hitsPartial: false }) }
    const begin = Number.isSafeInteger(offset) ? Math.max(0, Math.min(offset, selected.blocks.length)) : 0
    const count = Number.isSafeInteger(limit) ? Math.max(1, Math.min(limit, 100)) : 24
    const blocks = []
    let sent = 0
    for (const content of selected.blocks.slice(begin, begin + count)) {
      const size = content.text.length * (content.rows ? 2 : 1)
      if (sent + size > 40000 && blocks.length) break
      blocks.push(content)
      sent += size
    }
    const next = begin + blocks.length
    result.section = { ...tocEntry(selected), blocks, offset: begin, nextOffset: next < selected.blocks.length ? next : null }
  }
  if (typeof query === 'string' && query.trim()) {
    Object.assign(result, hitsFor(reading, query.trim().slice(0, 240), section))
  }
  return result
}

function sourceJson(text) {
  let position = 0
  let line = 1
  let nodes = 0
  const number = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y
  function expect(delimiter) {
    if (text[position] !== delimiter) throw new SyntaxError('Expected JSON delimiter')
    position += 1
  }
  function space() {
    while (position < text.length) {
      const c = text[position]
      if (c === '\n') line += 1
      else if (c !== ' ' && c !== '\t') break
      position += 1
    }
  }
  function string() {
    const start = position
    expect('"')
    for (; position < text.length; position += 1) {
      const c = text[position]
      if (c === '"') {
        position += 1
        return JSON.parse(text.slice(start, position))
      }
      if (c === '\\') position += 1
      else if (c.charCodeAt(0) < 32) break
    }
    throw new SyntaxError('Unclosed JSON string')
  }
  function value(depth) {
    if (depth > 48 || ++nodes > 200000) throw new SyntaxError('JSON structure exceeds reader bounds')
    space()
    const start = line
    const c = text[position]
    if (c === '"') return { value: string(), line: start, endLine: line }
    if (c === '{' || c === '[') {
      const object = c === '{'
      const close = object ? '}' : ']'
      const children = object ? new Map() : []
      position += 1
      space()
      if (text[position] !== close) {
        for (;;) {
          let key
          if (object) {
            key = string()
            if (children.has(key)) throw new SyntaxError('Duplicate JSON field')
            space()
            expect(':')
          }
          const child = value(depth + 1)
          if (object) children.set(key, child)
          else children.push(child)
          space()
          if (text[position] === close) break
          expect(',')
          space()
        }
      }
      expect(close)
      return { children, line: start, endLine: line }
    }
    for (const [name, primitive] of [['true', true], ['false', false], ['null', null]]) {
      if (!text.startsWith(name, position)) continue
      position += name.length
      return { value: primitive, raw: name, line: start, endLine: line }
    }
    number.lastIndex = position
    const match = number.exec(text)
    if (!match) throw new SyntaxError('Invalid JSON value')
    position = number.lastIndex
    const numeric = Number(match[0])
    if (!Number.isFinite(numeric)) throw new SyntaxError('Invalid numeric range')
    return { value: numeric, raw: match[0], line: start, endLine: line }
  }
  const root = value(0)
  space()
  if (position !== text.length) throw new SyntaxError('Unexpected source after JSON')
  return root
}
const field = (node, name) => node?.children instanceof Map ? node.children.get(name) : undefined
const valueOf = (node, name) => field(node, name)?.value
const arrayOf = node => Array.isArray(node?.children) ? node.children : []
const entriesOf = node => node?.children instanceof Map ? [...node.children] : []
const isText = node => typeof node?.value === 'string' && Boolean(node.value.trim())
const groupParagraphs = node => arrayOf(field(node, 'paragraphs'))
const codePattern = /^\d{6}$/
const shortName = node => isText(node) && node.value.length <= 180 ? node.value.trim() : ''
const scalar = node => {
  if (typeof node?.value === 'string') return node.value
  if (typeof node?.value === 'number' || typeof node?.value === 'boolean') return node.raw ?? String(node.value)
  return ''
}
function visibleValue(node) {
  return arrayOf(node).length ? arrayOf(node).map(scalar).filter(Boolean).join('、') : scalar(node)
}
function reportSources(root) {
  const sources = field(root, 'sources')
  if (!Array.isArray(sources?.children)) return entriesOf(sources)
  return arrayOf(sources).map(entry => [valueOf(entry, 'id'), entry])
}

function zonedStamp(node) {
  const value = node?.value
  if (typeof value !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return NaN
  const day = value.slice(0, 10)
  const midnight = Date.parse(day + 'T00:00:00Z')
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== day) return NaN
  return Date.parse(value)
}

function dailyEnvelope(root) {
  const day = valueOf(root, 'day')
  const window = valueOf(root, 'window')
  const generated = zonedStamp(field(root, 'generated_bjt'))
  const asOf = zonedStamp(field(root, 'as_of'))
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
      !['pre', 'post'].includes(window) || !Number.isFinite(generated) ||
      !Number.isFinite(asOf) || generated < asOf) return false
  const bjt = stamp => new Date(stamp + 8 * 60 * 60 * 1000).toISOString()
  if (bjt(asOf).slice(0, 10) !== day || (valueOf(root, 'replay') !== true && bjt(generated).slice(0, 10) !== day)) return false
  const flags = ['is_reconstruction', 'replay', 'review_only', 'training_eligible']
  if (flags.some(name => field(root, name) && typeof valueOf(root, name) !== 'boolean')) return false
  const review = valueOf(root, 'replay') === true || valueOf(root, 'review_only') === true
  if (window === 'pre' && bjt(generated).slice(11, 16) >= '09:30' && !review) return false
  return !review || valueOf(root, 'training_eligible') !== true
}

const judgmentOf = node => field(node, 'judgment') ?? field(node, 'call')
function hasLegacyProse(node) {
  const paragraphs = groupParagraphs(node)
  return Boolean(paragraphs.length && paragraphs.every(isText))
}

function dailyRelationships(root, overview, groups, byCode) {
  const references = reportSources(root)
  const sourceIds = new Set()
  for (const [id, entry] of references) {
    if (typeof id !== 'string' || !id.trim() || sourceIds.has(id) || !(entry?.children instanceof Map)) return false
    sourceIds.add(id)
  }
  if (!sourceIds.size) return false
  function validSources(item, required = false) {
    const sources = field(item, 'source_ids')
    if (!sources) return !required
    const ids = arrayOf(sources).map(ref => ref.value)
    return Boolean(ids.length && new Set(ids).size === ids.length && ids.every(id => sourceIds.has(id)))
  }
  if (!validSources(overview) || groups.some(group => !validSources(group))) return false

  const byRelation = field(root, 'relations')
  if (!(byRelation?.children instanceof Map)) return false
  const expected = new Map([...byCode.keys()].map(code => [code, new Set()]))
  for (const [id, relation] of entriesOf(byRelation)) {
    const codes = arrayOf(field(relation, 'codes')).map(item => item.value)
    if (!id.trim() || codes.length < 2 || new Set(codes).size !== codes.length ||
        !codes.every(code => byCode.has(code)) || !isText(field(relation, 'trigger')) ||
        !isText(field(relation, 'confirmation') ?? field(relation, 'verification')) || !validSources(relation)) return false
    for (const code of codes) expected.get(code).add(id)
  }
  for (const [code, item] of byCode) {
    if (!['judgment', 'support', 'counter'].every(name => isText(field(item, name))) || !validSources(item, true)) return false
    const relations = field(item, 'relation_ids')
    if (!Array.isArray(relations?.children)) return false
    const ids = relations.children.map(ref => ref.value)
    const related = expected.get(code)
    if (new Set(ids).size !== ids.length || ids.length !== related.size || !ids.every(id => related.has(id))) return false
  }
  return true
}

function reportShape(root) {
  const overview = field(root, 'overview')
  const groups = arrayOf(field(root, 'groups'))
  const industry = field(root, 'by_code')
  if (!groups.length || groups.length > 100 || !(industry?.children instanceof Map) ||
      !industry.children.size || industry.children.size > 1200) return null
  const datedMember = field(root, 'day') && field(root, 'window') &&
    [overview, ...groups, ...industry.children.values()].some(item => isText(field(item, 'member_md')))
  const legacy = !datedMember && shortName(field(overview, 'title')) && hasLegacyProse(overview) &&
    groups.every(group => hasLegacyProse(group) && field(group, 'no')) &&
    [...industry.children.values()].every(row => field(row, 'code') && field(row, 'group_no'))
  const format = legacy ? 'historical' : 'daily'
  if (!legacy && (!dailyEnvelope(root) || groups.length !== 13 || industry.children.size !== 90 ||
      !(isText(overview) || isText(judgmentOf(overview))) || !dailyRelationships(root, overview, groups, industry.children))) return null

  const ordered = []
  const usedGroups = new Set()
  const usedNames = new Set()
  const usedCodes = new Set()
  for (const [index, group] of groups.entries()) {
    const declared = field(group, 'no')
    const number = declared ? declared.value : index + 1
    const name = shortName(field(group, 'name'))
    const titleField = shortName(field(group, 'title')) ? field(group, 'title') : field(group, 'name')
    const title = shortName(titleField)
    const codes = arrayOf(field(group, 'codes'))
    const nameKey = name.normalize('NFKC')
    if (!Number.isSafeInteger(number) || number < 1 || number > 999 || usedGroups.has(number) || !title || !codes.length ||
        (!legacy && (!name || usedNames.has(nameKey) || number !== index + 1 || !isText(judgmentOf(group))))) return null
    usedGroups.add(number)
    usedNames.add(nameKey)
    const rows = []
    for (const item of codes) {
      const code = item.value
      const data = industry.children.get(code)
      const declaredCode = field(data, 'code')
      const declaredGroup = field(data, 'group_no')
      if (typeof code !== 'string' || !codePattern.test(code) || usedCodes.has(code) || !shortName(field(data, 'name')) ||
          (declaredGroup && declaredGroup.value !== number) || (declaredCode && declaredCode.value !== code)) return null
      usedCodes.add(code)
      rows.push({ code, data })
    }
    ordered.push({ number, title, line: titleField.line, group, rows })
  }
  return usedCodes.size === industry.children.size ? { overview, ordered, industries: usedCodes.size, format } : null
}

const premarketFields = [
  ['call', '原判断'], ['judgment', '判断'], ['pair', '相对关系'],
  ['refs', '资料编号'], ['links', '相关组'], ['relation_ids', '关系编号'], ['source_ids', '依据编号'],
]
const groupFields = [
  ...premarketFields, ['original_call', '盘前判断'], ['next_check', '下一观察'],
  ['fri', '上期等权'], ['est', '预估等权'], ['positive', '偏强行业数'],
  ['size', '行业数量'], ['spread_pp', '相对差距'],
  ['equal_weight_pct', '实际等权涨跌幅'], ['estimated_pct', '预估涨跌幅'],
  ['advances', '上涨行业数'], ['related_group', '相关组'], ['evidence_refs', '依据编号'],
]
const marketFields = [
  ['name', '标的'], ['base', '基准'], ['prior', '前值'],
  ['point', '点位'], ['change_pct', '变动幅度'],
  ['better_than_old_if_above', '优于旧判断的阈值'],
  ['better_than_flat_if_above', '优于走平的阈值'],
]
const statisticFields = [
  ['price_error_pct', '点位平均误差'], ['flat_error_pct', '走平基准误差'], ['prior_error_pct', '旧判断误差'],
  ['advancing', '上涨行业'], ['above_open', '收于开盘以上'], ['hits', '命中'],
  ['ties', '持平'], ['pair_wins', '相对判断命中'], ['better_flat', '优于走平'],
  ['index_close', '指数收盘'], ['index_open', '指数开盘'], ['index_change', '指数涨跌幅'],
  ['index_base', '指数基线'], ['index_prior', '指数前值'], ['index_target', '指数目标'],
  ['prior_wins', '旧判断命中'], ['flips', '方向反转编号'],
]
const revisionFields = [
  ['scope', '修订范围'], ['new_observations_excluded_from_original_score', '新观察未纳入原稿评分'],
]
const updateFields = [
  ['left', '对照一'], ['right', '对照二'], ['left_base', '对照一基准'],
  ['right_base', '对照二基准'], ['condition', '触发条件'],
  ['original_pp', '原差值'], ['current_pp', '当前差值'], ['expected_pp', '预期差值'],
  ['actual_pp', '实际差值'], ['left_return', '对照一变化'], ['right_return', '对照二变化'],
  ['won', '原判断成立'], ['prior_won', '旧判断成立'], ['changed_direction', '方向变化'],
  ['friday_equivalent_pp', '周五参照差值'], ['name', '名称'], ['value', '数值'],
]
const relationFields = [
  ['kind', '关系类型'], ['codes', '关联行业'], ['groups', '关联组'],
  ['trigger', '触发'], ['confirmation', '校验'], ['alternative', '反例'],
  ['next_evidence', '下一项证据'], ['created_bjt', '形成时间'], ['status', '当前状态'],
  ['original_status', '原状态'], ['price_result', '价格结果'],
  ['score_as_premarket', '纳入盘前评分'], ['window', '时间窗'], ['refs', '编号'], ['source_ids', '来源编号'],
]
const industryFields = [
  ['judgment', '判断'], ['support', '支持'], ['counter', '反向依据'],
  ['chain', '传导'], ['verification', '验证条件'], ['next_check', '下一观察'],
  ['history_note', '历史说明'], ['cross_group', '跨组联系'],
  ['relation_ids', '关系编号'], ['source_ids', '来源编号'],
]
const fridayFields = [
  ['point', '参照点位'], ['close', '收盘'], ['open', '开盘'], ['prev', '前收'],
  ['low', '最低'], ['high', '最高'], ['change', '变动'], ['rank', '排序'],
  ['breadth', '涨跌分布'], ['amount', '金额'], ['view', '参照说明'],
  ['change_view_pct', '变化幅度'], ['low_view', '参照低'], ['high_view', '参照高'],
]
const sourcingFields = [
  ['title', '原题'], ['observation', '观察'], ['published_bjt', '发布时间'],
  ['obtained_at', '取得时间'], ['available_at', '可用时间'],
]
const historyFields = [
  ['day', '日期'], ['pct', '变化幅度'], ['change_pct', '变化幅度'], ['close', '收盘'],
  ['turnover_yi', '成交额'], ['pct_5d', '五日变化'], ['pct_30d', '三十日变化'], ['ref', '依据编号'],
]
const privateKey = /secret|token|password|cookie|credential|api.?key|endpoint|private|account|路径|权限|账号|凭据/i
const idFields = new Set(['source_ids', 'relation_ids', 'refs', 'links', 'evidence_refs', 'ref', 'id'])
function safeId(id) {
  return typeof id === 'string' && /^[a-z0-9][a-z0-9_.-]{0,63}$/i.test(id) && !privateKey.test(id)
}
function reportValue(item, name) {
  if (!idFields.has(name)) return visibleValue(item)
  const ids = Array.isArray(item?.children) ? item.children : item ? [item] : []
  return ids.map(scalar).filter(safeId).join('、')
}

function metricBlock(section, source, fields, label) {
  if (!source) return
  const rows = [['项目', '原值']]
  const rowLines = [source.line]
  for (const [name, label] of fields) {
    const item = field(source, name)
    const value = reportValue(item, name)
    if (!value) continue
    rows.push([label, value])
    rowLines.push(item.line)
  }
  if (rows.length > 1) tableBlocks(section, rows, rowLines, { label })
}
function namedProse(section, source, fields) {
  for (const [name, nameText] of fields) {
    const item = field(source, name)
    const value = reportValue(item, name)
    if (value) proseBlock(section, 'p', nameText + '　' + value, item.line, { endLine: item.endLine })
  }
}
function reportParagraphs(section, source) {
  for (const item of groupParagraphs(source)) {
    proseBlock(section, 'p', item.value, item.line, { endLine: item.endLine })
  }
}

function memberMarkdown(section, source) {
  const text = source.value.replace(/\r\n?/g, '\n')
  const lines = text.split('\n')
  const { sections } = parseText(text, null, { useCover: false })
  for (const part of sections) {
    const heading = markdownHeading(lines[part.line - 1] || '')
    if (heading) block(section, 'h', heading.title, source.line, source.endLine, { level: Math.max(3, heading.depth) })
    for (const content of part.blocks) {
      const { type, text, rows, rowLines, header, level } = content
      const table = rows && { rows, rowLines: rowLines.map(() => source.line),
        rowEndLines: rowLines.map(() => source.endLine), header }
      block(section, type, text, source.line, source.endLine, { ...table, ...(level && { level: Math.max(3, level) }) })
    }
  }
}

function dailyBody(section, source) {
  if (isText(source)) {
    memberMarkdown(section, source)
    return
  }
  const judgment = judgmentOf(source)
  const member = field(source, 'member_md')
  const paragraphs = groupParagraphs(source)
  if (isText(judgment) && !(isText(member) ? member.value.includes(judgment.value.trim())
    : paragraphs.some(item => isText(item) && item.value.includes(judgment.value.trim())))) {
    proseBlock(section, 'p', judgment.value, judgment.line, { endLine: judgment.endLine })
  }
  if (isText(member)) memberMarkdown(section, member)
  else if (paragraphs.length && paragraphs.every(isText)) reportParagraphs(section, source)
}

function reportIndustry(section, rows, replay, daily) {
  const columns = replay
    ? [['name', '行业'], ['code', '代码'], ['base', '基准'], ['target', '原目标'], ['open', '开盘'], ['close', '收盘'],
       ['return_pct', '涨跌幅'], ['price_error_pct', '价格误差'], ['judgment', '原判断']]
    : [['name', '行业'], ['code', '代码'], ['base', '基准'], ['target', '目标点位'],
       ['forecast_pct', '预计涨跌幅'], ['judgment', '判断'], ['verification', '验证条件']]
  const values = [columns.map(([, name]) => name), ...rows.map(({ code, data }) =>
    columns.map(([fieldName]) => fieldName === 'code' ? code : scalar(field(data, fieldName))))]
  tableBlocks(section, values, [section.line, ...rows.map(({ data }) => data.line)], { label: '组内行业',
    endLines: [section.line, ...rows.map(({ data }) => data.endLine)] })
  for (const { code, data: row } of rows) {
    const name = shortName(field(row, 'name'))
    block(section, 'h', name + '　' + code, field(row, 'name').line, field(row, 'name').line, { level: 3 })
    if (daily) dailyBody(section, row)
    namedProse(section, row, daily ? industryFields.filter(([fieldName]) => fieldName !== 'judgment') : industryFields)
    metricBlock(section, row, [
      ['cutoff', '数据截点'], ['due', '交付时间'], ['prior_target', '上期目标'],
      ['prior_close', '前收'], ['forecast_pct', '原预测幅度'],
      ['delta_vs_prior_pp', '与前值之差'], ['from_open_pct', '较开盘变化幅度'],
      ['flat_error_pct', '走平误差'], ['prior_error_pct', '前值误差'], ['correct_direction', '方向符合'],
    ], '核对数据')
    metricBlock(section, field(row, 'friday'), fridayFields, '前一交易日')
    metricBlock(section, field(row, 'change_pct'), ['1','3','5','10','20','60'].map(key => [key, key + ' 日']), '各周期变化')
    for (const item of arrayOf(field(row, 'context'))) namedProse(section, item, [['ref', '编号'], ['news', '事件']])
    const reference = field(row, 'reference')
    namedProse(section, reference, [['id', '证据编号'], ['subject', '证据对象'], ...sourcingFields])
    const history = [
      ...entriesOf(field(row, 'history_selected')).filter(([name]) => /^\d{4}-\d{2}-\d{2}$/.test(name)),
      ...arrayOf(field(row, 'last_three')).map(item => [valueOf(item, 'day'), item]),
    ].filter(([name]) => typeof name === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(name))
    if (history.length) {
      const table = [['日期', '变化幅度', '收盘', '成交额', '五日变化', '三十日变化', '依据编号']]
      for (const [name, details] of history) {
        const change = scalar(field(details, 'pct')) || scalar(field(details, 'change_pct'))
        table.push([name, change, ...historyFields.slice(3).map(([key]) => reportValue(field(details, key), key))])
      }
      tableBlocks(section, table, [history[0][1].line, ...history.map(([, details]) => details.line)], {
        endLines: [history[0][1].line, ...history.map(([, details]) => details.endLine)], label: '历史观察',
      })
    }
  }
}

function reportUpdates(section, list) {
  for (const entry of arrayOf(list)) {
    const subtitle = [valueOf(entry, 'left'), valueOf(entry, 'right')].filter(name => typeof name === 'string').join(' 与 ')
    if (subtitle) block(section, 'h', subtitle, entry.line, entry.line, { level: 3 })
    metricBlock(section, entry, updateFields, '对照')
  }
}

function parseReport(text, title) {
  let root
  try {
    root = sourceJson(text)
  } catch {
    return unsupported('report', title, 'invalid_report_json')
  }
  const shape = reportShape(root)
  if (!shape) return unsupported('report', title, 'unknown_report_format')
  const { overview, ordered, industries, format } = shape
  const daily = format === 'daily'
  const replay = valueOf(root, 'replay') === true
  const window = valueOf(root, 'window')
  const dailyTitle = daily ? valueOf(root, 'day') + '　A 股' + (window === 'pre' ? '盘前' : '盘后') + '研究' : ''
  const reading = document('report', title, shortName(field(root, 'title')) || shortName(field(overview, 'title')) || dailyTitle, {
    schema: reportSchema, format, groups: ordered.length, industries, replay, lineCount: text.split('\n').length,
  })
  const original = field(root, 'original')
  const reconstructed = valueOf(root, 'is_reconstruction')
  if (typeof reconstructed === 'boolean') reading.metadata.reconstructed = reconstructed
  const referenceReconstructed = valueOf(original, 'is_reconstruction')
  if (typeof referenceReconstructed === 'boolean') reading.metadata.referenceReconstructed = referenceReconstructed
  const reviewOnly = valueOf(root, 'review_only')
  if (typeof reviewOnly === 'boolean') reading.metadata.reviewOnly = reviewOnly
  const trainingEligible = valueOf(root, 'training_eligible')
  if (typeof trainingEligible === 'boolean') reading.metadata.trainingEligible = trainingEligible
  if (['pre', 'post'].includes(window)) reading.metadata.window = window
  for (const [key, metadataKey] of [['as_of','asOf'], ['generated_bjt','generatedAt'], ['day','day'], ['edition','edition']]) {
    const value = shortName(field(root, key))
    if (value) reading.metadata[metadataKey] = value
  }
  const overTitle = field(overview, 'title')
  const head = newSection(reading, shortName(overTitle) || '全市场总览', overTitle?.line ?? overview.line, { role: 'overview' })
  if (daily) dailyBody(head, overview)
  else reportParagraphs(head, overview)
  namedProse(head, overview, daily ? premarketFields.filter(([name]) => !['judgment', 'call'].includes(name)) : premarketFields)
  namedProse(head, root, [['as_of','数据截至'], ['generated_bjt','生成时间'], ['due','交付时点'],
    ['window','窗口'], ['original_generated_bjt','初稿生成'], ['edition','版本'],
    ['original_score_basis','原评分口径']])
  metricBlock(head, root, [['is_reconstruction', '报告重建'], ['replay', '回放'], ['review_only','仅供复核'], ['training_eligible','训练资格']], '使用范围')
  metricBlock(head, original, [['is_reconstruction', '引用稿重建']], '引用稿')
  metricBlock(head, field(root, 'market'), marketFields, '全市场')
  metricBlock(head, field(root, 'stats'), statisticFields, '全市场核对')
  for (const { number, title, line, group, rows } of ordered) {
    const section = newSection(reading, title, line, { role: 'group', group: number, industries: rows.length })
    if (daily) dailyBody(section, group)
    else reportParagraphs(section, group)
    metricBlock(section, group, groupFields.filter(([n]) => n !== 'pair' &&
      (!daily || (n !== 'judgment' && n !== 'call'))), '本组判断')
    const pair = field(group, 'pair')
    if (pair?.children instanceof Map) metricBlock(section, pair, updateFields, '本组对照')
    else namedProse(section, group, [['pair','本组对照']])
    reportIndustry(section, rows, replay || window === 'post', daily)
  }

  const relations = field(root, 'relations')
  const relationRecords = entriesOf(relations).filter(([id, entry]) =>
    safeId(id) && (shortName(field(entry, 'title')) || (daily && isText(field(entry, 'trigger')))))
  if (relationRecords.length) {
    const section = newSection(reading, '跨组关系', relations.line, { role: 'relations' })
    for (const [id, entry] of relationRecords) {
      const label = field(entry, 'title')
      const line = label?.line ?? entry.line
      block(section, 'h', shortName(label) ? shortName(label) + '　' + id : id, line, line, { level: 3 })
      namedProse(section, entry, [...relationFields, ['verification', '验证条件']])
    }
  }
  const marketUpdates = field(root, 'market_updates') || field(field(root, 'market'), 'updates')
  const extraPairs = field(root, 'extra_pairs')
  if (arrayOf(marketUpdates).length || arrayOf(extraPairs).length) {
    const section = newSection(reading, '市场对照与更新', marketUpdates?.line || extraPairs.line)
    reportUpdates(section, marketUpdates)
    reportUpdates(section, extraPairs)
  }
  const questions = field(root, 'open_questions')
  if (arrayOf(questions).length) {
    const section = newSection(reading, '后续待验证', questions.line, { role: 'questions' })
    for (const question of arrayOf(questions)) {
      const actual = field(question, 'question') || question
      if (isText(actual)) proseBlock(section, 'item', actual.value, actual.line, { endLine: actual.endLine })
    }
  }
  const sources = field(root, 'sources')
  const sourceRecords = reportSources(root).filter(([id, entry]) => safeId(id) && entry?.children instanceof Map)
  if (sourceRecords.length) {
    const section = newSection(reading, '资料来源', sources.line, { role: 'sources' })
    for (const [id, entry] of sourceRecords) {
      const titleField = field(entry, 'title')
      const name = shortName(titleField)
      const line = name ? titleField.line : entry.line
      block(section, 'h', name ? id + '　' + name : id, line, line, { level: 3 })
      namedProse(section, entry, sourcingFields.slice(1))
    }
  }
  const originalSources = arrayOf(field(original, 'sources')).map(entry => field(entry, 'title')).filter(isText)
  if (originalSources.length) {
    const section = newSection(reading, '原稿资料题名', originalSources[0].line, { role: 'sources' })
    for (const item of originalSources) proseBlock(section, 'item', item.value, item.line, { endLine: item.endLine })
  }
  const method = field(root, 'method')
  const gaps = field(root, 'gaps')
  const revision = field(root, 'revision')
  if (isText(method) || arrayOf(gaps).length || revision) {
    const section = newSection(reading, '口径、修订与缺项', method?.line || revision?.line || gaps.line, { role: 'notes' })
    if (isText(method)) proseBlock(section, 'p', method.value, method.line, { endLine: method.endLine })
    metricBlock(section, revision, revisionFields, '修订')
    for (const gap of arrayOf(gaps)) if (isText(gap)) proseBlock(section, 'item', gap.value, gap.line, { endLine: gap.endLine })
  }
  return reading
}
