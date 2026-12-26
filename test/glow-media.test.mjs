import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import { once } from 'node:events'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { Worker } from 'node:worker_threads'
import { openMedia, pipeMedia, primeMedia } from '../src/glow/media.mjs'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aEdUAAAAASUVORK5CYII=', 'base64')
const pdf = Buffer.from('%PDF-1.7\npreview fixture\n%%EOF\n')
const typeBox = Buffer.from('000000186674797069736f6d0000020069736f6d6d703432', 'hex')
const webm = Buffer.from('1a45dfa3874282847765626d', 'hex')
const mp3 = Buffer.from('fffb906400000000', 'hex')
const wav = Buffer.from('524946461400000057415645666d7420080000000100010000000000', 'hex')
const webp = Buffer.from('524946461000000057454250565038580400000000000000', 'hex')
const gif = Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00', 'latin1')

function glb(extra = {}) {
  const json = JSON.stringify({ asset: { version: '2.0' }, ...extra })
  const body = Buffer.from(json.padEnd(Math.ceil(json.length / 4) * 4))
  const head = Buffer.alloc(20)
  head.write('glTF', 0)
  head.writeUInt32LE(2, 4)
  head.writeUInt32LE(20 + body.length, 8)
  head.writeUInt32LE(body.length, 12)
  head.write('JSON', 16)
  return Buffer.concat([head, body])
}

function fixture(t) {
  let base = fs.realpathSync.native(process.env.GLOWOS_MEDIA_TEST_TMP || os.tmpdir())
  // Some desktop hosts put TEMP inside an application-data directory. Place
  // the synthetic library outside that boundary so this does not grant access
  // to genuine application data simply to run a positive fixture.
  if (!process.env.GLOWOS_MEDIA_TEST_TMP) {
    const root = path.parse(base).root
    const parts = base.slice(root.length).split(path.sep)
    const privatePart = parts.findIndex(part => /^(?:应用数据|运行数据|本地缓存|待删除|node_modules|memories_v2|__pycache__|supabase)$/i.test(part))
    if (privatePart >= 0) base = path.join(root, ...parts.slice(0, privatePart))
  }
  const root = fs.mkdtempSync(path.join(base, 'glow-media-'))
  const library = path.join(root, '作品 试阅')
  fs.mkdirSync(library)
  t.after(() => {
    if (path.dirname(fs.realpathSync.native(root)) === base && path.basename(root).startsWith('glow-media-')) {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
  const write = (name, bytes) => {
    const file = path.join(library, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, bytes)
    return file
  }
  return { root, library, write }
}

test('known formats open a single readonly descriptor and verify the requested byte digest', t => {
  const f = fixture(t)
  const files = [
    ['作品初稿/日本語.png', 'image', 'image/png', png],
    ['p.jpeg', 'image', 'image/jpeg', Buffer.from('ffd8ffe00010ffd9', 'hex')],
    ['p.webp', 'image', 'image/webp', webp],
    ['p.gif', 'image', 'image/gif', gif],
    ['v.mp4', 'video', 'video/mp4', typeBox],
    ['v.webm', 'video', 'video/webm', webm],
    ['a.wav', 'audio', 'audio/wav', wav],
    ['a.m4a', 'audio', 'audio/mp4', typeBox],
    ['a.mp3', 'audio', 'audio/mpeg', mp3],
    ['d.pdf', 'document', 'application/pdf', pdf],
    ['model.glb', 'model', 'model/gltf-binary', glb()],
    ['本期.md', 'text', 'text/plain; charset=utf-8', Buffer.from('正常 UTF-8')],
    ['剧本｜内容.md', 'report', 'text/plain; charset=utf-8', Buffer.from('正常 UTF-8')],
    ['作品正文.json', 'report', 'application/json; charset=utf-8', Buffer.from('{"正文":"本期"}')],
    ['原始.html', 'html', 'text/plain; charset=utf-8', Buffer.from('<script>alert(1)</script>')],
  ]
  for (const [filename, kind, mime, bytes] of files) {
    f.write(filename, bytes)
    const media = openMedia(f.library, filename, { kind, hash: true })
    try {
      assert.equal(media.mime, mime)
      assert.equal(media.size, bytes.length)
      assert.equal(media.sha256, createHash('sha256').update(bytes).digest('hex'))
      assert.deepEqual(fs.readFileSync(media.fd), bytes)
    } finally { media.close() }
    media.close()
    assert.throws(() => fs.fstatSync(media.fd), { code: 'EBADF' })
  }
})

test('blocks concealed, extraneous, linked and misleading media and denies stale etags', t => {
  const f = fixture(t)
  const selected = f.write('登记.png', png)
  const external = path.join(f.root, 'outside')
  fs.mkdirSync(external)
  fs.writeFileSync(path.join(external, '作品.png'), png)
  fs.symlinkSync(external, path.join(f.library, 'link'), process.platform === 'win32' ? 'junction' : 'dir')
  fs.symlinkSync(f.library, path.join(f.root, 'root-alias'), process.platform === 'win32' ? 'junction' : 'dir')
  const old = openMedia(f.library, '登记.png')
  old.close()
  assert.equal(openMedia(f.library, '登记.png', { expect: old.etag }).close(), undefined)
  assert.throws(() => openMedia(f.library, '登记.png', { kind: 'video' }), { status: 409 })
  fs.writeFileSync(selected, Buffer.concat([png, Buffer.from([7])]))
  assert.throws(() => openMedia(f.library, '登记.png', { expect: old.etag }), { status: 409 })
  const reissued = openMedia(f.library, '登记.png')
  reissued.close()
  const identical = fs.readFileSync(selected)
  fs.renameSync(selected, path.join(f.library, '登记旧版.png'))
  fs.writeFileSync(selected, identical)
  assert.throws(() => openMedia(f.library, '登记.png', { expect: reissued.etag }), { status: 409 })
  fs.linkSync(selected, path.join(f.library, 'hard.png'))
  assert.throws(() => openMedia(f.library, 'hard.png'), { status: 403 })
  assert.throws(() => openMedia(path.join(f.root, 'root-alias'), '登记.png'), { status: 403 })
  for (const candidate of [
    '../outside/作品.png', 'a/../登记.png', 'a\\登记.png', 'a//登记.png', '%2e%2e/登记.png', 'a\0.png',
    '/登记.png', 'https://example.invalid/a.png', 'C:/登记.png', 'file:///a.png', '//remote/a.png',
    '.hidden/登记.png', '好/运行数据/登记.png', '资料/应用数据/登记.png', 'cookies.md',
    'PROJECT~1/demo.png', 'nul.png', '资料/令牌.txt', '私钥-hidden.html', '文件.png:stream',
    '秘密/credentials.png', '坐标.png.',
  ]) assert.throws(() => openMedia(f.library, candidate), { status: 403 }, candidate)
  for (const [name, contents, status] of [
    ['link/作品.png', null, 403],
    ['bad.svg', '<svg/>', 415],
    ['not-a-png.png', '<html><script>alert(1)</script></html>', 415],
    ['binary.txt', Buffer.from([0xc0, 0x80]), 415],
    ['outside.glb', glb({ buffers: [{ uri: 'https://example.invalid/data.bin' }] }), 415],
    ['external.glb', glb({ images: [{ uri: '../texture.png' }] }), 415],
    ['container.webm', Buffer.from('1a45dfa38b4282886d6174726f736b61', 'hex'), 415],
    ['nothing.pdf', null, 404],
  ]) {
    if (contents !== null) f.write(name, contents)
    assert.throws(() => openMedia(f.library, name), { status }, name)
  }
  for (const [name, contents, status] of [
    ['config.json', '{}', 403],
    ['glow.json', '{}', 403],
    ['broken.json', '{oops', 415],
    ['scalar.json', '1234', 415],
  ]) {
    f.write(name, contents)
    assert.throws(() => openMedia(f.library, name, { kind: 'report' }), { status }, name)
  }
  if (process.platform === 'win32') {
    const hidden = f.write('Windows-hidden.png', png)
    const tool = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'attrib.exe')
    const set = spawnSync(tool, ['+h', hidden], { windowsHide: true })
    assert.equal(set.status, 0, String(set.stderr))
    try { assert.throws(() => openMedia(f.library, 'Windows-hidden.png'), { status: 403 }) }
    finally { spawnSync(tool, ['-h', hidden], { windowsHide: true }) }
  }
})

test('batch preflight spans directories and invalidates warmed Windows attributes', t => {
  const f = fixture(t)
  const names = ['一级/a.png', '一级/二级/b.png', '另一路径/c.png', '另一路径/伪装.png']
  for (const name of names.slice(0, 3)) f.write(name, png)
  f.write(names[3], '<html>not an image</html>')
  const deniedName = '../escape.png'
  const batch = primeMedia(f.library, [...names, names[1], deniedName])
  assert.equal(batch.checked, names.length)
  assert.deepEqual(batch.failures.map(({ relative, status }) => ({ relative, status })),
    [{ relative: deniedName, status: 403 }])
  for (const name of names.slice(0, 3)) openMedia(f.library, name).close()
  assert.throws(() => openMedia(f.library, names[3]), { status: 415 })

  if (process.platform === 'win32') {
    const tool = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'attrib.exe')
    const file = path.join(f.library, names[0])
    const folder = path.join(f.library, '另一路径')
    for (const [target, name] of [[file, names[0]], [folder, names[2]]]) {
      const before = fs.statSync(target, { bigint: true })
      const set = flag => spawnSync(tool, [flag, target], { windowsHide: true })
      assert.equal(set('+h').status, 0)
      try {
        const after = fs.statSync(target, { bigint: true })
        assert.equal(after.ino, before.ino)
        assert.notEqual(after.ctimeNs, before.ctimeNs)
        assert.throws(() => openMedia(f.library, name), { status: 403 })
        assert.equal(primeMedia(f.library, [name]).failures[0]?.status, 403)
      } finally { assert.equal(set('-h').status, 0) }
      openMedia(f.library, name).close()
    }
  }
})

test('parallel sibling writes leave an unchanged original readable', async t => {
  const f = fixture(t)
  const relative = 'p.png'
  f.write(relative, png)
  assert.equal(primeMedia(f.library, [relative]).checked, 1)
  const memory = new SharedArrayBuffer(8)
  const counters = new Int32Array(memory)
  const worker = new Worker(`
    const fs = require('node:fs')
    const path = require('node:path')
    const { workerData } = require('node:worker_threads')
    const counters = new Int32Array(workerData.memory)
    const files = workerData.dirs.map(dir => path.join(dir, '.parallel-sibling'))
    while (!Atomics.load(counters, 1)) {
      for (const file of files) {
        fs.writeFileSync(file, 'fixture')
        fs.unlinkSync(file)
      }
      Atomics.add(counters, 0, 1)
      Atomics.notify(counters, 0)
      Atomics.wait(counters, 1, 0, 5)
    }
  `, { eval: true, workerData: { memory, dirs: [f.root, f.library] } })
  const exited = once(worker, 'exit')
  try {
    assert.notEqual(Atomics.wait(counters, 0, 0, 3000), 'timed-out')
    const initial = Atomics.load(counters, 0)
    assert.equal(primeMedia(f.library, [relative]).checked, 1)
    for (let i = 0; i < 3; i++) {
      const media = openMedia(f.library, relative, { hash: true })
      try { assert.equal(media.sha256, createHash('sha256').update(png).digest('hex')) }
      finally { media.close() }
      const writes = Atomics.load(counters, 0)
      assert.notEqual(Atomics.wait(counters, 0, writes, 3000), 'timed-out')
    }
    assert.ok(Atomics.load(counters, 0) > initial, 'sibling writes must overlap the reads')
  } finally {
    Atomics.store(counters, 1, 1)
    Atomics.notify(counters, 1)
    assert.deepEqual(await exited, [0])
  }
})

test('HTTP serves same-fd media with HEAD, byte ranges and hard browser boundaries', async t => {
  const f = fixture(t)
  const name = '全景 文件.png'
  f.write(name, png)
  f.write('原件.pdf', pdf)
  f.write('原件.html', '<script>alert(1)</script>')
  f.write('原件.txt', 'work')
  f.write('报告.json', '{"main":"本期报告"}')
  f.write('变更.png', png)
  f.write('中止.png', Buffer.concat([png, Buffer.alloc(2 * 1024 * 1024)]))
  const descriptors = []
  const transfers = []
  const server = http.createServer((req, res) => {
    const filename = new Map([['/photo', name], ['/pdf', '原件.pdf'], ['/html', '原件.html'],
      ['/text', '原件.txt'], ['/report', '报告.json'], ['/changed', '变更.png'], ['/stop', '中止.png']]).get(req.url)
    try {
      const media = openMedia(f.library, filename, { kind: req.url === '/report' ? 'report' : undefined })
      descriptors.push(media.fd)
      if (req.url === '/changed') fs.appendFileSync(path.join(f.library, filename), 'changed')
      const result = pipeMedia(req, res, media, {
        'Content-Type': 'text/html',
        'Content-Disposition': 'inline',
        'Access-Control-Allow-Origin': '*',
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'x-content-type-options': 'weak',
        'X-App-Trace': 'safe',
      })
      if (result instanceof Promise) transfers.push(result)
    } catch (error) {
      res.writeHead(error.status || 500)
      res.end()
    }
  })
  t.after(() => { server.closeAllConnections(); server.close() })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  const body = async r => Buffer.from(await r.arrayBuffer())

  const head = await fetch(base + '/photo', { method: 'HEAD' })
  const etag = head.headers.get('etag')
  assert.equal(head.status, 200)
  assert.equal(head.headers.get('content-length'), String(png.length))
  assert.equal(head.headers.get('content-type'), 'image/png')
  assert.equal(head.headers.get('access-control-allow-origin'), null)
  assert.equal(head.headers.get('cross-origin-resource-policy'), 'same-origin')
  assert.equal(head.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(head.headers.get('x-app-trace'), 'safe')
  assert.equal((await body(head)).length, 0)
  assert.deepEqual(await body(await fetch(base + '/photo')), png)

  for (const [range, off, end] of [['bytes=1-4', 1, 4], ['bytes=-4', png.length - 4, png.length - 1],
    ['bytes=3-', 3, png.length - 1], ['bytes=0-500', 0, png.length - 1]]) {
    const res = await fetch(base + '/photo', { headers: { range, 'if-range': etag } })
    assert.equal(res.status, 206)
    assert.equal(res.headers.get('content-range'), 'bytes ' + off + '-' + end + '/' + png.length)
    assert.deepEqual(await body(res), png.subarray(off, end + 1))
  }
  const partialHead = await fetch(base + '/photo', { method: 'HEAD', headers: { range: 'bytes=1-3' } })
  assert.equal(partialHead.status, 206)
  assert.equal(partialHead.headers.get('content-length'), '3')
  assert.equal((await body(partialHead)).length, 0)
  const stale = await fetch(base + '/photo', { headers: { range: 'bytes=1-3', 'if-range': '"stale"' } })
  assert.equal(stale.status, 200)
  assert.deepEqual(await body(stale), png)
  for (const range of ['bytes=0-1,3-4', 'bytes=999-', 'bytes=3-1', 'bytes=-0', 'bytes=-', 'units=0-2']) {
    const res = await fetch(base + '/photo', { headers: { range } })
    assert.equal(res.status, 416)
    assert.equal(res.headers.get('content-range'), 'bytes */' + png.length)
    assert.equal((await body(res)).length, 0)
  }
  const wrong = await fetch(base + '/photo', { method: 'POST' })
  assert.equal(wrong.status, 405)
  assert.equal(wrong.headers.get('allow'), 'GET, HEAD')
  await body(wrong)
  const download = await fetch(base + '/pdf')
  assert.equal(download.headers.get('content-type'), 'application/octet-stream')
  assert.match(download.headers.get('content-disposition'), /^attachment;.*filename\*=UTF-8''%/)
  assert.deepEqual(await body(download), pdf)
  for (const page of ['/text', '/html', '/report']) {
    const res = await fetch(base + page)
    assert.equal(res.status, 415)
    await body(res)
  }
  const changed = await fetch(base + '/changed')
  assert.equal(changed.status, 409)
  await body(changed)
  await new Promise((resolve, reject) => {
    http.get(base + '/stop', res => {
      res.on('error', reject)
      res.once('data', () => { res.destroy(); resolve() })
    }).on('error', reject)
  })
  await new Promise(resolve => server.close(resolve))
  await Promise.all(transfers)
  for (const fd of descriptors) assert.throws(() => fs.fstatSync(fd), { code: 'EBADF' })
})
