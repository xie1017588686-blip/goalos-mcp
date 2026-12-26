import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  closeSync, constants, createReadStream, fstatSync, lstatSync, openSync, readSync,
  realpathSync,
} from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream'

const WINDOWS = process.platform === 'win32'
const BLOCK_SIZE = 256 * 1024
export const TEXT_LIMIT = 8 * 1024 * 1024
const GLB_JSON_LIMIT = 8 * 1024 * 1024
const WINDOWS_CACHE_MS = 120_000
const WINDOWS_CACHE_LIMIT = 4096
const WINDOWS_QUERY_SIZE = 128
const opened = new WeakMap()
const windowsAttributes = new Map()
const UNSAFE = /[\\<>:"|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]|[ .]$|%[a-f\d]{2}|~\d+(?:\.|$)/iu
const DOS = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i
const PRIVATE = /凭据|口令|密钥|私钥|密码|令牌|机密|password|credential|secret|(?:^|[._ -])(?:auth|private|tokens?|api[-_ ]?key|access[-_ ]?token|cookies?|login[-_ ]?data|local[-_ ]?state)(?:$|[._ -])/iu
const DATA = /^(?:应用数据|运行数据|本地缓存|待删除|node_modules|memories_v2|__pycache__|supabase)$/iu
const VOLATILE = /^(?:cache|caches|temp|tmp|logs|runtime|sessions|rollouts)$/i

function fail(message, status) {
  throw Object.assign(new Error(message), { status })
}

function expect(condition, message, status) {
  if (!condition) fail(message, status)
}

function equalPath(left, right) {
  return WINDOWS ? left.toLowerCase() === right.toLowerCase() : left === right
}

function publicSegment(segment, { root = false } = {}) {
  const normalized = segment.normalize('NFKC')
  return segment && segment.isWellFormed() && !segment.startsWith('.') && !normalized.startsWith('.') &&
    !UNSAFE.test(segment) && !DOS.test(normalized) &&
    !PRIVATE.test(normalized) && !DATA.test(normalized) &&
    (root || !VOLATILE.test(normalized))
}

function resolveMedia(root, relative) {
  expect(typeof root === 'string' && path.isAbsolute(root) && !root.includes('\0') &&
    (!WINDOWS || /^[a-z]:[\\/]/i.test(root)), '媒体根目录无效', 400)
  expect(typeof relative === 'string' && relative.length > 0 && relative.length <= 4096, '媒体路径无效', 400)
  const segments = relative.split('/')
  expect(segments.length <= 32 && segments.every(segment => publicSegment(segment)), '媒体路径不可读取', 403)
  const base = path.resolve(root)
  const drive = path.parse(base).root
  const rootParts = base.slice(drive.length).split(path.sep).filter(Boolean)
  expect(rootParts.length > 0 && publicSegment(rootParts.at(-1), { root: true }) && rootParts.every(segment =>
    !DATA.test(segment.normalize('NFKC')) && !PRIVATE.test(segment.normalize('NFKC'))),
    '媒体根目录不可读取', 403)
  let checkPath = drive
  const components = [checkPath]
  for (const segment of [...rootParts, ...segments]) {
    checkPath = path.join(checkPath, segment)
    components.push(checkPath)
  }
  return { file: checkPath, components, rootIndex: rootParts.length, filename: segments.at(-1) }
}

const stamp = stat => [stat.dev, stat.ino, stat.size, stat.mode, stat.nlink, stat.birthtimeNs,
  stat.mtimeNs, stat.ctimeNs].join(':')

function checkpoint(pathname, stat) {
  return {
    path: pathname, stamp: stamp(stat), identity: [stat.dev, stat.ino, stat.birthtimeNs].join(':'),
    changed: stat.ctimeNs, modified: stat.mtimeNs, directory: stat.isDirectory(),
    cacheable: stat.ino !== 0n && stat.ctimeNs > 0n && stat.birthtimeNs > 0n,
  }
}

function directoryContentsChanged(before, after) {
  return before.directory && after.directory && before.identity === after.identity &&
    before.changed !== after.changed && before.modified !== after.modified
}

function inspectPaths(components) {
  const dirs = components.slice(0, -1).map(directory => {
    const stat = lstatSync(directory, { bigint: true })
    expect(stat.isDirectory() && !stat.isSymbolicLink(), '媒体目录不能是链接或别名', 403)
    return stat
  })
  const file = components.at(-1)
  const stat = lstatSync(file, { bigint: true })
  expect(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1n && stat.ino !== 0n,
    '媒体必须是单一普通文件', 403)
  expect(equalPath(realpathSync.native(file), file), '媒体路径不能是链接或别名', 403)
  const checkpoints = [...dirs, stat].map((value, index) => checkpoint(components[index], value))
  return { checkpoints, file: stat, lineage: checkpoints.map(check => check.identity).join('|') }
}

// Node's lstat sees links and junctions, but it cannot report all Windows
// reparse tags or hidden attributes. Check those without opening media bytes.
const WINDOWS_ATTRIBUTES = Buffer.from(String.raw`
$ErrorActionPreference='Stop'
try {
  $packed=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd()))
  $paths=$packed.Split([char]0)
  $volumes=@{}
  foreach($item in $paths) {
    $drive=[IO.Path]::GetPathRoot($item)
    if (!$volumes.ContainsKey($drive)) {
      $volumes[$drive]=0
      try {
        $disk=[IO.DriveInfo]::new($drive)
        if ($disk.DriveType -eq 'Fixed' -and $disk.DriveFormat -eq 'NTFS') { $volumes[$drive]=1 }
      } catch {}
    }
    try {
      $flags=[int][IO.File]::GetAttributes($item)
      [Console]::WriteLine(('{0} {1}' -f $volumes[$drive],$flags))
    } catch { [Console]::WriteLine('0 -1') }
  }
} catch { exit 42 }
`, 'utf16le').toString('base64')

function readWindowsFlags(paths) {
  const system = process.env.SystemRoot || 'C:\\Windows'
  const exe = path.join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const result = spawnSync(exe, ['-NoProfile', '-NonInteractive', '-EncodedCommand', WINDOWS_ATTRIBUTES], {
    windowsHide: true,
    timeout: 4000,
    input: Buffer.from(paths.join('\0')).toString('base64'),
    encoding: 'utf8',
    maxBuffer: 32 * 1024,
    env: { SystemRoot: system, WINDIR: system },
  })
  expect(result.status === 0, '无法验证媒体的 Windows 文件属性', 403)
  const lines = result.stdout.trim().split(/\r?\n/)
  expect(lines.length === paths.length && lines.every(line => /^[01] -?\d+$/.test(line)),
    '无法验证媒体的 Windows 文件属性', 403)
  return lines.map(line => ({ cacheable: line[0] === '1', flags: Number(line.slice(2)) }))
}

function attributeKey(check) { return check.path.toLowerCase() + '\0' + check.stamp }

function windowsFlagsFor(snapshots) {
  const flags = new Map()
  if (!WINDOWS) return flags
  const needed = new Map()
  const now = Date.now()
  for (const { checkpoints } of snapshots) {
    for (const check of checkpoints) {
      const key = attributeKey(check)
      const memo = windowsAttributes.get(key)
      if (check.cacheable && memo?.until > now) flags.set(key, { value: memo.flags, sampled: false })
      else needed.set(key, check)
    }
  }
  const requested = [...needed]
  for (let i = 0; i < requested.length; i += WINDOWS_QUERY_SIZE) {
    const batch = requested.slice(i, i + WINDOWS_QUERY_SIZE)
    const fresh = readWindowsFlags(batch.map(([, check]) => check.path))
    for (const [index, [key, check]] of batch.entries()) {
      const result = fresh[index]
      if (result.flags < 0) continue
      let current
      try { current = lstatSync(check.path, { bigint: true }) } catch { continue }
      if (current.isSymbolicLink()) continue
      const after = checkpoint(check.path, current)
      if (after.stamp !== check.stamp) {
        // A sibling can be created while PowerShell verifies the directory. A
        // live result for the same directory remains usable for this call,
        // but only an unchanged snapshot is ever cached. A metadata-only
        // change or a changed file must pass a new complete check.
        if (directoryContentsChanged(check, after)) flags.set(key, { value: result.flags, sampled: true })
        continue
      }
      flags.set(key, { value: result.flags, sampled: true })
      if (check.cacheable && result.cacheable) {
        if (windowsAttributes.size >= WINDOWS_CACHE_LIMIT) {
          windowsAttributes.delete(windowsAttributes.keys().next().value)
        }
        windowsAttributes.set(key, { flags: result.flags, until: Date.now() + WINDOWS_CACHE_MS })
      }
    }
  }
  return flags
}

function enforceWindows(snapshot, rootIndex, flags) {
  if (!WINDOWS) return
  for (const [index, check] of snapshot.checkpoints.entries()) {
    const result = flags.get(attributeKey(check))?.value
    expect(result !== undefined, '无法验证媒体的 Windows 文件属性', 403)
    const REPARSE_POINT = 0x400
    const HIDDEN_OR_SYSTEM = 0x2 | 0x4
    expect(!(result & REPARSE_POINT) && (index < rootIndex || !(result & HIDDEN_OR_SYSTEM)),
      '隐藏、系统或重解析媒体不可读取', 403)
  }
}

function missingWindowsFlags(before, current, flags) {
  return current.checkpoints.filter((check, index) => {
    const key = attributeKey(check)
    if (flags.has(key)) return false
    const old = before.checkpoints[index]
    const previous = flags.get(attributeKey(old))
    if (!previous?.sampled || !directoryContentsChanged(old, check)) return true
    flags.set(key, previous)
    return false
  })
}

function checkOpenedPath(initial, current, stat) {
  expect(stat.isFile() && stamp(stat) === stamp(initial.file) && stamp(current.file) === stamp(stat) &&
    initial.lineage === current.lineage, '打开期间媒体路径已改变', 409)
}

function verifyOpenedWindows(initial, current, components, rootIndex, flags, stat) {
  if (!WINDOWS) return
  const missing = missingWindowsFlags(initial, current, flags)
  if (!missing.length) {
    enforceWindows(current, rootIndex, flags)
    return
  }
  // A cached result may have expired between lookup and opening. Query only
  // those components again, then recheck the original descriptor and lineage.
  for (const [key, value] of windowsFlagsFor([{ checkpoints: missing }])) flags.set(key, value)
  const final = inspectPaths(components)
  checkOpenedPath(initial, final, stat)
  missingWindowsFlags(current, final, flags)
  enforceWindows(final, rootIndex, flags)
}

function bite(fd, length, position = 0) {
  const bytes = Buffer.allocUnsafe(length)
  let offset = 0
  while (offset < length) {
    const count = readSync(fd, bytes, offset, length - offset, position + offset)
    if (!count) break
    offset += count
  }
  return bytes.subarray(0, offset)
}

function chunked(fd, size, inspect) {
  const block = Buffer.allocUnsafe(Math.min(size, BLOCK_SIZE))
  let position = 0
  while (position < size) {
    const sizeRead = readSync(fd, block, 0, Math.min(block.length, size - position), position)
    expect(sizeRead > 0, '读取期间媒体已变更', 409)
    inspect(block.subarray(0, sizeRead))
    position += sizeRead
  }
}

function utf8(fd, size) {
  expect(size <= TEXT_LIMIT, '文本超过 8 MiB 的读取上限', 413)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  try {
    chunked(fd, size, bytes => {
      const text = decoder.decode(bytes, { stream: true })
      expect(!/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text), '媒体文本包含二进制内容', 415)
    })
    decoder.decode()
  } catch (error) {
    if (error.status) throw error
    if (error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA') fail('媒体文本不是有效 UTF-8', 415)
    throw error
  }
  return true
}

const raw = (buffer, from, to) => buffer.toString('latin1', from, to)
const png = b => b.length >= 24 && b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
  b.readUInt32BE(8) === 13 && raw(b, 12, 16) === 'IHDR' && b.readUInt32BE(16) > 0 && b.readUInt32BE(20) > 0
const gif = b => b.length >= 13 && ['GIF87a', 'GIF89a'].includes(raw(b, 0, 6)) &&
  b.readUInt16LE(6) > 0 && b.readUInt16LE(8) > 0
const jpg = b => b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff
const riff = (b, size, tag) => b.length >= 12 && raw(b, 0, 4) === 'RIFF' &&
  raw(b, 8, 12) === tag && b.readUInt32LE(4) + 8 === size
const webp = (b, _, size) => riff(b, size, 'WEBP') && ['VP8 ', 'VP8L', 'VP8X'].includes(raw(b, 12, 16))
const wav = (b, _, size) => b.length >= 20 && riff(b, size, 'WAVE')
const pdf = b => /^%PDF-(?:1\.[0-7]|2\.0)(?:\r?\n|\r)/.test(raw(b, 0, 10))

function mp4(bytes) {
  if (bytes.length < 16 || raw(bytes, 4, 8) !== 'ftyp') return false
  const length = bytes.readUInt32BE(0)
  if (length < 16 || length > bytes.length || length % 4) return false
  const brands = [raw(bytes, 8, 12)]
  for (let i = 16; i < length; i += 4) brands.push(raw(bytes, i, i + 4))
  return brands.some(brand => /^(?:isom|iso[2-9]|mp4[12]|M4[AV] |avc1|dash|cmf[cs]|MSNV)$/.test(brand))
}

function vint(bytes, offset, { marker = false, max = 4 } = {}) {
  const first = bytes[offset]
  if (!first) return null
  const width = Math.clz32(first) - 23
  if (width > max || offset + width > bytes.length) return null
  let number = marker ? first : first & (0xff >> width)
  for (let i = 1; i < width; i++) number = number * 256 + bytes[offset + i]
  return { width, number }
}

function webm(bytes) {
  if (bytes.length < 10 || bytes.readUInt32BE(0) !== 0x1a45dfa3) return false
  const size = vint(bytes, 4)
  if (!size) return false
  let cursor = 4 + size.width
  const end = cursor + size.number
  if (end > bytes.length) return false
  while (cursor < end) {
    const field = vint(bytes, cursor, { marker: true })
    if (!field) return false
    cursor += field.width
    const length = vint(bytes, cursor)
    if (!length) return false
    cursor += length.width
    const next = cursor + length.number
    if (next > end) return false
    if (field.number === 0x4282) return raw(bytes, cursor, next) === 'webm'
    cursor = next
  }
  return false
}

function mpegLayer3(b) {
  return b.length >= 4 && b[0] === 0xff && (b[1] & 0xe0) === 0xe0 &&
    ((b[1] >> 3) & 3) !== 1 && ((b[1] >> 1) & 3) === 1 &&
    (b[2] >> 4) !== 0 && (b[2] >> 4) !== 15 && ((b[2] >> 2) & 3) !== 3
}

function mp3(bytes, fd, size) {
  if (mpegLayer3(bytes)) return true
  if (bytes.length < 10 || raw(bytes, 0, 3) !== 'ID3' || bytes[3] < 2 || bytes[3] > 4) return false
  const tagSize = bytes.subarray(6, 10)
  if (tagSize.some(value => value & 0x80)) return false
  const offset = 10 + tagSize.reduce((number, value) => number * 128 + value, 0) +
    (bytes[3] === 4 && bytes[5] & 0x10 ? 10 : 0)
  return offset + 4 <= size && mpegLayer3(bite(fd, 4, offset))
}

function glb(bytes, fd, size) {
  if (size < 20 || bytes.length < 20 || raw(bytes, 0, 4) !== 'glTF' ||
      bytes.readUInt32LE(4) !== 2 || bytes.readUInt32LE(8) !== size) return false
  const length = bytes.readUInt32LE(12)
  if (length > GLB_JSON_LIMIT) fail('GLB 描述超过 8 MiB 的读取上限', 413)
  if (!length || length % 4 || 20 + length > size || raw(bytes, 16, 20) !== 'JSON') return false
  let json
  try {
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bite(fd, length, 20)))
  } catch (error) {
    if (error instanceof SyntaxError || error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA') return false
    throw error
  }
  if (json?.asset?.version !== '2.0') return false
  // Standard GLB URI fields may use narrowly typed embedded data. Reject any
  // external URI, including relative references. The viewer needs no resolver.
  const queue = [json]
  while (queue.length) {
    const next = queue.pop()
    if (!next || typeof next !== 'object') continue
    for (const key of Object.keys(next)) {
      const value = next[key]
      if (key.toLowerCase() === 'uri' && (typeof value !== 'string' ||
          !/^data:(?:image\/(?:png|jpeg|webp|ktx2)|application\/(?:octet-stream|gltf-buffer));base64,[a-z0-9+/]+={0,2}$/i.test(value))) return false
      if (value && typeof value === 'object') queue.push(value)
    }
  }
  let cursor = 20 + length
  if (cursor < size) {
    const chunk = bite(fd, 8, cursor)
    if (chunk.length !== 8 || raw(chunk, 4, 8) !== 'BIN\0') return false
    const binSize = chunk.readUInt32LE(0)
    if (binSize % 4) return false
    cursor += 8 + binSize
  }
  return cursor === size
}

function textContent(_, fd, size) { return utf8(fd, size) }

function reportContent(_, fd, size) {
  expect(size <= TEXT_LIMIT, '结构化报告超过 8 MiB 的读取上限', 413)
  try {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bite(fd, size)))
    return Boolean(value && typeof value === 'object')
  } catch (error) {
    if (error instanceof SyntaxError || error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA') return false
    throw error
  }
}

const formats = new Map(Object.entries({
  '.png': ['image', 'image/png', png], '.jpg': ['image', 'image/jpeg', jpg],
  '.jpeg': ['image', 'image/jpeg', jpg], '.gif': ['image', 'image/gif', gif],
  '.webp': ['image', 'image/webp', webp], '.mp4': ['video', 'video/mp4', mp4],
  '.webm': ['video', 'video/webm', webm], '.m4a': ['audio', 'audio/mp4', mp4],
  '.mp3': ['audio', 'audio/mpeg', mp3], '.wav': ['audio', 'audio/wav', wav],
  '.pdf': ['document', 'application/pdf', pdf], '.glb': ['model', 'model/gltf-binary', glb],
  '.md': ['text', 'text/plain; charset=utf-8', textContent],
  '.txt': ['text', 'text/plain; charset=utf-8', textContent],
  '.html': ['html', 'text/plain; charset=utf-8', textContent],
  '.htm': ['html', 'text/plain; charset=utf-8', textContent],
}))

function mediaFormat(filename, requested) {
  const extension = path.extname(filename).toLowerCase()
  if (extension === '.json' && requested === 'report') {
    expect(!/^(?:config|settings|profiles?|glow|auth)(?:[.-][\w-]+)?\.json$/i.test(filename),
      '配置文件不可作为结构化报告读取', 403)
    return ['report', 'application/json; charset=utf-8', reportContent]
  }
  const format = formats.get(extension)
  if (format?.[0] === 'text' && requested === 'report') return ['report', format[1], format[2]]
  return format
}

function requestEtag(stat) {
  return '"' + createHash('sha256').update(stamp(stat)).digest('hex') + '"'
}

function safeStatus(error) {
  if (error.status) return error
  if (['ENOENT', 'ENOTDIR'].includes(error.code)) return Object.assign(new Error('未找到登记的媒体文件'), { status: 404 })
  if (['EACCES', 'EPERM', 'ELOOP', 'ENAMETOOLONG'].includes(error.code)) {
    return Object.assign(new Error('当前无法安全读取媒体文件'), { status: 403 })
  }
  return Object.assign(new Error('读取媒体失败'), { status: 500 })
}

/** Check known registered paths in a batch before a page starts loading them. */
export function primeMedia(root, relatives) {
  expect(Array.isArray(relatives) && relatives.length <= 128, '每次可核对最多 128 个登记路径', 400)
  const pending = []
  const failures = []
  function rejected(relative, error) {
    const reason = safeStatus(error)
    failures.push({ relative, status: reason.status, message: reason.message })
  }
  for (const relative of new Set(relatives)) {
    try {
      const { components, rootIndex } = resolveMedia(root, relative)
      pending.push({ relative, rootIndex, snapshot: inspectPaths(components) })
    } catch (error) { rejected(relative, error) }
  }
  let flags
  try { flags = windowsFlagsFor(pending.map(entry => entry.snapshot)) }
  catch (error) {
    for (const { relative } of pending) rejected(relative, error)
    return { checked: 0, failures }
  }
  let checked = 0
  for (const { relative, rootIndex, snapshot } of pending) {
    try {
      enforceWindows(snapshot, rootIndex, flags)
      checked++
    } catch (error) { rejected(relative, error) }
  }
  return { checked, failures }
}

/** A media handle owns one read-only descriptor. Close or give it to pipeMedia. */
export function openMedia(root, relative, { expect: prior, kind: required, hash = false } = {}) {
  let fd
  try {
    const { file, components, rootIndex, filename } = resolveMedia(root, relative)
    const format = mediaFormat(filename, required)
    expect(format, '媒体格式不受支持', 415)
    const [kind, mime, matches] = format
    expect(required === undefined || required === kind, '媒体类型与登记不一致', 409)
    const initial = inspectPaths(components)
    const etag = requestEtag(initial.file)
    if (prior !== undefined && prior !== etag) {
      // A reader may retry this exact snapshot. Never retry other 409s
      // (wrong kind, or a change while opening or reading the descriptor).
      throw Object.assign(new Error('媒体与已登记版本不同'), {
        status: 409, code: 'MEDIA_VERSION', currentEtag: etag, size: Number(initial.file.size),
      })
    }
    const windows = windowsFlagsFor([initial])
    enforceWindows(initial, rootIndex, windows)

    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    const stat = fstatSync(fd, { bigint: true })
    const reopened = inspectPaths(components)
    checkOpenedPath(initial, reopened, stat)
    verifyOpenedWindows(initial, reopened, components, rootIndex, windows, stat)
    const size = Number(stat.size)
    expect(Number.isSafeInteger(size) && size >= 0, '媒体文件过大', 413)
    expect(matches(bite(fd, Math.min(4096, size)), fd, size), '媒体字节与格式不符或模型包含外部引用', 415)
    let sha256
    if (hash) {
      const digest = createHash('sha256')
      chunked(fd, size, bytes => digest.update(bytes))
      sha256 = digest.digest('hex')
    }
    expect(stamp(fstatSync(fd, { bigint: true })) === stamp(stat), '读取期间媒体已变更', 409)
    const state = { active: true, stamp: stamp(stat), filename }
    const media = Object.freeze({
      fd, size, mtimeMs: Number(stat.mtimeNs) / 1e6, etag, mime, kind, ...(sha256 ? { sha256 } : {}),
      verifyRead() {
        try {
          expect(state.active, '原件已关闭', 409)
          const current = inspectPaths(components)
          checkOpenedPath(initial, current, fstatSync(media.fd, { bigint: true }))
          verifyOpenedWindows(initial, current, components, rootIndex, windows, stat)
          expect(stamp(fstatSync(media.fd, { bigint: true })) === state.stamp, '读取期间媒体已变更', 409)
        } catch (error) { throw safeStatus(error) }
      },
      close() {
        if (!state.active) return
        state.active = false
        closeSync(media.fd)
      },
    })
    opened.set(media, state)
    fd = undefined
    return media
  } catch (error) {
    throw safeStatus(error)
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function byteRange(value, size) {
  if (typeof value !== 'string' || value.length > 80) return null
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value.trim())
  if (!match || !(match[1] || match[2]) || size === 0) return null
  const last = BigInt(size - 1)
  if (!match[1]) {
    const suffix = BigInt(match[2])
    return suffix === 0n ? null : [Number(suffix > last ? 0n : last + 1n - suffix), size - 1]
  }
  const start = BigInt(match[1])
  const end = match[2] ? BigInt(match[2]) : last
  if (start > last || end < start) return null
  return [Number(start), Number(end > last ? last : end)]
}

function replyHeaders(headers, media, state) {
  // Preserve additional safe application headers. Media responses always use
  // their own framing, caching, browser security and cross-origin policies.
  const response = Object.fromEntries(Object.entries(headers).filter(([name]) =>
    /^x-(?!content-type-options$|frame-options$)[a-z0-9-]+$/i.test(name)))
  const fallback = state.filename.replace(/[^a-z0-9._ -]/gi, '_')
  const escaped = encodeURIComponent(state.filename).replace(/['()*]/g, s => '%' + s.charCodeAt(0).toString(16))
  const attached = media.kind === 'document'
  const disposition = attached ? 'attachment' : 'inline'
  return {
    ...response,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'Content-Disposition': disposition + '; filename="' + fallback + '"; filename*=UTF-8\'\'' + escaped,
    'Content-Security-Policy': "default-src 'none'; sandbox; frame-ancestors 'none'",
    'Content-Type': attached ? 'application/octet-stream' : media.mime,
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'ETag': media.etag,
    'Last-Modified': new Date(media.mtimeMs).toUTCString(),
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
  }
}

/** Serve a handle only after the caller has authenticated its media capability. */
export function pipeMedia(req, res, media, headers = {}) {
  const state = opened.get(media)
  expect(state?.active, '媒体连接已关闭', 409)
  let stream
  try {
    expect(['image', 'video', 'audio', 'model', 'document'].includes(media.kind),
      '该格式仅供原文查看，不支持媒体流', 415)
    expect(stamp(fstatSync(media.fd, { bigint: true })) === state.stamp, '媒体与已登记版本不同', 409)
    if (req.destroyed || res.destroyed) return
    const response = replyHeaders(headers, media, state)
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...response, Allow: 'GET, HEAD', 'Content-Length': 0 })
      return res.end()
    }
    const useRange = req.headers.range !== undefined && (!req.headers['if-range'] || req.headers['if-range'] === media.etag)
    const range = useRange ? byteRange(req.headers.range, media.size) : undefined
    if (useRange && !range) {
      res.writeHead(416, { ...response, 'Content-Length': 0, 'Content-Range': 'bytes */' + media.size })
      return res.end()
    }
    const [start, end] = range ?? [0, media.size - 1]
    if (range) response['Content-Range'] = 'bytes ' + start + '-' + end + '/' + media.size
    response['Content-Length'] = end - start + 1
    if (req.method === 'HEAD' || !media.size) {
      res.writeHead(range ? 206 : 200, response)
      return res.end()
    }
    res.writeHead(range ? 206 : 200, response)
    stream = createReadStream(null, { fd: media.fd, start, end })
    state.active = false
    return new Promise(resolve => {
      stream.once('close', resolve)
      pipeline(stream, res, () => {})
    })
  } catch (error) {
    stream?.destroy()
    throw safeStatus(error)
  } finally {
    media.close()
  }
}
