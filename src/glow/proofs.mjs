import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { inflateSync } from 'node:zlib'

const WINDOWS = process.platform === 'win32'
const MAX_ITEMS = 64
const MAX_INPUT = 3 * 1024 * 1024
const MAX_BATCH_BYTES = 24 * 1024 * 1024
const MAX_EDGE = 8192
const MAX_PIXELS = 14_000_000
const MAX_BATCH_PIXELS = 96_000_000
const MAX_PNG_RASTER = 64 * 1024 * 1024
const MAX_PNG_METADATA = 2 * 1024 * 1024
const EDGES = [380, 1152]
const PNG = Buffer.from('89504e470d0a1a0a', 'hex')
const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4],
  [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]]

function compressedMetadata(type, payload) {
  const keyword = payload.indexOf(0)
  if (keyword < 1 || keyword > 79 || keyword + 2 >= payload.length) return false
  if (type === 'iTXt') {
    const flag = payload[keyword + 1]
    if (flag === 0) return null
    if (flag !== 1 || payload[keyword + 2] !== 0) return false
    const language = payload.indexOf(0, keyword + 3)
    const translated = language < 0 ? -1 : payload.indexOf(0, language + 1)
    return translated < 0 ? false : payload.subarray(translated + 1)
  }
  return payload[keyword + 1] === 0 ? payload.subarray(keyword + 2) : false
}

function pngRasterSize(width, height, bitsPerPixel, interlaced) {
  const passes = interlaced ? ADAM7 : [[0, 0, 1, 1]]
  let total = 0
  for (const [x, y, dx, dy] of passes) {
    const columns = Math.ceil((width - x) / dx)
    const rows = Math.ceil((height - y) / dy)
    if (columns > 0 && rows > 0) total += (1 + Math.ceil(columns * bitsPerPixel / 8)) * rows
  }
  return total
}

function checkPngData(image) {
  if (image.rasterSize <= 0 || image.rasterSize > MAX_PNG_RASTER) return false
  try {
    const compressed = Buffer.concat(image.data)
    const raster = inflateSync(compressed, { info: true, maxOutputLength: image.rasterSize })
    if (raster.buffer.length !== image.rasterSize || raster.engine.bytesWritten !== compressed.length) return false
    let remaining = MAX_PNG_METADATA
    for (const metadata of image.metadata) {
      if (!remaining) return false
      remaining -= inflateSync(metadata, { maxOutputLength: remaining }).length
    }
    return true
  } catch { return false }
}

function pngMetadata(bytes) {
  if (bytes.length < 45 || !bytes.subarray(0, 8).equals(PNG) ||
      bytes.readUInt32BE(8) !== 13 || bytes.toString('latin1', 12, 16) !== 'IHDR') return null
  const width = bytes.readUInt32BE(16)
  const height = bytes.readUInt32BE(20)
  const depth = bytes[24]
  const mode = bytes[25]
  const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 })[mode]
  const depths = mode === 0 ? [1, 2, 4, 8, 16] : mode === 3 ? [1, 2, 4, 8] : [8, 16]
  if (!channels || !depths.includes(depth) || bytes[26] !== 0 || bytes[27] !== 0 || bytes[28] > 1) return null
  const data = [], metadata = []
  let orientation = 1
  for (let index = 33, chunks = 0; index <= bytes.length - 12 && chunks < 4096; chunks++) {
    const length = bytes.readUInt32BE(index)
    const type = bytes.toString('latin1', index + 4, index + 8)
    const next = index + 12 + length
    if (next > bytes.length || ['IHDR', 'tRNS', 'acTL', 'fcTL', 'fdAT'].includes(type)) return null
    const payload = bytes.subarray(index + 8, index + 8 + length)
    if (type === 'IDAT') data.push(payload)
    if (type === 'eXIf') orientation = exifOrientation(payload, false) ?? orientation
    if (['zTXt', 'iTXt', 'iCCP'].includes(type)) {
      const packed = compressedMetadata(type, payload)
      if (packed === false || metadata.length >= 32) return null
      if (packed) metadata.push(packed)
    }
    if (type === 'IEND' && length === 0 && data.length) return {
      width, height, orientation, alpha: mode === 4 || mode === 6, data, metadata,
      rasterSize: pngRasterSize(width, height, depth * channels, bytes[28] === 1),
    }
    index = next
  }
  return null
}

function exifOrientation(bytes, prefixed = true) {
  if (prefixed && bytes.toString('latin1', 0, 6) !== 'Exif\0\0') return undefined
  const tiff = prefixed ? bytes.subarray(6) : bytes
  if (tiff.length < 8) return undefined
  const order = tiff.toString('latin1', 0, 2)
  if (order !== 'II' && order !== 'MM') return undefined
  const read16 = offset => order === 'II' ? tiff.readUInt16LE(offset) : tiff.readUInt16BE(offset)
  const read32 = offset => order === 'II' ? tiff.readUInt32LE(offset) : tiff.readUInt32BE(offset)
  if (read16(2) !== 42) return undefined
  const start = read32(4)
  if (start < 8 || start + 2 > tiff.length) return undefined
  const entries = read16(start)
  if (entries > 1024 || start + 2 + entries * 12 > tiff.length) return undefined
  for (let i = 0; i < entries; i++) {
    const offset = start + 2 + i * 12
    if (read16(offset) === 0x112 && read16(offset + 2) === 3 && read32(offset + 4) === 1) {
      const orientation = read16(offset + 8)
      return orientation >= 1 && orientation <= 8 ? orientation : undefined
    }
  }
  return undefined
}

function jpegMetadata(bytes) {
  if (bytes.length < 8 || bytes.readUInt16BE(0) !== 0xffd8) return null
  let width, height, orientation = 1
  let cursor = 2
  for (let markers = 0; cursor + 4 <= bytes.length && markers < 4096; markers++) {
    if (bytes[cursor++] !== 0xff) return null
    while (bytes[cursor] === 0xff) cursor++
    const marker = bytes[cursor++]
    if (cursor + 2 > bytes.length || marker === 0xd9) return null
    const length = bytes.readUInt16BE(cursor)
    if (length < 2 || cursor + length > bytes.length) return null
    if (marker === 0xda) return width && height ? { width, height, orientation, alpha: false } : null
    if (marker === 0xe2 && bytes.toString('latin1', cursor + 2, cursor + 6) === 'MPF\0') return null
    if (marker === 0xe1) orientation = exifOrientation(bytes.subarray(cursor + 2, cursor + length)) ?? orientation
    const frame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)
    if (frame) {
      if (width !== undefined || ![0xc0, 0xc1, 0xc2].includes(marker) || length < 8) return null
      height = bytes.readUInt16BE(cursor + 3)
      width = bytes.readUInt16BE(cursor + 5)
    }
    cursor += length
  }
  return null
}

const RENDER = Buffer.from(String.raw`
$ErrorActionPreference='Stop'
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;

public static class GlowProofBatch {
  private static bool IsOpaque(Bitmap original) {
    Rectangle bounds = new Rectangle(0, 0, original.Width, original.Height);
    BitmapData data = original.LockBits(bounds, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
    try {
      int[] row = new int[original.Width];
      for (int y = 0; y < original.Height; y++) {
        Marshal.Copy(IntPtr.Add(data.Scan0, y * data.Stride), row, 0, row.Length);
        for (int x = 0; x < row.Length; x++) {
          if ((uint)row[x] >> 24 != 255) return false;
        }
      }
      return true;
    } finally {
      original.UnlockBits(data);
    }
  }

  private static void Orient(Bitmap original, int orientation) {
    RotateFlipType[] actions = {
      RotateFlipType.RotateNoneFlipNone, RotateFlipType.RotateNoneFlipX,
      RotateFlipType.Rotate180FlipNone, RotateFlipType.Rotate180FlipX,
      RotateFlipType.Rotate90FlipX, RotateFlipType.Rotate90FlipNone,
      RotateFlipType.Rotate270FlipX, RotateFlipType.Rotate270FlipNone
    };
    if (orientation > 1 && orientation <= 8) original.RotateFlip(actions[orientation - 1]);
  }

  private static byte[] Convert(Bitmap original, int edge, int quality, int inputBytes, bool alreadyJPEG, ImageCodecInfo codec) {
    int longest = Math.Max(original.Width, original.Height);
    if (longest <= edge && alreadyJPEG) return null;
    double scale = Math.Min(1d, (double)edge / longest);
    int width = Math.Max(1, (int)Math.Round(original.Width * scale));
    int height = Math.Max(1, (int)Math.Round(original.Height * scale));
    using (Bitmap tile = new Bitmap(width, height, PixelFormat.Format24bppRgb))
    using (Graphics brush = Graphics.FromImage(tile))
    using (ImageAttributes bounds = new ImageAttributes())
    using (EncoderParameters settings = new EncoderParameters(1))
    using (MemoryStream output = new MemoryStream()) {
      bounds.SetWrapMode(WrapMode.TileFlipXY);
      brush.InterpolationMode = InterpolationMode.HighQualityBicubic;
      brush.PixelOffsetMode = PixelOffsetMode.HighQuality;
      brush.CompositingQuality = CompositingQuality.HighQuality;
      brush.DrawImage(original, new Rectangle(0, 0, width, height), 0, 0, original.Width,
        original.Height, GraphicsUnit.Pixel, bounds);
      brush.Flush();
      settings.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)quality);
      tile.Save(output, codec, settings);
      if (inputBytes - output.Length < Math.Max(1024, inputBytes * 0.07)) return null;
      return output.ToArray();
    }
  }

  private static void Write(BinaryWriter writer, byte[] content) {
    writer.Write(content == null ? 0 : content.Length);
    if (content != null) writer.Write(content);
  }

  public static void Run() {
    ImageCodecInfo codec = Array.Find(ImageCodecInfo.GetImageEncoders(), info => info.MimeType == "image/jpeg");
    if (codec == null) throw new InvalidOperationException();
    using (BinaryReader input = new BinaryReader(Console.OpenStandardInput()))
    using (BinaryWriter output = new BinaryWriter(Console.OpenStandardOutput())) {
      int count = input.ReadInt32();
      if (count < 1 || count > 64) throw new InvalidDataException();
      output.Write(count);
      for (int i = 0; i < count; i++) {
        int size = input.ReadInt32(), width = input.ReadInt32(), height = input.ReadInt32();
        int attributes = input.ReadInt32(), orientation = input.ReadInt32();
        if (size < 1 || size >= 3145728 || width < 1 || height < 1 ||
            width > 8192 || height > 8192 || (long)width * height > 14000000) throw new InvalidDataException();
        byte[] data = input.ReadBytes(size);
        if (data.Length != size) throw new EndOfStreamException();
        byte[] mini = null, cover = null;
        try {
          using (MemoryStream bytes = new MemoryStream(data, false))
          using (Bitmap original = (Bitmap)Image.FromStream(bytes, true, true)) {
            if (original.Width == width && original.Height == height && ((attributes & 1) == 0 || IsOpaque(original))) {
              Orient(original, orientation);
              bool alreadyJPEG = (attributes & 2) != 0;
              mini = Convert(original, 380, 88, size, alreadyJPEG, codec);
              cover = Convert(original, 1152, 92, size, alreadyJPEG, codec);
            }
          }
        } catch (ArgumentException) {} catch (ExternalException) {} catch (OutOfMemoryException) {}
        Write(output, mini);
        Write(output, cover);
      }
    }
  }
}
'@
[GlowProofBatch]::Run()
`, 'utf16le').toString('base64')

function pack(candidates) {
  const count = Buffer.alloc(4)
  count.writeInt32LE(candidates.length)
  const parts = [count]
  for (const { bytes, width, height, alpha, jpeg, orientation } of candidates) {
    const header = Buffer.alloc(20)
    header.writeInt32LE(bytes.length, 0)
    header.writeInt32LE(width, 4)
    header.writeInt32LE(height, 8)
    header.writeInt32LE((alpha ? 1 : 0) | (jpeg ? 2 : 0), 12)
    header.writeInt32LE(orientation, 16)
    parts.push(header, bytes)
  }
  return Buffer.concat(parts)
}

function unpack(rendered, candidates) {
  if (!Buffer.isBuffer(rendered) || rendered.length < 4 || rendered.readInt32LE(0) !== candidates.length) return null
  let offset = 4
  const proofs = new Map()
  for (const { key, bytes, width, height, orientation } of candidates) {
    const entry = {}
    for (const [index, name] of ['mini', 'cover'].entries()) {
      if (offset + 4 > rendered.length) return null
      const length = rendered.readInt32LE(offset)
      offset += 4
      if (length < 0 || length >= bytes.length || offset + length > rendered.length) return null
      if (!length) continue
      const proof = rendered.subarray(offset, offset + length)
      offset += length
      const metadata = jpegMetadata(proof)
      const [x, y] = orientation >= 5 ? [height, width] : [width, height]
      const scale = Math.min(1, EDGES[index] / Math.max(x, y))
      if (!metadata || metadata.width > x || metadata.height > y ||
          Math.max(metadata.width, metadata.height) > EDGES[index] ||
          Math.abs(metadata.width - Math.max(1, Math.round(x * scale))) > 1 ||
          Math.abs(metadata.height - Math.max(1, Math.round(y * scale))) > 1) continue
      entry[name] = Buffer.from(proof)
    }
    proofs.set(key, entry)
  }
  return offset === rendered.length ? proofs : null
}

/** Make bounded, optional offline JPEG previews for already-validated stills. */
export function proofs(input) {
  const result = new Map()
  if (!Array.isArray(input)) return result
  const candidates = []
  let totalBytes = 0
  let totalPixels = 0
  for (const item of input.slice(0, MAX_ITEMS)) {
    if (!item || typeof item.key !== 'string' || !item.key || item.key.length > 128 || result.has(item.key)) continue
    const { key, mime, bytes } = item
    result.set(key, {})
    if (!WINDOWS || !Buffer.isBuffer(bytes) || bytes.length < 1024 || bytes.length >= MAX_INPUT ||
        totalBytes + bytes.length > MAX_BATCH_BYTES) continue
    if (!['image/png', 'image/jpeg'].includes(mime)) continue
    const jpeg = mime === 'image/jpeg'
    const metadata = jpeg ? jpegMetadata(bytes) : pngMetadata(bytes)
    if (!metadata) continue
    const { width, height, orientation, alpha } = metadata
    const pixels = width * height
    if (width < 1 || height < 1 || width > MAX_EDGE || height > MAX_EDGE ||
        pixels > MAX_PIXELS || totalPixels + pixels > MAX_BATCH_PIXELS ||
        (jpeg && Math.max(width, height) <= EDGES[0]) || (!jpeg && !checkPngData(metadata))) continue
    totalBytes += bytes.length
    totalPixels += pixels
    candidates.push({ key, bytes, jpeg, width, height, orientation, alpha })
  }
  if (!candidates.length) return result
  try {
    const system = process.env.SystemRoot || 'C:\\Windows'
    const executable = path.join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const rendered = spawnSync(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', RENDER], {
      env: { SystemRoot: system, WINDIR: system },
      input: pack(candidates), windowsHide: true, timeout: 25_000, maxBuffer: MAX_BATCH_BYTES * 2 + 4096,
    })
    if (rendered.status !== 0) return result
    for (const [key, pair] of unpack(rendered.stdout, candidates) ?? []) result.set(key, pair)
  } catch {}
  return result
}
