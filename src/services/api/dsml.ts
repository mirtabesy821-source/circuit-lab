const markerHeads = ['<｜DSML｜', '</｜DSML｜', '<｜｜DSML｜｜', '</｜｜DSML｜｜']
const unsafeKeys = new Set(['__proto__', 'constructor', 'prototype'])

export function dsmlStart(text: string): number {
  return text.search(/<\/?(?:｜DSML｜|｜｜DSML｜｜)/)
}

export function dsmlPrefixLength(text: string): number {
  const start = text.lastIndexOf('<')
  if (start < 0 || text.length - start >= markerHeads[3].length) {
    return 0
  }
  const tail = text.slice(start)
  return markerHeads.some((head) => head.length > tail.length && head.startsWith(tail))
    ? tail.length
    : 0
}

export function parseArgumentJson(source: string): unknown {
  let value: unknown
  try {
    value = JSON.parse(source)
  } catch (error) {
    if (error instanceof SyntaxError) {
      return undefined
    }
    throw error
  }
  // JSON.parse drops duplicate keys. Inspect keys in the validated source before accepting the value.
  const objects: Set<string>[] = []
  for (const token of source.matchAll(/("(?:\\.|[^"\\])*")\s*(:)?|[{}]/gs)) {
    if (token[0] === '{') {
      objects.push(new Set())
    } else if (token[0] === '}') {
      objects.pop()
    } else if (token[2]) {
      const key: string = JSON.parse(token[1])
      const keys = objects[objects.length - 1]
      if (unsafeKeys.has(key) || keys.has(key)) {
        return undefined
      }
      keys.add(key)
    }
  }
  return value
}

export function parseDsmlCalls(
  text: string,
  allowed: ReadonlySet<string>
): { name: string; input: Record<string, unknown> }[] | undefined {
  const source = text.trim().replace(/(<\/?)(｜｜DSML｜｜)(?= ?(?:calls|tool_calls|invoke|parameter)\b)/g, '$1｜DSML｜')
  const envelope = /^<(｜DSML｜(?: ?calls|tool_calls))>/.exec(source)
  if (!envelope) {
    return undefined
  }
  let offset = envelope[0].length
  const read = (pattern: RegExp) => {
    pattern.lastIndex = offset
    const match = pattern.exec(source)
    if (match) {
      offset = pattern.lastIndex
    }
    return match
  }
  const close = /\s*<\/(｜DSML｜(?: ?invoke| ?calls|tool_calls))>/y
  const calls: { name: string; input: Record<string, unknown> }[] = []
  let invoke
  while ((invoke = read(/\s*<(｜DSML｜ ?invoke) name="([\w-]+)">/y))) {
    const name = invoke[2]
    if (!allowed.has(name) || unsafeKeys.has(name)) {
      return undefined
    }
    const input: Record<string, unknown> = {}
    let parameter
    while (
      (parameter = read(/\s*<(｜DSML｜ ?parameter) name="([\w-]+)" string="(true|false)">/y))
    ) {
      const key = parameter[2]
      if (unsafeKeys.has(key) || Object.hasOwn(input, key)) {
        return undefined
      }
      const endTag = '</' + parameter[1] + '>'
      const end = source.indexOf(endTag, offset)
      if (end < 0) {
        return undefined
      }
      const raw = source.slice(offset, end)
      if (dsmlStart(raw) >= 0) {
        return undefined
      }
      const value = parameter[3] === 'true' ? raw : parseArgumentJson(raw)
      if (value === undefined) {
        return undefined
      }
      input[key] = value
      offset = end + endTag.length
    }
    if (read(close)?.[1] !== invoke[1]) {
      return undefined
    }
    calls.push({ name, input })
  }
  if (calls.length === 0 || read(close)?.[1] !== envelope[1] || offset !== source.length) {
    return undefined
  }
  return calls
}
