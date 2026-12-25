const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " }

function decode(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (all, body: string) => {
    if (body[0] !== "#") return ENTITIES[body.toLowerCase()] ?? all
    const code = body[1] === "x" || body[1] === "X" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10)
    return Number.isFinite(code) ? String.fromCodePoint(code) : all
  })
}

type Token = { kind: "text"; value: string } | { kind: "tag"; name: string; close: boolean }

function tokens(html: string): Token[] {
  const out: Token[] = []
  const pattern = /<!--[\s\S]*?-->|<\/?([a-zA-Z][\w:-]*)[^>]*?>|[^<]+/g
  for (let match = pattern.exec(html); match; match = pattern.exec(html)) {
    if (match[0].startsWith("<!--")) continue
    if (match[1]) out.push({ kind: "tag", name: match[1].toLowerCase(), close: match[0].startsWith("</") })
    else out.push({ kind: "text", value: decode(match[0]) })
  }
  return out
}

function prose(value: string): string {
  return value.replace(/\u00a0/g, " ").replace(/[ \t]+\n/g, "\n").replace(/\n[ \t]+/g, "\n").replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim()
}

function cellText(value: string): string {
  return value.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim()
}

/**
 * 激励奖金编辑器里的表格收成纯文本：一行一个表格行，单元格用制表符隔开。
 * 单元格里的换行收成空格，这样运营系统能按行还原，不会再把 Word 的 innerText 空行铺开。
 */
export function plainBonusTerms(html: string): string {
  const blocks: string[] = []
  let text = ""
  let table: string[][] | null = null
  let row: string[] | null = null
  let cell: string | null = null

  function flushText() {
    const value = prose(text)
    text = ""
    if (value) blocks.push(value)
  }

  function pushCell() {
    row?.push(cellText(cell ?? ""))
    cell = null
  }

  function pushRow() {
    if (cell !== null) pushCell()
    if (row) table?.push(row)
    row = null
  }

  function flushTable() {
    pushRow()
    if (table?.length) blocks.push(table.map((line) => line.join("\t")).join("\n"))
    table = null
  }

  for (const token of tokens(html)) {
    if (token.kind === "text") {
      if (cell !== null) cell += token.value
      else if (!table) text += token.value
      continue
    }
    const { name, close } = token
    if (name === "table") {
      if (close) flushTable()
      else { flushText(); table = [] }
      continue
    }
    if (!table) {
      if (name === "br") text += "\n"
      else if (!close && (name === "p" || name === "div" || name === "li") && text && !text.endsWith("\n")) text += "\n"
      continue
    }
    if (name === "tr") {
      if (close) pushRow()
      else { pushRow(); row = [] }
    } else if (name === "td" || name === "th") {
      if (close) pushCell()
      else { if (cell !== null) pushCell(); if (!row) row = []; cell = "" }
    } else if (name === "br" && cell !== null) cell += " "
    else if (!close && cell && (name === "p" || name === "div" || name === "li") && !/\s$/.test(cell)) cell += " "
  }
  flushTable()
  flushText()
  return blocks.join("\n").trim()
}
