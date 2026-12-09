// Tolerant JSON extraction for weak local models.

/** Returns every top-level JSON object/array found in free text, in order. */
export function extractJsonAll(text: string): unknown[] {
  const src = String(text ?? '').replace(/```[a-zA-Z]*\n?/g, '').replace(/```/g, '');
  const out: unknown[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c !== '{' && c !== '[') {
      i++;
      continue;
    }
    const end = matchEnd(src, i);
    if (end > 0) {
      try {
        out.push(JSON.parse(src.slice(i, end + 1)));
        i = end + 1;
        continue;
      } catch {
        /* not valid JSON: try the next opening bracket */
      }
    }
    i++;
  }
  return out;
}

export function extractJson(text: string): unknown | undefined {
  return extractJsonAll(text)[0];
}

/** index of the bracket that closes the one at `start`, string-aware; -1 if none */
function matchEnd(s: string, start: number): number {
  const stack: string[] = [];
  let inStr = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (c === '\\') i++;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') stack.push('}');
    else if (c === '[') stack.push(']');
    else if (c === '}' || c === ']') {
      if (stack.pop() !== c) return -1;
      if (stack.length === 0) return i;
    }
  }
  return -1;
}
