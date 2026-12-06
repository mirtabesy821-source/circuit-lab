import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'

const src = new URL('../src/', import.meta.url).href
globalThis.__API_ORIGIN__ = ''
const loader = registerHooks({
  resolve(id, context, next) {
    if (context.parentURL?.startsWith(src) && id.startsWith('.') && id.endsWith('.js')) {
      return next(id.slice(0, -3) + '.ts', context)
    }
    return next(id, context)
  },
  load(url, context, next) {
    if (url === src + 'services/chat/db.ts') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
        export const originals = new Map(), stagedFiles = new Map(), stagedSessions = []
        export async function loadFile(id) { return originals.get(id) }
        export async function addStagingSessions(items) { stagedSessions.push(...items) }
        export async function saveStagingFiles(items) {
          for (const item of items) stagedFiles.set(item.id, item.blob)
        }
        export async function updateStagingFileTypes(types, sessionIds) {
          for (const s of stagedSessions.filter(s => sessionIds.has(s.id))) {
            for (const m of s.messages) for (const f of m.files ?? []) f.mimeType = types.get(f.id) ?? ''
          }
        }
      `,
      }
    }
    if (url === src + 'services/api/client.ts' || url === src + 'services/chat/history/errors.ts') {
      return {
        format: 'module',
        shortCircuit: true,
        source: stripTypeScriptTypes(readFileSync(new URL(url), 'utf8'), { mode: 'transform' }),
      }
    }
    return next(url, context)
  },
})
const { exportArchive } = await import('../src/services/chat/history/exportArchive.ts')
const { importArchive } = await import('../src/services/chat/history/importArchive.ts')
const { readSessionFile } = await import('../src/services/chat/history/schema.ts')
const { toSessionFile } = await import('../src/services/chat/history/toArchive.ts')
const { toLocalSession } = await import('../src/services/chat/history/toLocal.ts')
const { writeArchive } = await import('../src/services/chat/history/zipWriter.ts')
const { readArchive, readEntry } = await import('../src/services/chat/history/zipReader.ts')
const { originals, stagedFiles, stagedSessions } = await import('../src/services/chat/db.ts')
const { templateWorkspace, newPiece, editablePosition } =
  await import('../src/features/experiment/editorGraph.ts')
const { routingSheet } = await import('../src/features/experiment/wireRoute.ts')
const { layoutWireDrag } = await import('../src/features/experiment/dragLayout.ts')
const { composeCircuit } = await import('../src/features/experiment/circuitTools.ts')
const { currentInquiryExample } = await import('../src/features/experiment/guidedInquiry.ts')
const { readWorkspace } = await import('../src/services/chat/history/workspace.ts')
const { getVisibleMessages } = await import('../src/services/chat/branches.ts')
loader.deregister()
delete globalThis.__API_ORIGIN__

test('archives preserve the original inquiry problem and the first two judgments', () => {
  const graph = currentInquiryExample()
  graph.inquiry.answers = ['A 测干路', '0.50 = 0.20 + I₂']
  const ws = { active: 0, version: 1, graphs: [graph] }
  assert.deepEqual(readWorkspace(JSON.parse(JSON.stringify(ws))), ws)
})

const workspace = templateWorkspace({
  action: 'compare_experiments',
  circuits: ['two_lamps_series', 'two_lamps_parallel'],
  switchPosition: 'main',
})
workspace.active = 1
const photo = {
  photoFileId: 'bench',
  photoName: '桌面.png',
  symptom: 'all_off',
  symptomNote: '检查灯座',
}
const graph = workspace.graphs[1]
graph.parts.find(p => p.kind === 'switch').bladeBelow = true
graph.parts.push({ ...newPiece('voltmeter', 'V', { x: 120, y: 140 }), meterPolarity: 'unmarked' })
graph.realLab = {
  ...photo,
  stage: 'hardware_check',
  baseline: structuredClone({ parts: graph.parts, wires: graph.wires }),
}
graph.inquiry = {
  question: '哪盏灯亮？',
  options: ['L1', 'L2'],
  prediction: {
    choice: 'L1',
    submittedAt: 1,
    beforeLitLamps: [],
    beforeClosed: { S: true },
  },
}
const session = {
  id: 'lesson',
  title: '自由搭建',
  createdAt: 0,
  updatedAt: 1,
  messages: [],
  rootMessageId: null,
  manualWorkspace: workspace,
}
const png = new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], { type: 'image/png' })

test('ZIP round trip restores all canvas options and the selected reply branch', async () => {
  originals.set('bench', png)
  const reply = {
    role: 'assistant',
    blocks: [],
    prefix: false,
    model: null,
    status: 'done',
    createdAt: 0,
  }
  const branch = {
    ...session,
    id: 'ai',
    rootMessageId: 'q',
    manualWorkspace: undefined,
    messages: [
      {
        id: 'q',
        role: 'user',
        parentId: null,
        selectedChildId: 'older',
        createdAt: 0,
        content: '实验',
        realLab: photo,
        files: [
          {
            id: 'bench',
            serverId: null,
            isImage: true,
            name: photo.photoName,
            size: png.size,
            mimeType: png.type,
          },
        ],
      },
      {
        ...reply,
        id: 'older',
        parentId: 'q',
        workspace,
        photoTiming: { requestsToDrawing: 0, totalMs: 85 },
      },
      { ...reply, id: 'newer', parentId: 'q', workspace: { ...workspace, active: 0 } },
    ],
  }
  const archive = await exportArchive([session, branch])
  await importArchive(new File([archive], 'test.zip'))
  const [manual, ai] = stagedSessions
  assert.deepEqual(manual.manualWorkspace, JSON.parse(JSON.stringify(workspace)))
  assert.deepEqual(ai.messages[0].realLab, photo)
  assert.deepEqual(getVisibleMessages(ai).at(-1).workspace, manual.manualWorkspace)
  assert.deepEqual(ai.messages[1].photoTiming, branch.messages[1].photoTiming)
  assert.equal(ai.messages[2].workspace.active, 0)
  assert.deepEqual(await stagedFiles.get('bench').arrayBuffer(), await png.arrayBuffer())
})

test('offline-only experiments retain photo bytes and reject a ZIP missing the referenced image', async () => {
  originals.set('bench', png)
  const archive = new File([await exportArchive([session])], 'offline.zip')
  const withoutPhotos = []
  let photoPath
  for await (const entry of readArchive(archive)) {
    if (entry.path.endsWith('.png')) {
      photoPath = entry.path
      assert.deepEqual(await (await readEntry(entry)).arrayBuffer(), await png.arrayBuffer())
    } else {
      withoutPhotos.push({ name: entry.path, blob: await readEntry(entry) })
    }
  }
  assert.equal(photoPath, 'chat_sessions/lesson_files/bench_桌面.png')
  const missing = new File([await writeArchive(withoutPhotos)], 'missing.zip')
  await assert.rejects(importArchive(missing), { key: 'backupInvalidFiles' })
  originals.delete('bench')
  await assert.rejects(exportArchive([session]), { key: 'backupMissingExperimentPhoto' })
})

test('legacy v3 conversations load, and invalid circuit workspaces are rejected at import', () => {
  const legacy = toSessionFile({ ...session, manualWorkspace: undefined }, () => null)
  assert.deepEqual(toLocalSession(readSessionFile(legacy)).session.messages, [])
  const saved = toSessionFile(session, () => null)
  for (const change of [
    (w) => {
      w.active = w.graphs.length
    },
    (w) => {
      w.graphs[0].parts[0].x = Number.MAX_SAFE_INTEGER + 1
    },
    (w) => {
      w.graphs[0].parts[0].kind = 'unknown'
    },
    (w) => {
      w.graphs[0].wires[0][1] = 'missing.z'
    },
    (w) => {
      w.graphs[1].inquiry.prediction.beforeClosed.S = 'closed'
    },
  ]) {
    const invalid = JSON.parse(JSON.stringify(saved))
    change(invalid.circuit_workspace)
    assert.throws(() => readSessionFile(invalid), { name: 'BackupError' })
  }
})

test('restore generated junctions beyond the manual add-part and identifier limits', () => {
  const branches = Array.from({ length: 6 }, (_, row) =>
    Array.from({ length: 4 }, (_, col) => ({
      kind: 'rheostat',
      id: row === 0 && col === 0 ? 'R'.repeat(36) : `R${row}_${col}`,
      rheostatMode: 'right_fixed',
    }))
  )
  const composed = composeCircuit({ title: '实验组', branches, trunk: [{ kind: 'cell', id: 'E' }] })
  const tall = composeCircuit({
    title: '并联测量',
    branches: [[{ kind: 'lamp', id: 'L' }]],
    trunk: [{ kind: 'cell', id: 'E' }],
    voltmeters: Array.from({ length: 170 }, (_, i) => ({ id: `V${i}`, across: 'parallel' })),
  })
  assert.ok(composed.parts.length > 80)
  assert.ok(composed.parts.some((p) => p.id.length > 36))
  assert.ok(tall.parts.some((p) => p.y > 16384))
  const manualWorkspace = { active: 0, version: 1, graphs: [composed, tall] }
  const saved = toSessionFile({ ...session, manualWorkspace }, () => null)
  assert.deepEqual(
    toLocalSession(readSessionFile(JSON.parse(JSON.stringify(saved)))).session.manualWorkspace,
    JSON.parse(JSON.stringify(manualWorkspace))
  )
})

test('export refuses a JSON entry larger than the v3 reader accepts', async () => {
  const oversized = { ...session, manualWorkspace: undefined, title: 'A'.repeat(16 * 1024 * 1024) }
  await assert.rejects(exportArchive([oversized]), { key: 'backupEntryTooLarge' })
})

test('a sparse canvas extended with the keyboard retains its edited coordinates', () => {
  let parts = [newPiece('cell', 'E', { x: 100, y: 80 })]
  for (let i = 0; i < 3300; i++) {
    const [part] = parts
    const sheet = routingSheet(parts)
    const point = editablePosition(
      { x: part.x + 5, y: part.y },
      part.kind,
      part.rotation,
      sheet.width,
      sheet.height
    )
    const moved = { ...part, ...point }
    const bounds = routingSheet([...parts, moved])
    parts = layoutWireDrag(parts, [], moved, bounds.height, bounds.width)
  }
  assert.equal(parts[0].x, 16600)
  const graph = { title: '键盘编辑', parts, wires: [], checked: false }
  const fractional = { ...graph, parts: [{ ...parts[0], y: 85.5 }] }
  const manualWorkspace = { active: 0, version: 1, graphs: [graph, fractional] }
  const saved = toSessionFile({ ...session, manualWorkspace }, () => null)
  assert.deepEqual(
    toLocalSession(readSessionFile(JSON.parse(JSON.stringify(saved)))).session.manualWorkspace,
    manualWorkspace
  )
})
