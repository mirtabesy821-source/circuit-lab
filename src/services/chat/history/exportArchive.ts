import * as db from '../db.js'
import type { Session } from '../types.js'
import {
  EXPORT_FORMAT_VERSION,
  MAX_JSON_ENTRY_BYTES,
  type Manifest,
  type SessionIndexEntry,
} from './format.js'
import { INDEX_PATH, MANIFEST_PATH, imagePath, sessionPath } from './paths.js'
import { toIndexEntry, toSessionFile } from './toArchive.js'
import { writeArchive } from './zipWriter.js'
import { sessionFiles } from '../sessionFiles.js'
import { fail } from './errors.js'

const json = (value: unknown) => {
  const data = new Blob([JSON.stringify(value)], { type: 'application/json' })
  if (data.size > MAX_JSON_ENTRY_BYTES) {
    fail('backupEntryTooLarge')
  }
  return data
}

/**
 * 按导出格式生成 ZIP：manifest → 全部会话 JSON → index → 全部图片。没有账号信息，不写 user.json。
 * 只写出本地有原件的图片，每个会话目录各写一份；其他附件只有元数据。
 */
export const exportArchive = async (
  sessions: Iterable<Session> | AsyncIterable<Session>
): Promise<Blob> => {
  const manifest: Manifest = { export_format_version: EXPORT_FORMAT_VERSION }
  const entries = [{ name: MANIFEST_PATH, blob: json(manifest) }]
  const imageEntries: { name: string; blob: Blob }[] = []
  const index: SessionIndexEntry[] = []
  const originals = new Map<string, Blob | undefined>()
  for await (const session of sessions) {
    const images = new Map<string, Blob>()
    for (const file of sessionFiles(session)) {
      if (!file.isImage) {
        continue
      }
      if (!originals.has(file.id)) {
        originals.set(file.id, await db.loadFile(file.id))
      }
      const blob = originals.get(file.id)
      if (blob) {
        images.set(imagePath(session.id, file.id, file.name), blob)
      } else if (file.experimentPhoto) {
        fail('backupMissingExperimentPhoto')
      }
    }
    const data = toSessionFile(session, ({ id, name, isImage }) => {
      const path = imagePath(session.id, id, name)
      return isImage && images.has(path) ? path : null
    })
    entries.push({ name: sessionPath(session.id), blob: json(data) })
    for (const [name, blob] of images) {
      imageEntries.push({ name, blob })
    }
    index.push(toIndexEntry(data))
  }
  entries.push({ name: INDEX_PATH, blob: json(index) })
  return writeArchive(entries.concat(imageEntries))
}
