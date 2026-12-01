export function paper(width = 510, height = 310) {
  const data = new Uint8ClampedArray(width * height * 4).fill(255)
  function stroke(x, y, u, v, size = 3, color = 0) {
    const dx = u - x,
      dy = v - y,
      squared = dx * dx + dy * dy
    for (
      let py = Math.max(0, Math.floor(Math.min(y, v) - size));
      py <= Math.min(height - 1, Math.max(y, v) + size);
      py++
    ) {
      for (
        let px = Math.max(0, Math.floor(Math.min(x, u) - size));
        px <= Math.min(width - 1, Math.max(x, u) + size);
        px++
      ) {
        const t = squared ? Math.max(0, Math.min(1, ((px - x) * dx + (py - y) * dy) / squared)) : 0
        if (Math.hypot(px - x - t * dx, py - y - t * dy) <= size / 2)
          data.fill(color, (py * width + px) * 4, (py * width + px) * 4 + 3)
      }
    }
  }
  function circle(x, y, r) {
    for (let i = 0; i < 90; i++) {
      const a = (i * Math.PI) / 45,
        b = ((i + 1) * Math.PI) / 45
      stroke(x + r * Math.cos(a), y + r * Math.sin(a), x + r * Math.cos(b), y + r * Math.sin(b))
    }
  }
  return { width, height, data, stroke, circle }
}

export function schematic(lamps) {
  const p = paper()
  const { stroke, circle } = p
  stroke(40, 70, 150, 70)
  stroke(150, 56, 150, 84)
  stroke(168, 49, 168, 91)
  stroke(168, 70, 237, 70)
  stroke(237, 48, 275, 70)
  circle(275, 70, 8)
  stroke(283, 70, 470, 70)
  stroke(40, 70, 40, 230)
  stroke(470, 70, 470, 230)
  let end = 40
  for (const x of lamps) {
    stroke(end, 230, x - 22, 230)
    circle(x, 230, 22)
    stroke(x - 12, 218, x + 12, 242)
    stroke(x - 12, 242, x + 12, 218)
    end = x + 22
  }
  stroke(end, 230, 470, 230)
  return p
}

export function threeLampPaper() {
  const photo = schematic([150, 220, 290])
  photo.stroke(185, 230, 185, 152)
  photo.stroke(185, 152, 470, 152)
  photo.stroke(40, 230, 40, 274)
  photo.stroke(40, 274, 255, 274)
  photo.stroke(255, 274, 255, 230)
  return photo
}
