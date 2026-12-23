import { deflateRawSync } from 'node:zlib'
import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { isEncryptedPackage, openPackage, unpack, zipEntries } from './office-file'
import type { Problem } from './problem'

const zip = (files: Record<string, string>) => new Uint8Array(zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)]))))
const refusal = async (run: () => unknown): Promise<Problem | string> => {
  try { await run() } catch (error) { return error instanceof Error ? error.message : String(error) }
  return 'nothing'
}
// Rewrites a size in the last central directory record, as a hostile archive would.
const claim = (bytes: Uint8Array<ArrayBuffer>, size: number) => {
  const view = new DataView(bytes.buffer)
  let at = bytes.length - 46
  while (view.getUint32(at, true) !== 0x02014b50) at--
  view.setUint32(at + 24, size, true)
  return bytes
}

describe('the ZIP budget', () => {
  it('unpacks what is within it, stored or deflated', async () => {
    const long = 'x'.repeat(200_000)
    const parts = await unpack(zip({ 'a.xml': '你好', 'word/b.xml': long }))
    expect([...parts.keys()]).toEqual(['a.xml', 'word/b.xml'])
    expect(new TextDecoder().decode(parts.get('a.xml'))).toBe('你好')
    expect(parts.get('word/b.xml')?.length).toBe(200_000)
    expect((await unpack(new Uint8Array(zipSync({ a: strToU8('stored') }, { level: 0 })))).get('a')?.length).toBe(6)
  })

  it('refuses by the directory alone, before unpacking', () => {
    const three = zip({ a: 'x'.repeat(60), b: 'x'.repeat(60), c: 'x'.repeat(60) })
    expect(zipEntries(three, { entries: 3, total: 180, entry: 60 })).toHaveLength(3)
    expect(() => zipEntries(three, { entries: 2, total: 180, entry: 60 })).toThrow('tooLarge')
    expect(() => zipEntries(three, { entries: 3, total: 179, entry: 60 })).toThrow('tooLarge')
    expect(() => zipEntries(three, { entries: 3, total: 180, entry: 59 })).toThrow('tooLarge')
    expect(() => zipEntries(claim(zip({ a: 'x' }), 40 * 1024 * 1024))).toThrow('tooLarge')
  })

  it('stops an entry that holds more, or less, than its directory says', async () => {
    expect(await refusal(() => unpack(claim(zip({ a: 'x'.repeat(5_000_000) }), 100)))).toBe('damaged')
    expect(await refusal(() => unpack(claim(zip({ a: 'x'.repeat(100) }), 5000)))).toBe('damaged')
  })

  it('reads the sizes of a ZIP64 archive', () => {
    const body = deflateRawSync(Buffer.from('hello'))
    const central = Buffer.alloc(46 + 1 + 20)
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(body.length, 20); central.writeUInt32LE(0xffffffff, 24)
    central.writeUInt16LE(1, 28); central.writeUInt16LE(20, 30); central.write('a', 46); central.writeUInt16LE(1, 47); central.writeUInt16LE(16, 49); central.writeBigUInt64LE(5n, 51)
    const end = Buffer.alloc(22)
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 10); end.writeUInt32LE(0, 16)
    expect(zipEntries(new Uint8Array(Buffer.concat([central, end])))).toMatchObject([{ name: 'a', size: 5, packed: body.length }])
  })
})

describe('files that cannot be opened', () => {
  // An OLE2 container's directory entry: a UTF-16 name, its length in bytes and a type.
  const container = (name: string, type: number) => {
    const bytes = new Uint8Array(1024)
    bytes.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
    bytes.set(new Uint8Array(Buffer.from(name, 'utf16le')), 640)
    bytes[704] = (name.length + 1) * 2
    bytes[706] = type
    return bytes
  }

  it('tells an encrypted package from another container', async () => {
    expect(isEncryptedPackage(container('EncryptedPackage', 2))).toBe(true)
    expect(isEncryptedPackage(container('EncryptedPackage', 1))).toBe(false)
    expect(isEncryptedPackage(container('WordDocument', 2))).toBe(false)
    expect(isEncryptedPackage(zip({ a: 'EncryptedPackage' }))).toBe(false)
    expect(await refusal(() => openPackage(container('EncryptedPackage', 2)))).toBe('encrypted')
    expect(await refusal(() => openPackage(container('WordDocument', 2)))).toBe('damaged')
  })

  it('calls a truncated, empty or foreign file damaged', async () => {
    const whole = zip({ a: 'x'.repeat(5000), b: 'y' })
    for (const bytes of [whole.slice(0, whole.length - 30), whole.slice(0, 20), new Uint8Array(0), new Uint8Array(strToU8('plain text'))]) expect(await refusal(() => openPackage(bytes))).toBe('damaged')
  })

  it('knows a ZIP whose entries have a password', async () => {
    const bytes = zip({ a: 'x' })
    const at = zipEntriesOffset(bytes)
    bytes[at + 8] = (bytes[at + 8] ?? 0) | 1
    expect(await refusal(() => openPackage(bytes))).toBe('encrypted')
  })
})

function zipEntriesOffset(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer)
  let at = bytes.length - 46
  while (view.getUint32(at, true) !== 0x02014b50) at--
  return at
}
