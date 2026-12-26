import assert from 'node:assert/strict'
import { test } from 'node:test'
import { analyzeSpeech, guardPoint } from './legacy-speech.mjs'

const categories = input => analyzeSpeech(input).units.map(({kind}) => kind)
const point = (kind, quote, summary = quote) => ({kind, quote, summary, topic: '测试口语'})

test('retrospective examples end before the next current preference, decision or keep clause', () => {
  const input = '嗯，我之前说游戏只是举个例子，我挺喜欢这次的颜色，布局就按第二版，搜索别动。'
  const analysis = analyzeSpeech(input)
  assert.deepEqual(analysis.units.map(({kind}) => kind), ['context', 'example', 'interest', 'decision', 'keep'])
  const game = guardPoint(analysis, point('decision', '游戏只是举个例子'))
  assert.equal(game.allowed, false)
  assert.equal(game.kind, 'example')
  const layout = guardPoint(analysis, point('decision', '布局就按第二版'))
  assert.equal(layout.allowed, true)
  assert.equal(layout.needsContext, true)
  assert.equal(guardPoint(analysis, point('keep', '搜索别动')).allowed, true)
  assert.equal(guardPoint(analysis, point('decision', '我挺喜欢这次的颜色')).kind, 'interest')
})

test('delimited and undelimited speech uses original JavaScript offsets including emoji and ASR wording', () => {
  const normal = '嗯我说做得像游戏打个比方啊，我没定地图。颜色我挺喜欢的，布局就按第二版，那个标题先别换。'
  assert.deepEqual(categories(normal), ['example', 'uncertain', 'interest', 'decision', 'keep'])
  const joined = '🦉  我只是拿游戏打个比方我没定地图颜色我挺喜欢的布局就按第二版标题先别换'
  assert.deepEqual(categories(joined), ['example', 'uncertain', 'interest', 'decision', 'keep'])
  const raw = '嗯我之前说游戏只是举个例子我挺喜欢这次的颜色布局就按第二版搜索别动'
  assert.deepEqual(categories(raw), ['example', 'interest', 'decision', 'keep'])
  const analysis = analyzeSpeech(joined)
  let offset = 0
  for (const unit of analysis.units) {
    assert.ok(unit.start >= offset)
    assert.equal(joined.slice(unit.start, unit.end), unit.text)
    offset = unit.end
  }
  const quote = '布局就按第二版'
  const found = guardPoint(analysis, point('decision', quote))
  assert.deepEqual([found.start, found.end], [joined.indexOf(quote), joined.indexOf(quote) + quote.length])
})

test('scope from an aside ends when it is described as a past example', () => {
  const input = '我刚才说地图，那个只是比方啊，布局就按第二版。'
  assert.deepEqual(categories(input), ['context', 'example', 'decision'])
  const analysis = analyzeSpeech('图标就按第二版。举个例子，地图就定成绿色，这样会看得清。')
  assert.equal(analysis.units[0].kind, 'decision')
  assert.equal(guardPoint(analysis, point('decision', '地图就定成绿色')).allowed, false)
})

test('language about what a decision is and about prior software behavior is not a commitment', () => {
  const phrase = '包括哪些是我随口举的例子，哪些是我觉得还不错的想法，哪些是我已经确定要这么做的。'
  assert.deepEqual(categories(phrase), ['question', 'question', 'question'])
  assert.deepEqual(categories('然后转换成你们能用的东西'), ['context'])
  assert.deepEqual(categories('你后面做了什么，你就把什么展示给我了。'), ['context', 'context'])
  assert.deepEqual(categories('尤其是整个 UI 的一致性，这一点是值得肯定的。'), ['context', 'interest'])
  assert.deepEqual(categories('新版本我认可颜色，功能验收还没过。'), ['interest', 'uncertain'])
  assert.equal(analyzeSpeech('功能验收还没过').units[0].cautions[0], 'verification_pending')
})

test('a partial change leaves its independent decisions supported separately', () => {
  const input = '这个方案不要了其他都不动标题改成短的。搜索和地图都不变。搜索用原来的。首页就定成蓝色。'
  const analysis = analyzeSpeech(input)
  assert.deepEqual(analysis.units.map(({kind}) => kind), ['reject', 'keep', 'change', 'keep', 'keep', 'decision'])
  assert.equal(guardPoint(analysis, point('keep', '搜索和地图都不变')).allowed, true)
  assert.equal(guardPoint(analysis, point('change', '搜索和地图都不变')).allowed, false)
  assert.equal(guardPoint(analysis, point('change', '标题改成短的')).allowed, true)
  assert.equal(guardPoint(analysis, point('change', '标题改成短的。搜索和地图都不变')).allowed, false)
  assert.equal(guardPoint(analyzeSpeech('还按上次那个来'), point('decision', '还按上次那个来')).allowed, false)
  assert.equal(analyzeSpeech('还按上次那个来').units[0].needsContext, true)
  assert.deepEqual(categories('首页就定成蓝色。搜索保留。'), ['decision', 'keep'])
})

test('local ASR correction is kept verbatim, while a possible misrecognition is unresolved', () => {
  const input = '就是语音可能把三点识别成了五点，时间暂时别定。按钮改蓝，不，我说的是改成青灰，标题先别换。'
  const result = analyzeSpeech(input)
  assert.deepEqual(result.units.map(({kind}) => kind), ['uncertain', 'hold', 'uncertain', 'uncertain', 'correction', 'keep'])
  assert.ok(result.units[0].cautions.includes('possible_asr_error'))
  assert.ok(result.units[2].cautions.includes('retracted_in_turn'))
  assert.equal(guardPoint(result, point('change', '按钮改蓝')).allowed, false)
  assert.equal(guardPoint(result, point('correction', '我说的是改成青灰')).needsContext, true)
  const phrasing = '我说的是 GlowOS，不是 goal loss。'
  assert.deepEqual(categories(phrasing), ['correction'])
  assert.equal(guardPoint(analyzeSpeech(phrasing), point('correction', '我说的是 GlowOS，不是 goal loss')).allowed, true)
  assert.equal(guardPoint(analyzeSpeech(phrasing), point('correction', '我说的是 GoalOS，不是 goal loss')).allowed, false)
})

test('unambiguous assignments and read-only requests are separate conversation intents', () => {
  for (const input of ['你接着做', '这个事情你接着做', '这事你负责到底', '好，就按咱们说的继续做',
    '可以，做吧', '我想让你继续做', '我之前让另一个模型做，这次你接着往下做吧', '这事你可以接着做']) {
    const analysis = analyzeSpeech(input)
    assert.equal(analysis.intent, 'take', input)
    assert.equal(analysis.units.find(unit => unit.id === analysis.intentUnit).action, 'take', input)
  }
  for (const input of ['给我看看他做得怎么样', '你看看他做的怎么样，我没让你接手', '你负责看看这版做得怎么样？',
    '你负责给我看看这版', '我只让你看看', '帮我来验收一下，先别改原件']) {
    const analysis = analyzeSpeech(input)
    assert.equal(analysis.intent, 'review', input)
    assert.equal(analysis.units.find(unit => unit.id === analysis.intentUnit).action, 'review', input)
  }
})

test('an illustrative, quoted, hypothetical, denied or withdrawn handover cannot bind a reader', () => {
  for (const input of ['先说清楚，假如我叫你接着做，那你自然就接过来了。',
    '如果我让你接着做，那你自然就接过来了。', '他说：这事你接着做，但我没有让你接手。', '老板说你接着做',
    '请你接着做，我没有让你接手。', '我说过‘你接着做’，那只是举例。', '你接着做，不，这事我自己做。',
    '玩笑：你接着做吧。', '你还接着做吗？', '我不是让你接着做，我只是想看前一版。',
    '比如我说你接着做。然后先看看做得怎么样。', '“你接着做', '你如果接着做，会不会影响别人？',
    '举个场景，你接着做。', '我让你继续做的意思，不代表你现在接手。', '这个事情你接着做就算了。']) {
    const analysis = analyzeSpeech(input)
    assert.notEqual(analysis.intent, 'take', input)
    assert.ok(!analysis.units.some(unit => unit.action === 'take'), input)
  }
  const narrowed = analyzeSpeech('你来继续做。其实只要你看看。')
  assert.equal(narrowed.intent, 'review')
  assert.equal(guardPoint(narrowed, point('request', '你来继续做')).allowed, false)
  const both = analyzeSpeech('请你接着做，给我看看做得怎么样。')
  assert.equal(both.intent, 'take')
  const partial = analyzeSpeech('这事你接着做。地图先别做。')
  assert.equal(partial.intent, 'take')
  assert.equal(partial.units[1].kind, 'hold')
})

test('a trailing question downgrades a decision presented for agreement', () => {
  const input = '布局就按第二版，可以吗？标题先别换。'
  const analysis = analyzeSpeech(input)
  assert.deepEqual(analysis.units.map(({kind}) => kind), ['uncertain', 'question', 'keep'])
  assert.equal(analysis.intent, 'discuss')
  assert.ok(analysis.units[0].cautions.includes('pending_assent'))
  assert.equal(guardPoint(analysis, point('decision', '布局就按第二版')).allowed, false)
  assert.equal(guardPoint(analysis, point('keep', '标题先别换')).allowed, true)
})

test('a conflicting schedule and instruction to stay quiet cannot become settling evidence', () => {
  const input = '每周五推送，别打扰我。'
  const analysis = analyzeSpeech(input)
  assert.deepEqual(analysis.units.map(({kind}) => kind), ['uncertain', 'uncertain'])
  assert.ok(analysis.units.every(unit => unit.cautions.includes('notification_scope_conflict')))
  for (const quote of ['每周五推送', '别打扰我']) {
    assert.equal(guardPoint(analysis, point('decision', quote)).allowed, false)
  }
  const independent = analyzeSpeech('每周五推送统计，不用每次问我。')
  assert.equal(independent.units[0].kind, 'request')
  assert.ok(!independent.units[0].cautions.includes('notification_scope_conflict'))
})

test('guards reject cherry-picked, noncontiguous, invented, or duplicate quotes', () => {
  const analysis = analyzeSpeech('我没说地图改成红色，真正要的是看着清楚。布局就按第二版。')
  assert.equal(guardPoint(analysis, point('change', '地图改成红色')).allowed, false)
  assert.equal(guardPoint(analysis, point('decision', '布局')).reason, 'insufficient_quote')
  assert.equal(guardPoint(analysis, point('decision', '布局就按第三版')).allowed, false)
  assert.equal(guardPoint(analysis, point('keep', '布局就按第二版')).allowed, false)
  const repeated = analyzeSpeech('比如“布局就按第二版”。布局就按第二版。')
  assert.equal(guardPoint(repeated, point('decision', '布局就按第二版')).reason, 'ambiguous_quote')
  const unnamed = analyzeSpeech('布局仍然听说可以拟定为紫色。')
  assert.equal(guardPoint(unnamed, point('decision', '紫色')).allowed, false)
})

test('lower-risk points require literal evidence of the proposed class', () => {
  const yes = analyzeSpeech('最终目标是能追溯，')
  assert.equal(guardPoint(yes, point('change', '最终目标是能追溯')).allowed, false)
  const clearChoice = analyzeSpeech('首页就定成蓝色。')
  assert.equal(guardPoint(clearChoice, point('goal', '首页就定成蓝色')).allowed, false)
  assert.equal(guardPoint(analyzeSpeech('我希望能查回被否决的方案。'), point('goal', '被否决')).allowed, false)
  const goalChoice = analyzeSpeech('我的目的是继续交接就这么定。')
  const allowed = guardPoint(goalChoice, point('goal', '我的目的是继续交接就这么定'))
  assert.equal(allowed.allowed, true)
  assert.equal(allowed.kind, 'goal')
})

test('input boundaries preserve digit punctuation, reject non-text, and keep analysis transient', () => {
  const input = '价格改为 1,000.25，标题照旧。'
  const result = analyzeSpeech(input)
  assert.equal(result.units[0].text, '价格改为 1,000.25，')
  assert.equal(result.units[1].kind, 'keep')
  assert.throws(() => analyzeSpeech('啊'.repeat(20001)), /20,000/)
  assert.throws(() => analyzeSpeech({text: '布局就按第二版'}))
  assert.equal(guardPoint(result, point('decision', '')).reason, 'missing_quote')
})

test('a standalone example marker protects the complete next explanation and only that explanation', () => {
  const turns = [
    '我举个例子。首页布局改成蓝色。标题就按第二版。',
    '举例。首页布局改成蓝色。标题就按第二版。',
    '我先打个比方啊。首页布局改成蓝色。标题就按第二版。'
  ]
  for (const text of turns) {
    const analysis = analyzeSpeech(text)
    assert.deepEqual(analysis.units.map(({kind}) => kind), ['example', 'example', 'decision'], text)
    assert.equal(guardPoint(analysis, point('change', '首页布局改成蓝色')).allowed, false, text)
    assert.equal(guardPoint(analysis, point('decision', '标题就按第二版')).allowed, true, text)
  }
  for (const sample of [
    '下面这句只是样本，你接着做吧。',
    '下面这一句只是样本。你接着做吧。',
    '下面这一句话是测试样本，你接着做吧。',
    '示例：你接着做吧。',
    '我先举个例子。回到正题，你接着做吧。',
    '你接着做吧。上面这些只是示例。'
  ]) {
    const analysis = analyzeSpeech(sample)
    assert.notEqual(analysis.intent, 'take', sample)
    assert.equal(guardPoint(analysis, point('request', '你接着做吧')).allowed, false, sample)
  }
})

test('a rejected modification cannot become an affirmative change by omitting the negation', () => {
  for (const [input, partial] of [
    ['不要把首页布局改成第一版。', '首页布局改成第一版'],
    ['我不同意把字体改成红色。', '字体改成红色'],
    ['别把颜色调成蓝色', '颜色调成蓝色'],
    ['先不要把标题改短。', '标题改短'],
    ['我也不同意把搜索换成外置的。', '搜索换成外置的']
  ]) {
    const analysis = analyzeSpeech(input)
    assert.equal(analysis.units[0].kind, 'keep', input)
    assert.equal(guardPoint(analysis, point('change', partial)).allowed, false, input)
    assert.equal(guardPoint(analysis, point('keep', partial)).allowed, false, input)
    assert.equal(guardPoint(analysis, point('keep', input)).allowed, true, input)
  }
  for (const input of [
    '我不能不把颜色改成蓝色。', '我不是不同意把颜色改成蓝色。', '我也不反对字体改成红色。',
    '不是说不改字体。', '不要把首页布局，改成第一版。', '我不同意，把字体改成红色。',
    '我不知道改成蓝色是不是正确', '我其实还不确定要不要改成红色'
  ]) {
    const analysis = analyzeSpeech(input)
    assert.ok(analysis.units.some(u => u.kind === 'uncertain'), input)
    assert.ok(analysis.units.every(u => u.kind !== 'change'), input)
  }
  assert.deepEqual(categories('不要把标题改短，但是首页改成蓝色。'), ['keep', 'change'])
  assert.deepEqual(categories('别忘了把颜色调成蓝色。'), ['change'])
})

test('delegation to another conversation and testing within a review cannot take over the work', () => {
  for (const input of [
    '让另一个会话接手吧，你看完就行',
    '交给另一个模型继续做，接着做首页。',
    '我让别的会话先接手，然后你就看看。',
    '请你接着做，还是让另外一个会话接手吧，你先看。',
    '只评阅下，你来继续做这个按钮的测试',
    '你负责做这个按钮的测试，别碰原件。',
    '只审阅一下。你来负责整个工作。',
    '另一个会话继续做。你只要看看就行。'
  ]) {
    const analysis = analyzeSpeech(input)
    assert.notEqual(analysis.intent, 'take', input)
    assert.ok(analysis.units.every(u => u.action !== 'take'), input)
  }
  assert.equal(analyzeSpeech('只评阅下，你来继续做这个按钮的测试').intent, 'review')
  assert.equal(analyzeSpeech('请你接着做，另一个会话帮我看看。').intent, 'take')
  assert.equal(analyzeSpeech('本来我想让另一个会话接手，但是这次你来接手。').intent, 'take')
  assert.equal(analyzeSpeech('只评阅下，我改主意了，你来接手整个项目。').intent, 'take')
})

test('voice handover recognizes brief local expressions without taking a retrospective, revoked or review turn',()=>{
  for(const q of ['哎你接着弄这个。','我把这事交给你了。','那个，后面你往下做。','你就继续啊','你来弄吧。','那就你接着做','那后面你把它做完。','我刚才说的那份文稿，这件事你就接着弄吧。']){
    assert.equal(analyzeSpeech(q).intent,'take',q)
  }
  for(const q of ['嗯，你往下做吗？','我把这事交给你了以后呢？','我没说要你接着弄。','他说你接着弄啊。','假设你往下做。','我前面说过那句话，你接着做。','你接着做我只是随口说说','你接着做，我只是随口说说。','你来弄吧，还是算了，我自己来。','你先看看他到底改了什么。','你接着看看。','你负责的工作我挺满意的。','上次我说你接着做的话就够了。','我把这件事交给你的时候他已做好。','你接着做的那一部分还不错。','你接着做，等等，别接手了。','我只是想让你看一下。','我刚才说的那个例子，你接着弄吧。']){
    assert.notEqual(analyzeSpeech(q).intent,'take',q)
  }
})

test('an unpunctuated named job is checked against the work that was actually opened',()=>{
  const workTitle='《晚风周刊》样稿'
  for(const text of ['那个晚风周刊你继续往下做吧。','晚风周刊的事你接着弄。','这份晚风周刊的事你接手吧。'])
    assert.equal(analyzeSpeech(text,{workTitle}).intent,'take',text)
  for(const text of ['对方让我转告，晚风周刊你接着做吧。','他说晚风周刊你继续。','他让我说，晚风周刊你接着做。','晚风画册你接着做。','假设那个晚风周刊的事你接着做。','晚风周刊你接手吗？','举个例子，晚风周刊你继续。','晚风周刊你继续。刚才那句作废。'])
    assert.notEqual(analyzeSpeech(text,{workTitle}).intent,'take',text)
})

test('discourse particles preserve exact source, while asking about phrasing is not handover',()=>{
  for(const text of ['这事啊你接着做','这件事呀你接着做吧','哦，这个活儿呢你继续吧','这块你啊就接着弄就行','诶这个啊你来负责','你啊继续弄吧。']){
    const a=analyzeSpeech(text)
    assert.equal(a.intent,'take',text)
    for(const u of a.units)assert.equal(text.slice(u.start,u.end),u.text)
  }
  for(const text of ['我就是想知道，你接着做是什么意思。','你接着做是啥意思','这事啊你接着做这句话怎么理解','你负责指的是什么','你接手是不是要跟别人交代。','你先帮我瞅瞅就行。','人家让我说这件事呀你接着做吧','你负责的东西挺好。'])
    assert.notEqual(analyzeSpeech(text).intent,'take',text)
})
