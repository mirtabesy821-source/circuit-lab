import type { Workspace } from '../../features/experiment/editorGraph.js'
import type { FileAttachment, Session, UserMessage } from './types.js'

type FileReference = Pick<FileAttachment, 'id' | 'name' | 'isImage'> & { experimentPhoto?: true }

const photo = (lab: NonNullable<UserMessage['realLab']>): FileReference => ({
  id: lab.photoFileId,
  name: lab.photoName,
  isImage: true,
  experimentPhoto: true,
})

function* workspacePhotos(workspace?: Workspace) {
  for (const graph of workspace?.graphs ?? []) {
    if (graph.realLab?.photoFileId) {
      yield photo(graph.realLab)
    }
  }
}

/** Include every branch and the manual workspace, including experiments with no chat messages. */
export function* sessionFiles(session: Session): Generator<FileReference> {
  for (const message of session.messages) {
    if (message.role === 'user') {
      yield* message.files
      if (message.realLab?.photoFileId) {
        yield photo(message.realLab)
      }
    } else {
      yield* workspacePhotos(message.workspace)
    }
  }
  yield* workspacePhotos(session.manualWorkspace)
}
