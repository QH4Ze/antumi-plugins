import { problemOf, type Problem } from '../problem'
import { transferables, type PackedWorkbook } from './packed-sheet'
import { readWorkbook } from './workbook'

export type SheetRequest = { bytes: ArrayBuffer; extension: string; locale: string }
export type SheetResponse = { workbook: PackedWorkbook } | { problem: Problem }

self.addEventListener('message', (event: MessageEvent<SheetRequest>) => {
  const { bytes, extension, locale } = event.data
  const answer = (response: SheetResponse, transfer: Transferable[] = []) => self.postMessage(response, { transfer })
  readWorkbook(new Uint8Array(bytes), extension, locale).then(
    (workbook) => answer({ workbook }, transferables(workbook.sheets)),
    (error: unknown) => answer({ problem: problemOf(error) })
  )
})
