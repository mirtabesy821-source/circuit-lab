type Owner = { stream?: MediaStream }

let active: Owner | undefined

export class MicrophoneBusyError extends Error {
  override name = 'MicrophoneBusyError'

  constructor() {
    super('麦克风正在使用中，请先结束当前录音或语音对话。')
  }
}

/** Reserve before prompting: a pending browser permission dialog already belongs to its caller. */
export function reserveMicrophone() {
  if (active) {
    throw new MicrophoneBusyError()
  }
  const owner: Owner = {}
  active = owner
  let cancelOpening: (() => void) | undefined

  return {
    open(constraints: MediaStreamConstraints) {
      return new Promise<MediaStream>((resolve, reject) => {
        cancelOpening = () => reject(new DOMException('Microphone request cancelled', 'AbortError'))
        navigator.mediaDevices.getUserMedia(constraints).then(stream => {
          cancelOpening = undefined
          if (active === owner) {
            owner.stream = stream
            resolve(stream)
            return
          }
          // Permission can arrive after cancellation and after another caller has connected.
          const inUse = active?.stream?.getTracks()
          for (const track of stream.getTracks()) {
            if (!inUse?.includes(track)) {
              track.stop()
            }
          }
        }, reject)
      })
    },
    release() {
      if (active !== owner) {
        return
      }
      active = undefined
      cancelOpening?.()
      cancelOpening = undefined
      for (const track of owner.stream?.getTracks() ?? []) {
        track.stop()
      }
    },
  }
}
