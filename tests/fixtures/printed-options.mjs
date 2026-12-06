import { paper } from './printed-paper.mjs'

export const optionRegions = {
  A: [0, 0, 490, 470],
  B: [535, 0, 1000, 470],
  C: [0, 525, 490, 1000],
  D: [535, 565, 1000, 1000],
}

// Four independently drawn layouts on shaded paper, with conventional lamp and voltmeter symbols.
export function printedOptions() {
  const { width, height, data, stroke, circle } = paper(417, 317)
  function branch(vertical, fixed, from, to, parts = []) {
    const line = vertical
      ? (a, b, offsetA = 0, offsetB = 0) => stroke(fixed + offsetA, a, fixed + offsetB, b, 2)
      : (a, b, offsetA = 0, offsetB = 0) => stroke(a, fixed + offsetA, b, fixed + offsetB, 2)
    for (const [at, kind] of parts) {
      const half = kind === 'cell' ? 3 : 12
      line(from, at - half)
      if (kind === 'cell') {
        line(at - half, at - half, -11, 11)
        line(at + half, at + half, -6, 6)
      } else if (kind === 'switch') {
        line(at - half, at + 8, 0, -8)
      } else {
        const x = vertical ? fixed : at, y = vertical ? at : fixed
        circle(x, y, half)
        if (kind === 'lamp') {
          stroke(x - 7, y - 7, x + 7, y + 7, 2)
          stroke(x - 7, y + 7, x + 7, y - 7, 2)
        } else {
          stroke(x - 5, y - 5, x, y + 5, 2)
          stroke(x, y + 5, x + 5, y - 5, 2)
        }
      }
      from = at + half
    }
    line(from, to)
  }
  const horizontal = (...args) => branch(false, ...args)
  const vertical = (...args) => branch(true, ...args)

  // A measures the lamp on the inner horizontal branch.
  horizontal(25, 12, 184, [[52, 'lamp'], [146, 'voltmeter']])
  horizontal(77, 86, 184, [[132, 'lamp']])
  horizontal(126, 12, 184, [[54, 'cell'], [128, 'switch']])
  vertical(12, 25, 126); vertical(86, 25, 77); vertical(184, 25, 126)

  // B places the voltmeter on a vertical branch and the cell on the bottom edge.
  horizontal(25, 238, 402, [[276, 'lamp'], [359, 'lamp']])
  horizontal(126, 238, 402, [[271, 'cell'], [357, 'switch']])
  vertical(238, 25, 126); vertical(322, 25, 126, [[77, 'voltmeter']]); vertical(402, 25, 126)

  // C puts a lamp in series with the cell on the lower branch.
  horizontal(185, 13, 184, [[96, 'lamp']])
  horizontal(250, 32, 184, [[112, 'voltmeter']])
  horizontal(301, 13, 184, [[55, 'cell'], [120, 'lamp']])
  vertical(13, 185, 301, [[212, 'switch']]); vertical(32, 250, 301); vertical(184, 185, 301)

  // D has four vertical branches, two of which connect E and V separately across both rails.
  horizontal(196, 244, 404)
  horizontal(306, 244, 404, [[269, 'switch']])
  vertical(244, 196, 306, [[247, 'lamp']])
  vertical(294, 196, 306, [[249, 'cell']])
  vertical(355, 196, 306, [[255, 'voltmeter']])
  vertical(404, 196, 306, [[243, 'lamp']])

  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4
    const gray = data[i] === 255 ? 150 + 35 * x / width + 8 * y / height : 32
    data[i] = data[i + 1] = data[i + 2] = gray
  }
  return { width, height, data }
}
