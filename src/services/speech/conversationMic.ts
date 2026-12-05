import { getAbortReason, throwIfAborted } from '../../utils/abort.js'
import { encodeWav, SAMPLE_RATE } from './recorder.js'

type MicEvents = {
  onSpeechStart: () => void
  onUtterance: (wav: Blob) => void
  onError: (error: Error) => void
}

// Each 512-sample frame is 32 ms. Keep the beginning of soft consonants and a short tail.
const FRAME = 512
const PREROLL_FRAMES = 6
const ONSET_FRAMES = 2
const PAUSE_FRAMES = 22
const TAIL_FRAMES = 3
const MAX_UTTERANCE_SECONDS = 110

function segmentSpeech({ onSpeechStart, onUtterance, onError }: MicEvents) {
  let noise = 0.003
  let active = false
  let onset = 0
  let quiet = 0
  let frames: Float32Array[] = []

  return (samples: Float32Array) => {
    let energy = 0
    for (const value of samples) {
      energy += value * value
    }
    const rms = Math.sqrt(energy / samples.length)
    frames.push(new Float32Array(samples))
    if (!active) {
      if (frames.length > PREROLL_FRAMES) {
        frames.shift()
      }
      if (rms < Math.max(0.012, noise * 3)) {
        noise += 0.05 * (rms - noise)
        onset = 0
        return
      }
      if (++onset < ONSET_FRAMES) {
        return
      }
      active = true
      onSpeechStart()
      return
    }

    if (rms >= Math.max(0.007, noise * 1.7)) {
      quiet = 0
      if (frames.length * FRAME >= MAX_UTTERANCE_SECONDS * SAMPLE_RATE) {
        onError(new Error(`单次发言最长 ${MAX_UTTERANCE_SECONDS} 秒，本句已取消。请缩短提问后重新开始语音对话。`))
        return
      }
    } else {
      quiet++
    }
    if (quiet < PAUSE_FRAMES) {
      return
    }
    const wav = encodeWav(frames, (frames.length - quiet + TAIL_FRAMES) * FRAME)
    frames = []
    active = false
    quiet = 0
    onset = 0
    onUtterance(wav)
  }
}

export async function openConversationMic(events: MicEvents, signal: AbortSignal): Promise<{ close: () => void }> {
  throwIfAborted(signal)
  if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === 'undefined') {
    throw new Error('当前页面无法使用麦克风，请通过 HTTPS 或 localhost 打开语音对话。')
  }
  const context = new AudioContext({ sampleRate: SAMPLE_RATE })
  let stream: MediaStream | undefined
  let source: MediaStreamAudioSourceNode | undefined
  let processor: ScriptProcessorNode | undefined
  let track: MediaStreamTrack | undefined
  let ready = false
  let closed = false
  let rejectOpening!: (reason: unknown) => void
  const interrupted = new Promise<never>((_, reject) => { rejectOpening = reject })

  function close() {
    if (closed) {
      return
    }
    closed = true
    signal.removeEventListener('abort', onAbort)
    context.removeEventListener('statechange', onStateChange)
    track?.removeEventListener('ended', onEnded)
    for (const item of stream?.getTracks() ?? []) {
      item.stop()
    }
    if (processor) {
      processor.onaudioprocess = null
      processor.disconnect()
    }
    source?.disconnect()
    if (context.state !== 'closed') {
      void context.close().catch((error: unknown) => {
        // eslint-disable-next-line no-console
        console.error('[speech] 关闭麦克风音频上下文失败', error)
      })
    }
  }
  function onAbort() {
    close()
    if (!ready) {
      rejectOpening(getAbortReason(signal))
    }
  }
  function fail(error: Error) {
    if (!closed) {
      close()
      if (ready) {
        events.onError(error)
      } else {
        rejectOpening(error)
      }
    }
  }
  function onEnded() {
    fail(new Error('麦克风采集已中断，请检查设备后重新开始语音对话。'))
  }
  function onStateChange() {
    if (ready && context.state !== 'running') {
      onEnded()
    }
  }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    // Resume during the user's click; the permission dialog may outlive that activation.
    const resume = context.state === 'running' ? Promise.resolve() : context.resume()
    const permission = navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    }).then(granted => {
      if (closed) {
        for (const item of granted.getTracks()) {
          item.stop()
        }
        return
      }
      stream = granted
      track = granted.getAudioTracks()[0]
      if (!track || track.readyState === 'ended') {
        throw new Error('没有可用的麦克风音轨。')
      }
      track.addEventListener('ended', onEnded)
      source = context.createMediaStreamSource(granted)
    })
    await Promise.race([Promise.all([resume, permission]), interrupted])
    throwIfAborted(signal)
    if (!source || closed || context.state !== 'running' || context.sampleRate !== SAMPLE_RATE) {
      throw new Error('无法启动 16 kHz 麦克风采集，请重新开始语音对话。')
    }
    processor = context.createScriptProcessor(FRAME, 1, 1)
    const process = segmentSpeech({ ...events, onError: fail })
    processor.onaudioprocess = event => {
      if (!closed) {
        process(event.inputBuffer.getChannelData(0))
      }
    }
    source.connect(processor)
    // The processor needs a destination to tick; its output buffer stays silent.
    processor.connect(context.destination)
    context.addEventListener('statechange', onStateChange)
    ready = true
    return { close }
  } catch (error) {
    close()
    throw error
  }
}
