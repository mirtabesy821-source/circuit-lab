import { throwIfAborted } from '../../utils/abort.js'
import { ApiError } from '../api/client.js'
import { getFileViewType } from '../attachments.js'
import { getContextRounds } from './reply.js'
import type { FileAttachment, Message, UserMessage } from './types.js'

/** One reply can use the same original in the reading, tool and answer rounds. */
export function localRequestFiles(load: (id: string) => Promise<Blob | undefined>) {
  const originals = new Map<string, File>()
  return {
    async prepare(question: UserMessage, history: Message[], signal: AbortSignal) {
      for (const user of [question, ...getContextRounds(history).map(([message]) => message)]) {
        for (const file of user.files) {
          throwIfAborted(signal)
          if (originals.has(file.id)) {
            continue
          }
          const blob = await load(file.id)
          throwIfAborted(signal)
          if (blob) {
            originals.set(file.id, new File([blob], file.name, {
              type: blob.type || file.mimeType || getFileViewType(file.name),
            }))
          } else if (user === question) {
            throw new ApiError('protocol', { key: 'customAttachmentMissing', params: { name: file.name } })
          }
        }
      }
    },
    reference: (file: FileAttachment) => originals.has(file.id) ? file.id : null,
    async resolve(id: string) {
      const file = originals.get(id)
      if (!file) {
        throw new Error('Missing local attachment')
      }
      return file
    },
  }
}
