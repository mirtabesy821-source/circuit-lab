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

export function meteredRheostatPaper() {
  const photo = paper(480, 280)
  const { stroke, circle } = photo
  const voltmeter = (x, y, r) => {
    circle(x, y, r)
    stroke(x - 5, y - 5, x, y + 5, 1)
    stroke(x, y + 5, x + 5, y - 5, 1)
  }
  const resistor = (x, y) => {
    stroke(x - 5, y - 13, x + 5, y - 13, 2)
    stroke(x + 5, y - 13, x + 5, y + 13, 2)
    stroke(x + 5, y + 13, x - 5, y + 13, 2)
    stroke(x - 5, y + 13, x - 5, y - 13, 2)
  }
  stroke(130, 43, 261, 43)
  circle(274, 43, 13)
  stroke(270, 48, 274, 37, 1)
  stroke(274, 37, 278, 48, 1)
  stroke(272, 44, 276, 44, 1)
  stroke(287, 43, 414, 43)
  stroke(130, 43, 130, 63, 2)
  circle(130, 65, 2)
  stroke(130, 65, 141, 84, 2)
  stroke(130, 84, 130, 127, 2)
  stroke(115, 127, 145, 127, 2)
  stroke(122, 139, 138, 139, 2)
  stroke(130, 139, 130, 243, 2)
  stroke(199, 43, 199, 131)
  voltmeter(199, 143, 12)
  stroke(199, 155, 199, 243)
  stroke(360, 43, 360, 63, 2)
  resistor(360, 76)
  stroke(360, 89, 360, 167, 2)
  resistor(360, 180)
  stroke(360, 193, 360, 243, 2)
  stroke(328, 180, 354, 180, 2)
  stroke(348, 176, 354, 180, 2)
  stroke(348, 184, 354, 180, 2)
  stroke(328, 180, 328, 208, 2)
  stroke(328, 208, 360, 208, 2)
  stroke(130, 243, 414, 243)
  stroke(360, 116, 414, 116)
  stroke(414, 43, 414, 65)
  voltmeter(414, 76, 11)
  stroke(414, 87, 414, 168)
  voltmeter(414, 180, 12)
  stroke(414, 192, 414, 243)
  return photo
}
