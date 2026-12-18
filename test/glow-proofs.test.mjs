import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deflateSync } from 'node:zlib'
import { proofs } from '../src/glow/proofs.mjs'

const PNG = Buffer.from('89504e470d0a1a0a', 'hex')
const TABLE = Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  return value
})

function chunk(type, payload = Buffer.alloc(0)) {
  const result = Buffer.alloc(12 + payload.length)
  result.writeUInt32BE(payload.length, 0)
  result.write(type, 4, 'ascii')
  payload.copy(result, 8)
  let sum = -1
  for (const value of result.subarray(4, result.length - 4)) sum = TABLE[(sum ^ value) & 255] ^ (sum >>> 8)
  result.writeUInt32BE((sum ^ -1) >>> 0, result.length - 4)
  return result
}

function photograph(width, height, { alpha = false, transparent = false, animated = false, huge = false } = {}) {
  const channels = alpha ? 4 : 3
  const row = width * channels + 1
  const raster = Buffer.alloc(row * height)
  let next = 903776
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = y * row + 1 + x * channels
      let noise = 0
      next ^= next << 13
      next ^= next >>> 17
      next ^= next << 5
      noise = (next & 63) - 32
      raster[offset] = 64 + (x >> 4) + noise
      raster[offset + 1] = 86 + (y >> 3) - noise
      raster[offset + 2] = 132 + ((x + y) >> 5) + noise
      if (alpha) raster[offset + 3] = transparent && x === 3 && y === 4 ? 128 : 255
    }
  }
  const options = Buffer.alloc(13)
  options.writeUInt32BE(huge ? 12_000_000 : width, 0)
  options.writeUInt32BE(height, 4)
  options[8] = 8
  options[9] = alpha ? 6 : 2
  const parts = [PNG, chunk('IHDR', options)]
  if (animated) parts.push(chunk('acTL', Buffer.from('0000000200000000', 'hex')))
  parts.push(chunk('IDAT', deflateSync(raster, { level: 1 })), chunk('IEND'))
  return Buffer.concat(parts)
}

function jpegSize(bytes) {
  assert.equal(bytes.readUInt16BE(0), 0xffd8)
  for (let offset = 2; offset + 8 < bytes.length;) {
    assert.equal(bytes[offset], 255)
    if ([0xc0, 0xc1, 0xc2].includes(bytes[offset + 1])) {
      return [bytes.readUInt16BE(offset + 7), bytes.readUInt16BE(offset + 5)]
    }
    offset += 2 + bytes.readUInt16BE(offset + 2)
  }
  assert.fail('missing JPEG size')
}

function orientationMarker(orientation) {
  const exif = Buffer.from('45786966000049492a0008000000010012010300010000000100000000000000', 'hex')
  exif.writeUInt16LE(orientation, 24)
  const marker = Buffer.alloc(exif.length + 4)
  marker.writeUInt16BE(0xffe1, 0)
  marker.writeUInt16BE(exif.length + 2, 2)
  exif.copy(marker, 4)
  return marker
}

function oversizedCompressedRaster() {
  const base = photograph(100, 100).subarray(0, 33)
  const tooManyRows = deflateSync(Buffer.alloc(4 * 1024 * 1024))
  return Buffer.concat([base, chunk('IDAT', tooManyRows), chunk('IEND')])
}

test('batch proofs keep ratio and do not modify verified input bytes', () => {
  const still = photograph(1400, 760)
  const opaqueRGBA = photograph(820, 500, { alpha: true })
  const original = Buffer.from(still)
  assert.ok(still.length < 3 * 1024 * 1024)
  const output = proofs([
    { key: 'original', mime: 'image/png', bytes: still },
    { key: 'opaque-rgba', mime: 'image/png', bytes: opaqueRGBA },
    { key: 'source-not-supported', mime: 'image/webp', bytes: still },
  ])
  assert.deepEqual(still, original)
  assert.deepEqual(output.get('source-not-supported'), {})
  if (process.platform !== 'win32') {
    assert.deepEqual(output.get('original'), {})
    return
  }
  const { mini, cover } = output.get('original')
  assert.deepEqual(jpegSize(mini), [380, 206])
  assert.deepEqual(jpegSize(cover), [1152, 625])
  assert.ok(mini.length < cover.length && cover.length < still.length)
  const rgba = output.get('opaque-rgba')
  assert.deepEqual(jpegSize(rgba.mini), [380, 232])
  assert.deepEqual(jpegSize(rgba.cover), [820, 500])
  assert.ok(rgba.cover.length < opaqueRGBA.length)
})

test('transparency, animated PNGs, mismatched format, and large geometry fall back', () => {
  const transparent = photograph(780, 500, { alpha: true, transparent: true })
  const animated = photograph(780, 500, { animated: true })
  const giant = photograph(780, 500, { huge: true })
  const tooLarge = Buffer.concat([transparent, Buffer.alloc(3 * 1024 * 1024)])
  const unsafe = [
    { key: 'alpha', mime: 'image/png', bytes: transparent },
    { key: 'animation', mime: 'image/png', bytes: animated },
    { key: 'dimensions', mime: 'image/png', bytes: giant },
    { key: 'too-large', mime: 'image/png', bytes: tooLarge },
    { key: 'mismatch', mime: 'image/jpeg', bytes: transparent },
    { key: 'truncate', mime: 'image/png', bytes: transparent.subarray(0, -55) },
    { key: 'inflate-past-raster', mime: 'image/png', bytes: oversizedCompressedRaster() },
  ]
  const result = proofs(unsafe)
  for (const { key } of unsafe) assert.deepEqual(result.get(key), {}, key)
})

test('JPEG proof uses EXIF orientation and leaves the metadata behind', () => {
  if (process.platform !== 'win32') return
  const source = photograph(1350, 760)
  const jpeg = proofs([{ key: 'photo', mime: 'image/png', bytes: source }]).get('photo').cover
  const rotated = Buffer.concat([jpeg.subarray(0, 2), orientationMarker(6), jpeg.subarray(2)])
  const reduced = proofs([{ key: 'rotated', mime: 'image/jpeg', bytes: rotated }]).get('rotated')
  assert.deepEqual(jpegSize(reduced.mini), [214, 380])
  assert.equal(reduced.mini.includes(Buffer.from('Exif\0\0')), false)
  assert.equal(reduced.cover, undefined)
})
