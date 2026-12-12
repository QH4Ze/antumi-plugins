import { unzipSync } from 'fflate'

export const MAX_BYTES = 32 * 1024 * 1024
export const MAX_ENTRIES = 2048

// The package cannot be read at all: not a ZIP, over the limits, or lying about its own contents.
export class PackageError extends Error {}

const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

function crc32(bytes) {
  let c = 0xffffffff
  for (const b of bytes) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

// Entry metadata comes from the central directory, which is what extractors trust. fflate does not
// expose attributes, and the symlink bit lives there.
function readDirectory(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let eocd = -1
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new PackageError('Not a ZIP archive')
  const count = view.getUint16(eocd + 10, true)
  if (count === 0xffff) throw new PackageError(`More than ${MAX_ENTRIES} entries`)
  if (count > MAX_ENTRIES) throw new PackageError(`More than ${MAX_ENTRIES} entries`)
  let at = view.getUint32(eocd + 16, true)
  const decoder = new TextDecoder('utf-8', { fatal: false })
  const entries = []
  for (let n = 0; n < count; n++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) throw new PackageError('Corrupt ZIP directory')
    const nameLength = view.getUint16(at + 28, true)
    const extraLength = view.getUint16(at + 30, true)
    const commentLength = view.getUint16(at + 32, true)
    if (at + 46 + nameLength > bytes.length) throw new PackageError('Corrupt ZIP directory')
    const flags = view.getUint16(at + 8, true)
    const method = view.getUint16(at + 10, true)
    if (flags & 1) throw new PackageError('Encrypted entries are not allowed')
    if (method !== 0 && method !== 8) throw new PackageError('Unsupported compression method')
    const madeBy = view.getUint16(at + 4, true)
    const attributes = view.getUint32(at + 38, true)
    const unixMode = madeBy >> 8 === 3 ? attributes >>> 16 : 0
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength))
    entries.push({
      name,
      size: view.getUint32(at + 24, true),
      crc: view.getUint32(at + 16, true),
      directory: name.endsWith('/'),
      symlink: (unixMode & 0xf000) === 0xa000,
      executable: (unixMode & 0o111) !== 0 && (unixMode & 0xf000) !== 0x4000
    })
    at += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

// Reads the package in memory. Nothing is written to disk or run. `contents` holds only regular files
// whose path is safe to show; a path that would escape is listed in `entries` but never inflated.
export function readArchive(bytes) {
  if (bytes.length > MAX_BYTES) throw new PackageError('Package is larger than 32 MiB')
  const entries = readDirectory(bytes)
  const seen = new Set()
  let total = 0
  for (const entry of entries) {
    if (seen.has(entry.name)) throw new PackageError(`Duplicate entry ${entry.name}`)
    seen.add(entry.name)
    total += entry.size
    if (total > MAX_BYTES) throw new PackageError('Package expands to more than 32 MiB')
  }
  const wanted = new Set(entries.filter((e) => !e.directory && !e.symlink && isSafePath(e.name)).map((e) => e.name))
  let inflated
  try {
    inflated = unzipSync(bytes, { filter: (file) => wanted.has(file.name) })
  } catch (error) {
    throw new PackageError(`Corrupt ZIP: ${error.message}`)
  }
  const contents = new Map()
  for (const entry of entries) {
    if (!wanted.has(entry.name)) continue
    const data = inflated[entry.name]
    // fflate stops at the declared size; a lie there would show the scan less than the app extracts.
    if (!data || data.length !== entry.size || crc32(data) !== entry.crc) throw new PackageError(`Entry ${entry.name} does not match its recorded size or checksum`)
    contents.set(entry.name, data)
  }
  return { entries, contents }
}

export function isSafePath(name) {
  if (!name || name.includes('\\') || name.includes('\0') || name.startsWith('/') || /^[A-Za-z]:/.test(name)) return false
  return !name.split('/').some((part) => part === '..' || part === '.')
}
