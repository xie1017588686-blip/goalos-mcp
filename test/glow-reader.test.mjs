import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseReading, readSection } from '../src/glow/reader.mjs'

test('chapter finder separates an appendix from the novel and counts CRLF source lines', () => {
  const source = [
    '# 合成小说　第二卷', '', '## 第六十六章　长街', '', '纸船沿着桥墩过去。', '',
    '第一句。', '巴掌大的河图留在纸上。', '', '## 第６７章：纸笺', '',
    '> 这是书中引用。', '', '~~~md', '## 第三百零一章　这是代码里的样例', '~~~', '',
    '## 批末交稿附记', '', '### 逐章考据', '#### 第67章《查证标题》', '', '考据原话。',
  ].join('\r\n')
  const reading = parseReading({ kind: 'text', text: '\uFEFF' + source })
  assert.equal(reading.title, '合成小说　第二卷')
  assert.equal(reading.metadata.chapters, 2)
  assert.deepEqual(readSection(reading).toc.map(({ role, chapter, line }) => [role, chapter, line]),
    [['chapter', 66, 3], ['chapter', 67, 10], ['appendix', undefined, 18]])
  const first = readSection(reading, { section: 's1', limit: 1 }).section
  assert.equal(first.blocks[0].text, '纸船沿着桥墩过去。')
  assert.equal(first.blocks[0].line, 5)
  assert.equal(first.nextOffset, 1)
  const second = readSection(reading, { section: 's1', offset: first.nextOffset }).section
  assert.equal(second.blocks[0].text, '第一句。\n巴掌大的河图留在纸上。')
  assert.equal(second.blocks[0].endLine, 8)
  assert.equal(second.nextOffset, null)
  assert.equal(readSection(reading, { query: '巴掌大的 河图，留' }).hits[0].line, 8)
  assert.equal(readSection(reading, { section: 's2' }).section.blocks[1].type, 'pre')
  assert.equal(readSection(reading, { query: '考据原话' }).hits[0].section, 's3')
  assert.equal(readSection(reading, { section: 's123' }).reason, 'unknown_section')
})

test('plain chapter headings and long block pages preserve source letters', () => {
  const long = '甲'.repeat(10000) + '🌉' + '乙'.repeat(20000)
  const text = '序语\n\n第一百零二章　远岸\n\n' + long + '\n\n后一段。'
  const reading = parseReading({ text, kind: 'text' })
  const { toc } = readSection(reading)
  assert.deepEqual(toc.map(({ role, chapter, line }) => [role, chapter, line]),
    [['section', undefined, 1], ['chapter', 102, 3]])
  const pages = []
  let page = readSection(reading, { section: 's2', limit: 1 }).section
  while (page) {
    pages.push(...page.blocks)
    page = page.nextOffset === null ? null : readSection(reading, { section: 's2', offset: page.nextOffset, limit: 1 }).section
  }
  assert.equal(pages.map(block => block.text).join(''), long + '后一段。')
  assert.equal(pages[1].line, 5)
  assert.equal(pages[1].column, 10001)
  assert.equal(pages[1].text.startsWith('🌉'), true)
})

const withheld = 'MUST_NOT_APPEAR_419'
function makeReport({ replay = false } = {}) {
  const root = {
    replay, review_only: replay, edition: '样本文本', as_of: '2026-01-02T16:00:00+08:00',
    overview: { title: replay ? '样本盘后复核' : '样本盘前分析', paragraphs: ['讲得最早的段落，包含原始判断。'] },
    groups: [],
    by_code: {},
    relations: { VISIBLE: { title: '合成联系', trigger: '明确的虚构条件', path: withheld } },
    sources: { S1: { title: '虚构文献', published_bjt: '2026-01-02 06:00', url: 'https://example.test/' + withheld } },
    gaps: ['此处尚未有样本。'], method: '只为测试读取格式。', private_note: withheld,
  }
  let industry = 1
  for (let group = 1; group <= 13; group += 1) {
    const entry = { no: group, title: '组样本 ' + group, paragraphs: ['组正文 ' + group + '，恰好提到渡口。'], codes: [] }
    for (let index = 0; index < (group === 13 ? 6 : 7); index += 1) {
      const code = String(810000 + industry)
      entry.codes.push(code)
      root.by_code[code] = {
        code, name: '合成行业' + industry, group_no: group, base: 19, target: 21,
        support: '最晚取证 ' + industry,
        ...(replay && { open: 21, close: 23, return_pct: 3.25 }),
        reference: { id: 'TEST', source: withheld, obtained_at: '2026-01-02T18:21:20+08:00' },
        extra: { password: withheld },
      }
      industry += 1
    }
    root.groups.push(entry)
  }
  return root
}

test('recognized reports preserve 13 groups, 90 entries, and original field coordinates', () => {
  for (const replay of [false,true]) {
    const text = JSON.stringify(makeReport({replay}), null, 2)
    const reading = parseReading({ text, kind: 'report' })
    assert.equal(reading.supported, true)
    assert.equal(reading.metadata.groups, 13)
    assert.equal(reading.metadata.industries, 90)
    assert.equal(reading.metadata.replay, replay)
    const toc = readSection(reading).toc
    const groups = toc.filter(({ role }) => role === 'group')
    assert.equal(groups.length, 13)
    assert.equal(groups.reduce((sum, group) => sum + group.industries, 0), 90)
    const line = text.split('\n').findIndex(value => value.includes('组正文 1，')) + 1
    const { section } = readSection(reading, { section: groups[0].id })
    assert.equal(section.blocks[0].text, '组正文 1，恰好提到渡口。')
    assert.equal(section.blocks[0].line, line)
    const table = section.blocks.find(value => value.type === 'table' && value.label === '组内行业')
    assert.equal(table.rows.length, 8)
    assert.equal(table.rowLines[1], text.split('\n').findIndex(value => value.includes('"810001": {')) + 1)
    const hit = readSection(reading, { query: '最晚取证 90' }).hits[0]
    assert.equal(hit.section, groups.at(-1).id)
    assert.equal(hit.line, text.split('\n').findIndex(value => value.includes('最晚取证 90')) + 1)
    assert(readSection(reading, { section: hit.section, offset: hit.offset }).section.blocks[0].text.includes('最晚取证 90'))
    assert(!JSON.stringify(reading).includes(withheld))
    assert(reading.sections.every(sec => sec.blocks.every(block => block.endLine >= block.line)))
  }
})

test('arbitrary JSON and reports with mismatched membership fail without a raw fallback', () => {
  const input = makeReport()
  input.by_code['810001'].group_no = 13
  for (const text of [JSON.stringify({ password: withheld }), JSON.stringify(input), '{"password":"' + withheld + '"']) {
    const reading = parseReading({ text, kind: 'report' })
    assert.equal(reading.supported, false)
    assert.deepEqual(readSection(reading).toc, [])
    assert(!JSON.stringify(reading).includes(withheld))
  }
  const duplicate = JSON.stringify(makeReport()).replace('"overview":', '"overview":{},"overview":')
  assert.equal(parseReading({ text: duplicate, kind: 'report' }).reason, 'invalid_report_json')
})

test('HTML extracts visible content and positions while discarding executable and hidden sections', () => {
  const input = [
    '<!DOCTYPE html><head><title>私密标题不参与</title><style>' + withheld + '</style></head>',
    '<body><nav><a href="https://example.test/' + withheld + '">旧导航</a></nav>',
    '<main><section id="g0">',
    '<h1>合成阅读页</h1>',
    '<p>原段落 <strong>A&amp;B</strong><br>&#x4E94;点。</p>',
    '<script>const ignored="<div>' + withheld + '</div>"</script>',
    '<template><p>' + withheld + '</p></template>',
    '<div hidden><div>' + withheld + '</div></div><div aria-hidden="true">' + withheld + '</div>',
    '<p style="display:none;">' + withheld + '</p>',
    '<iframe src="https://example.test/' + withheld + '"><p>' + withheld + '</p></iframe>',
    '<svg><foreignObject><p>' + withheld + '</p></foreignObject></svg>',
    '<img src="https://example.test/' + withheld + '" onerror="' + withheld + '"><!-- ' + withheld + ' -->',
    '</section><section id="g1"><h2>合成板块</h2>',
    '<p>安全正文 &lt;凡例&gt;</p>',
    '<table><thead><tr><th>项目</th><th>数字</th></tr></thead>',
    '<tbody><tr><td>假行业</td><td>1.25</td></tr></tbody></table>',
    '</section></main><aside>' + withheld + '</aside></body>',
  ].join('\n')
  const reading = parseReading({ text: input, kind: 'html' })
  const toc = readSection(reading).toc
  assert.equal(reading.title, '合成阅读页')
  assert.equal(reading.metadata.groups, 1)
  assert.equal(reading.metadata.industries, 1)
  assert.deepEqual(toc.map(({ role, line }) => [role, line]), [['overview',4],['group',13]])
  assert.equal(readSection(reading, { section: toc[0].id }).section.blocks[0].text, '原段落 A&B\n五点。')
  const table = readSection(reading, { section: toc[1].id }).section.blocks[1]
  assert.deepEqual(table.rows, [['项目','数字'],['假行业','1.25']])
  assert.deepEqual(table.rowLines, [15,16])
  assert.equal(readSection(reading, { query: '假行业' }).hits[0].line, 16)
  assert(!JSON.stringify(reading).includes(withheld))
  assert(!JSON.stringify(reading).includes('旧导航'))
})

test('long HTML tables have stable row addresses while paginating', () => {
  const source = '<section><h2>大表</h2>\n<table><tr><th>序号</th><th>原句</th></tr>\n' +
    Array.from({length: 75}, (_, i) => '<tr><td>' + i + '</td><td>合成第' + i + '行</td></tr>').join('\n') +
    '\n</table></section>'
  const parsed = parseReading({ text: source, kind: 'html' })
  const { section } = readSection(parsed, { section: 's1', offset: 2, limit: 1 })
  assert.equal(section.blocks[0].rows.length, 16)
  assert.equal(section.blocks[0].rowLines.at(-1), 77)
  assert.equal(section.nextOffset, null)
  const hit = readSection(parsed, { query: '合成第74行' }).hits[0]
  assert.equal(hit.offset, 2)
  assert.equal(hit.row, 15)
  assert.equal(hit.line, 77)
})

test('plain tables and literal escaped cells retain their row lines', () => {
  const source = '# 样本\n\n| 西侧 | 东侧 |\n| ---- | ---- |\n| A\\|B | 字样 |\n'
  const parsed = parseReading({ text: source })
  const table = readSection(parsed, { section:'s1' }).section.blocks[0]
  assert.deepEqual(table.rows, [['西侧','东侧'],['A|B','字样']])
  assert.equal(readSection(parsed, { query:'ＡＢ' }).hits[0].line, 5)
})

test('report and cited reference reconstruction flags are distinct and do not expose the source path', () => {
  for (const [self, reference] of [[false, true], [true, false], [undefined, true]]) {
    const raw = makeReport()
    raw.is_reconstruction = self
    raw.original = { file: 'E:/private/' + withheld, is_reconstruction: reference }
    const reading = parseReading({ text: JSON.stringify(raw), kind: 'report' })
    assert.equal(reading.metadata.reconstructed, self)
    assert.equal(reading.metadata.referenceReconstructed, reference)
    assert(!JSON.stringify(reading).includes(withheld))
  }
})

function makeDaily({ stringOverview = false, window = 'pre' } = {}) {
  const previous = makeReport()
  const report = {
    day: '2026-01-02', window, title: '合成日报题名',
    as_of: window === 'pre' ? '2026-01-02T07:20:00+08:00' : '2026-01-02T18:00:00+08:00',
    generated_bjt: window === 'pre' ? '2026-01-02T07:40:00+08:00' : '2026-01-02T18:10:00+08:00',
    review_only: false, replay: false, training_eligible: true,
    overview: stringOverview ? '全市场判断原文，观察两个边界。' : {
      judgment: '总体判断另写在原句。',
      member_md: '## 两种边界\n\n先核对第一项。\n\n> 这是原文的引语。',
      source_ids: ['visible'],
    },
    sources: [
      { id: 'visible', path: 'E:/private/' + withheld, published_bjt: '2026-01-02T07:00:00+08:00',
        obtained_at: '2026-01-02T07:05:00+08:00' },
    ], relations: { pairA: {codes: ['810001', '810002'], trigger: '样本途径', verification: '两项都完成。' } },
    groups: [], by_code: {},
  }
  report.groups = previous.groups.map(({ title, codes }, index) => ({
    name: title, codes, judgment: '仅有第' + (index + 1) + '组的判断。',
    member_md: '## 组内原题 ' + (index + 1) + '\n\n这一段保留组员原话。',
  }))
  for (const [index, [code, row]] of Object.entries(previous.by_code).entries()) {
    report.by_code[code] = {
      name: row.name, judgment: '第 ' + (index + 1) + ' 行的判断。',
      support: '独立的组内依据。', counter: '相反的组内依据。',
      source_ids: ['visible'], relation_ids: index < 2 ? ['pairA'] : [],
      ...(index === 0 ? {member_md: '## 行业原题\n\n这是唯一的行业段落。'} : {}),
    }
  }
  return report
}

test('daily JSON recognizes both overview forms, optional ids, and member text at source JSON lines', () => {
  for (const stringOverview of [false, true]) {
    const raw = makeDaily({ stringOverview })
    const text = JSON.stringify(raw, null, 2)
    const reading = parseReading({ text, kind: 'report' })
    assert.equal(reading.title, raw.title)
    assert.equal(reading.metadata.format, 'daily')
    assert.equal(reading.metadata.window, 'pre')
    assert.equal(reading.metadata.asOf, raw.as_of)
    assert.equal(reading.metadata.generatedAt, raw.generated_bjt)
    assert.equal(reading.metadata.trainingEligible, true)
    assert.equal(reading.metadata.reviewOnly, false)
    assert.equal(reading.metadata.replay, false)
    assert.equal(reading.metadata.groups, 13)
    assert.equal(reading.metadata.industries, 90)
    const { toc } = readSection(reading)
    const parts = toc.filter(({ role }) => role === 'group')
    assert.deepEqual(parts.map(({ group }) => group), Array.from({length:13}, (_, index) => index + 1))
    const over = readSection(reading, { section: toc[0].id }).section
    if (stringOverview) {
      assert.equal(over.blocks[0].text, raw.overview)
      assert.equal(over.blocks[0].line, text.split('\n').findIndex(line => line.includes('"overview"')) + 1)
    } else {
      assert.equal(over.blocks[0].text, raw.overview.judgment)
      assert.deepEqual(over.blocks.slice(1, 4).map(item => item.type), ['h', 'p', 'quote'])
      const line = text.split('\n').findIndex(line => line.includes('两种边界')) + 1
      assert(over.blocks.slice(1, 4).every(block => block.line === line && block.endLine === line))
    }
    const first = readSection(reading, { section: parts[0].id }).section
    assert.equal(first.blocks.find(item => item.label === '组内行业').rows[1][1], '810001')
    assert.notEqual(first.blocks.filter(item => item.type === 'h').findIndex(item => item.text.endsWith('810001')), -1)
    const hit = readSection(reading, { query: '唯一的行业段落' }).hits[0]
    assert.equal(hit.line, text.split('\n').findIndex(line => line.includes('唯一的行业段落')) + 1)
    assert.equal(hit.section, parts[0].id)
    assert(!JSON.stringify(reading).includes(withheld))
  }
})

test('daily report flags preserve the distinction between a late review copy and replay', () => {
  const replay = makeDaily({ window: 'post' })
  replay.replay = true
  replay.review_only = false
  replay.training_eligible = false
  replay.generated_bjt = '2026-01-03T08:00:00+08:00'
  const first = parseReading({ text: JSON.stringify(replay), kind: 'report' })
  assert(first.supported && first.metadata.replay)
  assert.equal(first.metadata.reviewOnly, false)
  assert.equal(first.metadata.trainingEligible, false)
  const late = makeDaily()
  late.generated_bjt = '2026-01-02T10:00:00+08:00'
  late.review_only = true
  late.training_eligible = false
  const second = parseReading({ text: JSON.stringify(late), kind: 'report' })
  assert(second.supported)
  assert.equal(second.metadata.reviewOnly, true)
  assert.equal(second.metadata.replay, false)
})

test('daily member text takes precedence when compatibility fields are also present', () => {
  const daily = makeDaily()
  daily.overview.title = '新旧字段并存'
  daily.overview.paragraphs = ['早期稿件例句。']
  daily.groups.forEach((group, index) => {
    group.no = index + 1
    group.paragraphs = ['兼容旧客户端的一句。']
    for (const code of group.codes) Object.assign(daily.by_code[code], { code, group_no: group.no })
  })
  const reading = parseReading({ text: JSON.stringify(daily), kind: 'report' })
  assert.equal(reading.metadata.format, 'daily')
  const page = readSection(reading, { section: reading.sections[0].id })
  assert(page.section.blocks.some(block => block.text.includes('先核对第一项')))
  assert(!page.section.blocks.some(block => block.text.includes('早期稿件例句')))
})

test('daily data fails closed on grouping, provenance references, or contradictory declared metadata', () => {
  for (const corrupt of [
    raw => raw.by_code['810001'].group_no = 2,
    raw => raw.by_code['810001'].code = '810099',
    raw => raw.groups[2].no = 9,
    raw => raw.groups[0].codes.push(raw.groups[1].codes[0]),
    raw => raw.groups[0].name = raw.groups[1].name,
    raw => delete raw.by_code['810001'],
    raw => raw.by_code['810001'].source_ids = ['unknown'],
    raw => raw.by_code['810001'].relation_ids = [],
    raw => raw.generated_bjt = '2026-01-02T06:00:00+08:00',
    raw => raw.generated_bjt = '2026-01-02T08:00:00',
    raw => raw.generated_bjt = '2026-01-02T10:00:00+08:00',
    raw => raw.review_only = 'false',
    raw => raw.replay = true,
  ]) {
    const raw = makeDaily()
    corrupt(raw)
    const result = parseReading({ text: JSON.stringify(raw), kind: 'report' })
    assert.equal(result.supported, false, corrupt.toString())
    assert.deepEqual(result.sections, [], corrupt.toString())
  }
})

test('published daily-style HTML groups industries under the 14 main articles', () => {
  const html = ['<main><h1>合成双窗阅读版</h1>']
  const daily = makeDaily()
  html.push('<article id="r0"><h2>总览</h2><p>总览原句。</p></article>')
  for (const [index, group] of daily.groups.entries()) {
    html.push('<article id="r' + (index + 1) + '"><h2>' + group.name + '</h2><p>保留组原文。</p><details>')
    for (const code of group.codes) {
      html.push('<section><h3>' + daily.by_code[code].name + '　<small>' + code +
        '</small></h3><p>留下第 ' + code + ' 行。</p></section>')
    }
    html.push('</details></article>')
  }
  html.push('</main>')
  const report = parseReading({ text: html.join('\n'), kind: 'html' })
  assert.equal(report.metadata.format, 'daily')
  assert.equal(report.metadata.groups, 13)
  assert.equal(report.metadata.industries, 90)
  assert.equal(report.sections.filter(section => section.role === 'overview').length, 1)
  assert.equal(report.sections.filter(section => section.role === 'group').length, 13)
  assert.equal(report.sections.filter(section => section.role === 'section').length, 1)
  const hit = readSection(report, { query: '留下第 810090 行' }).hits[0]
  const section = readSection(report, { section: hit.section }).section
  assert.equal(section.group, 13)
  assert.equal(hit.line, html.findIndex(line => line.includes('留下第 810090 行')) + 1)
})
