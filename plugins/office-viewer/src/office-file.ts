import { ProblemError } from './problem'

const MIB = 1024 * 1024
export const ZIP_LIMITS = { entries: 5000, total: 64 * MIB, entry: 32 * MIB }
export type Parts = Map<string, Uint8Array<ArrayBuffer>>
type Entry = { name: string; method: number; encrypted: boolean; packed: number; size: number; offset: number }

const LOCAL = 0x04034b50
const CENTRAL = 0x02014b50
const END = 0x06054b50
const END_SIZE = 22
const END64 = 0x06064b50
const END64_LOCATOR = 0x07064b50
const U32_MAX = 0xffffffff

const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
export const isZip = (bytes: Uint8Array) => bytes.length > 4 && viewOf(bytes).getUint32(0, true) === LOCAL

// The central directory, held to the limits before anything is unpacked.
export function zipEntries(bytes: Uint8Array, limits = ZIP_LIMITS): Entry[] {
  const view = viewOf(bytes)
  const u16 = (at: number) => view.getUint16(at, true)
  const u32 = (at: number) => view.getUint32(at, true)
  const u64 = (at: number) => Number(view.getBigUint64(at, true))

  let end = bytes.length - END_SIZE
  // The comment after the end record is at most 64 KiB.
  const first = Math.max(0, end - 0xffff)
  while (end >= first && u32(end) !== END) end--
  if (end < first) throw new ProblemError('damaged')
  let count = u16(end + 10)
  let at = u32(end + 16)
  if ((count === 0xffff || at === U32_MAX) && end >= 20 && u32(end - 20) === END64_LOCATOR) {
    const end64 = u64(end - 12)
    if (u32(end64) !== END64) throw new ProblemError('damaged')
    count = u64(end64 + 32)
    at = u64(end64 + 48)
  }
  if (count > limits.entries) throw new ProblemError('tooLarge')

  const entries: Entry[] = []
  const decoder = new TextDecoder()
  let total = 0
  for (let i = 0; i < count; i++) {
    if (u32(at) !== CENTRAL) throw new ProblemError('damaged')
    const name = at + 46
    const extra = name + u16(at + 28)
    const next = extra + u16(at + 30)
    const entry = { name: decoder.decode(bytes.subarray(name, extra)), encrypted: (u16(at + 8) & 1) === 1, method: u16(at + 10), packed: u32(at + 20), size: u32(at + 24), offset: u32(at + 42) }
    // ZIP64: the fields that did not fit follow in the extra field, in this order.
    for (let field = extra; field + 4 <= next; field += 4 + u16(field + 2)) {
      if (u16(field) !== 1) continue
      let value = field + 4
      for (const key of ['size', 'packed', 'offset'] as const) if (entry[key] === U32_MAX) { entry[key] = u64(value); value += 8 }
    }
    total += entry.size
    if (entry.size > limits.entry || total > limits.total) throw new ProblemError('tooLarge')
    entries.push(entry)
    at = next + u16(at + 32)
  }
  return entries
}

async function inflate(packed: Uint8Array<ArrayBuffer>, size: number): Promise<Uint8Array<ArrayBuffer>> {
  const out = new Uint8Array(size)
  const reader = new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader()
  let length = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    // The directory said less than there is: a bomb that lies about its size stops here.
    if (length + value.length > size) {
      void reader.cancel().catch(() => {})
      throw new ProblemError('damaged')
    }
    out.set(value, length)
    length += value.length
  }
  if (length !== size) throw new ProblemError('damaged')
  return out
}

// Every file in the package, unpacked here so the document libraries never unpack anything themselves.
export async function unpack(bytes: Uint8Array<ArrayBuffer>, limits = ZIP_LIMITS): Promise<Parts> {
  try {
    const view = viewOf(bytes)
    const parts: Parts = new Map()
    for (const { name, method, encrypted, packed, size, offset } of zipEntries(bytes, limits)) {
      if (encrypted) throw new ProblemError('encrypted')
      if (name.endsWith('/')) continue
      if (view.getUint32(offset, true) !== LOCAL || (method !== 0 && method !== 8)) throw new ProblemError('damaged')
      const start = offset + 30 + view.getUint16(offset + 26, true) + view.getUint16(offset + 28, true)
      const body = bytes.subarray(start, start + packed)
      if (body.length !== packed || (method === 0 && size !== packed)) throw new ProblemError('damaged')
      parts.set(name, method === 0 ? body : await inflate(body, size))
    }
    return parts
  } catch (error) {
    // A read past the end of a truncated file, or a broken deflate stream.
    throw error instanceof ProblemError ? error : new ProblemError('damaged')
  }
}

const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]
export const isOle = (bytes: Uint8Array) => OLE_MAGIC.every((byte, i) => bytes[i] === byte)

// Office keeps an encrypted docx or xlsx in an OLE2 container, as a stream of this name. Directory
// entries are 128 bytes each and aligned: a UTF-16 name, its length in bytes at 64, a type at 66.
const ENCRYPTED_STREAM = 'EncryptedPackage'
export function isEncryptedPackage(bytes: Uint8Array): boolean {
  if (!isOle(bytes)) return false
  const view = viewOf(bytes)
  const length = (ENCRYPTED_STREAM.length + 1) * 2
  for (let at = 512; at + 128 <= bytes.length; at += 128) {
    if (bytes[at] !== 0x45 || view.getUint16(at + 64, true) !== length || bytes[at + 66] !== 2) continue
    if ([...ENCRYPTED_STREAM].every((char, i) => view.getUint16(at + i * 2, true) === char.charCodeAt(0))) return true
  }
  return false
}

// The parts of a docx or xlsx, or the reason there are none.
export async function openPackage(bytes: Uint8Array<ArrayBuffer>): Promise<Parts> {
  if (isEncryptedPackage(bytes)) throw new ProblemError('encrypted')
  if (!isZip(bytes)) throw new ProblemError('damaged')
  return unpack(bytes)
}
