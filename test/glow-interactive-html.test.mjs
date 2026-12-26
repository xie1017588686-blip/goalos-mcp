import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseReading } from '../src/glow/reader.mjs'
import { lessonFixture } from './data/lesson-fixture.mjs'

const page = [
  '<!doctype html><html><title>页面题名</title>',
  '<header>计时器</header><main><canvas>图像备用文字</canvas>',
  '<button onclick="throw new Error()">清空</button>',
  '<nav><a href="https://example.test/">帮助</a><button>开始 &amp; <span>暂停</span></button></nav>',
  '<button hidden>调试</button><button><span style="display:none">内部</span>记录</button>',
  '<div id="output"></div></main><footer><button>保存记录</button></footer>',
  '<dialog><button>弹窗</button></dialog><script>throw new Error("<button>脚本</button>")</script>',
].join('\n')

async function fixture(t) {
  let temp = fs.realpathSync.native(process.env.GLOWOS_MEDIA_TEST_TMP || os.tmpdir())
  const drive = path.parse(temp).root, parts = temp.slice(drive.length).split(path.sep)
  const cut = parts.findIndex(x => /^(?:应用数据|运行数据|本地缓存|待删除|node_modules|memories_v2|__pycache__|supabase)$/i.test(x))
  if (cut > 0) temp = path.join(drive, ...parts.slice(0, cut))
  const f = await lessonFixture(t, { temp })
  const file = '甲工作室/timer.html'
  const { work, generation, phase } = f.current()
  const write = text => fs.writeFileSync(path.join(f.root, file), text)
  const publish = () => f.call('publish', {
    work, generation, phase, title: '计时器', versionTitle: '测试版', type: 'software',
    assets: [{ id: 'timer', title: '计时页面', path: file, kind: 'html' }],
  })
  return { ...f, write, publish }
}

test('interactive HTML publishes and reopens as searchable static controls only', async t => {
  const f = await fixture(t)
  f.write(page)
  const { id: piece } = f.publish()
  f.reopen()
  const ref = { piece, asset: 'timer' }
  const view = f.call('portfolio', { ...ref, section: 'first', query: '暂停' })
  assert.equal(view.kind, 'html')
  assert.equal(view.metadata.format, 'static-controls')
  assert.deepEqual(view.section.blocks.map(b => b.text), ['清空', '开始 & 暂停', '记录', '保存记录'])
  assert.equal(view.hits[0].line, 4)
  assert.doesNotMatch(JSON.stringify(view), /throw|onclick|example|调试|内部|弹窗|脚本|备用文字|帮助/)
  assert.throws(() => f.call('preview', ref), /已登记的小图/)
  f.write(page.replace('清空', '重置'))
  assert.equal(f.call('portfolio', { ...ref, inspect: true }).status, 'changed')
  assert.throws(() => f.call('portfolio', { ...ref, section: 'first' }), /版本不同/)
  f.write(page)
  const restored = f.call('portfolio', { ...ref, section: 'first' })
  assert.match(restored.verification, /SHA-256/)
  assert.deepEqual(restored.section, view.section)
  assert.throws(() => f.call('preview', ref), /已登记的小图/)
})

test('ordinary HTML still excludes buttons, navigation and page furniture', () => {
  const text = page.replace('<canvas>', '<p>阅读段落</p><canvas>')
  const doc = parseReading({ kind: 'html', text })
  assert.deepEqual(doc.sections.flatMap(s => s.blocks.map(b => b.text)), ['阅读段落'])
  assert.equal(doc.metadata.format, undefined)
})

test('empty or hidden interfaces cannot substitute for readable text', async t => {
  const f = await fixture(t)
  for (const body of [
    '<script>const x = "<button>开始</button>"</script>',
    '<canvas>备用文字</canvas><button aria-label="操作"><svg><text>图</text></svg></button>',
    '<nav hidden><button>隐藏</button></nav><button aria-hidden="true">隐藏</button>',
    '<div inert><button>隐藏</button></div><button style="visibility:hidden">隐藏</button>',
    '<template><button>模板</button></template><iframe><button>备用</button></iframe>',
    '<button onclick="alert(1)"><img src="x" onerror="alert(2)"></button>',
    '<button> &nbsp; </button><!-- <button>注释</button> -->',
    '<button>未闭合',
  ]) {
    f.write('<header>站点</header><main>' + body + '</main><footer><button>返回</button></footer>')
    assert.throws(f.publish, /未能识别为可读正文/)
  }
  f.write(page + '<!-- password=EXAMPLE_ONLY -->')
  assert.throws(f.publish, /疑似私密信息/)
  f.write('<main><button>pass<span>word</span>&#61;EXAMPLE_ONLY</button></main>')
  assert.throws(f.publish, /疑似私密信息/)
  f.write(page + ' '.repeat(6 * 1024 * 1024))
  assert.throws(f.publish, /未能识别为可读正文/)
})
