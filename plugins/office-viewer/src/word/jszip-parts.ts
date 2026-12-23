import type { Parts } from '../office-file'

// Stands in for jszip inside docx-preview: the parts are unpacked already, within limits jszip does
// not know. It has what docx-preview reads with, and nothing to write.
const read = {
  string: (bytes: Uint8Array<ArrayBuffer>) => new TextDecoder().decode(bytes),
  blob: (bytes: Uint8Array<ArrayBuffer>) => new Blob([bytes]),
  uint8array: (bytes: Uint8Array<ArrayBuffer>) => bytes
}

export default {
  async loadAsync(parts: Parts) {
    const files = [...parts].map(([name, bytes]) => [name, { async: async (type: keyof typeof read) => read[type](bytes) }] as const)
    return { files: Object.fromEntries(files) }
  }
}
