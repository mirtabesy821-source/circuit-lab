import { useEffect, useId, useRef, useState, type DragEvent } from 'react'
import { showToast } from '../../components/base/toastState.js'
import { ensureApiKey } from '../../components/settings/settingsDialogState.js'
import { useTranslate } from '../../i18n/index.js'
import { isImage, resolveMimeType, validateFiles } from '../../services/attachments.js'
import { sendRealLabPhoto, startOfflineRealLab } from '../../services/chat/store.js'
import type { RealLabSymptom } from './editorGraph.js'
import { SYMPTOM_OPTIONS } from './realLab.js'
import ui from './TeachingPanels.module.css'

type StarterKind = 'blank' | 'series' | 'parallel' | 'volt_ampere'

function keepPhotoDropInDialog(event: DragEvent<HTMLDialogElement>) {
  if (event.dataTransfer.types.includes('Files')) {
    event.preventDefault()
    event.stopPropagation()
  }
}

export function RealLabModal({
  open,
  sessionId,
  onClose,
  onOpenChat,
}: {
  open: boolean
  sessionId: string | null
  onClose: () => void
  onOpenChat: () => void
}) {
  const t = useTranslate()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const cameraRef = useRef<HTMLInputElement>(null)
  const headingId = useId()

  const [file, setFile] = useState<File | null>(null)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [symptom, setSymptom] = useState<RealLabSymptom>('all_off')
  const [note, setNote] = useState('')
  const [starter, setStarter] = useState<StarterKind>('parallel')
  const [dragging, setDragging] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) {
      return
    }
    if (open && !dialog.open) {
      dialog.showModal()
    } else if (!open && dialog.open) {
      dialog.close()
    }
  }, [open])

  useEffect(() => {
    if (!file) {
      setPreviewUrl(null)
      return
    }
    const url = URL.createObjectURL(file)
    setPreviewUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [file])

  const acceptPhoto = (picked: File | undefined) => {
    if (!picked) {
      return
    }
    if (!isImage(resolveMimeType(picked))) {
      showToast('请选择实验台的电路照片（PNG/JPG/WEBP）')
      return
    }
    const err = validateFiles([picked], 0)
    if (err) {
      showToast(t(err.key, err.params))
      return
    }
    setFile(picked)
  }

  const handleAiStart = () => {
    if (!file) {
      showToast('请先拍摄或选择一张实验台接线照片')
      return
    }
    if (!ensureApiKey()) {
      onClose()
      return
    }
    const started = sendRealLabPhoto(sessionId, file, symptom, note)
    if (started) {
      setFile(null)
      setNote('')
      onClose()
      onOpenChat()
    }
  }

  const handleOfflineStart = async () => {
    if (!file) {
      showToast('请先拍摄或选择一张实验台接线照片')
      return
    }
    setSubmitting(true)
    try {
      const ok = await startOfflineRealLab(sessionId, file, symptom, note, starter)
      if (ok) {
        setFile(null)
        setNote('')
        onClose()
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className={ui.modal}
      aria-labelledby={headingId}
      onClose={onClose}
      onDragEnter={keepPhotoDropInDialog}
      onDragLeave={keepPhotoDropInDialog}
      onDragOver={keepPhotoDropInDialog}
      onDrop={keepPhotoDropInDialog}
      onClick={(e) => {
        if (e.target === dialogRef.current) {
          onClose()
        }
      }}
      onPaste={(e) => {
        const pasted = Array.from(e.clipboardData.files)[0]
        if (pasted) {
          e.preventDefault()
          acceptPhoto(pasted)
        }
      }}
    >
      <header className={ui.modalHeader}>
        <h2 id={headingId}>拍实验台实物排障 · 虚实数字孪生</h2>
        <button type="button" className={ui.btn} onClick={onClose}>
          关闭
        </button>
      </header>

      <div className={ui.modalBody}>
        <div className={ui.tipsBox}>
          <strong>3 秒拍清口诀：</strong>
          ① 尽量正上方俯拍；② 导线稍微拨开少重叠；③ 露出开关位置与电池正负极。
        </div>

        <div
          className={ui.dropZone}
          data-dragging={dragging}
          onDragOver={(e) => {
            e.preventDefault()
            setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault()
            setDragging(false)
            acceptPhoto(Array.from(e.dataTransfer.files)[0])
          }}
        >
          {previewUrl ? (
            <img className={ui.previewImg} src={previewUrl} alt="已选实验台照片预览" />
          ) : (
            <span className={ui.panelSub}>把实验台照片拖到这里，或点击下方按钮拍照 / 选图</span>
          )}
          <div className={ui.actionRow}>
            <button
              type="button"
              className={ui.btnPrimary}
              onClick={() => cameraRef.current?.click()}
            >
              拍照上传
            </button>
            <button type="button" className={ui.btn} onClick={() => fileRef.current?.click()}>
              从相册 / 电脑选图
            </button>
            {file && (
              <button type="button" className={ui.btn} onClick={() => setFile(null)}>
                清除重选
              </button>
            )}
          </div>
          <input
            ref={cameraRef}
            type="file"
            accept="image/*"
            capture="environment"
            hidden
            onChange={(e) => {
              acceptPhoto(e.target.files?.[0])
              e.target.value = ''
            }}
          />
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              acceptPhoto(e.target.files?.[0])
              e.target.value = ''
            }}
          />
        </div>

        <div className={ui.sectionLabel}>1. 桌面实际出现了什么现象？（必选，用于虚实交叉核对）</div>
        <div className={ui.optionRow} role="group" aria-label="桌面现象选择">
          {SYMPTOM_OPTIONS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={ui.symptomChip}
              aria-pressed={symptom === item.id}
              onClick={() => setSymptom(item.id)}
            >
              {item.short}
            </button>
          ))}
        </div>

        <input
          type="text"
          className={ui.textInput}
          maxLength={120}
          placeholder="可选补充：例如“闭合总开关后 L1 很亮但 L2 不亮”"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />

        <div className={ui.actionRow}>
          <button
            type="button"
            className={ui.btnPrimary}
            disabled={!file || submitting}
            onClick={handleAiStart}
          >
            AI 识图建数字孪生
          </button>
        </div>

        <div className={ui.offlineBox}>
          <div className={ui.actionRow}>
            <span className={ui.panelSub}>机房断网 / 无 API Key？可直接用离线模板对照：</span>
            <select
              className={ui.selectInput}
              aria-label="选择离线起点模板"
              value={starter}
              onChange={(e) => setStarter(e.target.value as StarterKind)}
            >
              <option value="parallel">两灯并联模板</option>
              <option value="series">两灯串联模板</option>
              <option value="volt_ampere">伏安法测电阻</option>
              <option value="blank">空白画布自搭</option>
            </select>
            <button
              type="button"
              className={ui.btn}
              disabled={!file || submitting}
              onClick={handleOfflineStart}
            >
              离线对照建孪生
            </button>
          </div>
        </div>
      </div>
    </dialog>
  )
}
