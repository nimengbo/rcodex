import * as React from "react"
import { decodeLinkText, splitGroupHtmlLinks } from "@/lib/office-html-preview"

/**
 * 办公视角安全轻量 Markdown 渲染器（纯 React JSX 节点输出，零 HTML 字符串注入）。
 * 支持标题、粗体、行内代码、代码块、无序/有序列表与基础表格，用于 AI 回复与协作群消息可读性提升。
 */

function renderPlainInline(text: string, keyPrefix: string): React.ReactNode[] {
  const tokens = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g)
  return tokens.map((tok, idx) => {
    if (tok.startsWith("**") && tok.endsWith("**") && tok.length > 4) {
      return (
        <strong key={`${keyPrefix}-b-${idx}`} className="font-semibold text-[var(--office-fg)]">
          {tok.slice(2, -2)}
        </strong>
      )
    }
    if (tok.startsWith("`") && tok.endsWith("`") && tok.length > 2) {
      return (
        <code
          key={`${keyPrefix}-c-${idx}`}
          className="rounded bg-[var(--office-card)] px-1 py-0.5 font-mono text-[12px] text-[var(--office-fg)]"
        >
          {tok.slice(1, -1)}
        </code>
      )
    }
    return <React.Fragment key={`${keyPrefix}-t-${idx}`}>{tok}</React.Fragment>
  })
}

export function OfficeSafeMarkdown({ content, renderLink }: { content: string; renderLink?: (index: number) => React.ReactNode }) {
  const renderInline = (text: string, key: string) => {
    if (!renderLink) return renderPlainInline(text, key)
    return splitGroupHtmlLinks(text).map((part, i) => {
      const id = key + "-" + i
      return typeof part === "number" ? <React.Fragment key={id}>{renderLink(part)}</React.Fragment>
        : renderPlainInline(part, id)
    })
  }
  const blocks = React.useMemo(() => {
    const lines = String(content ?? "").replace(/\r\n/g, "\n").split("\n")
    const out: Array<
      | { type: "code"; text: string }
      | { type: "heading"; level: number; text: string }
      | { type: "ul"; items: string[] }
      | { type: "ol"; items: string[] }
      | { type: "table"; headers: string[]; rows: string[][] }
      | { type: "p"; text: string }
    > = []

    let i = 0
    while (i < lines.length) {
      const line = lines[i] ?? ""
      if (line.trim().startsWith("```")) {
        const buf: string[] = []
        i += 1
        while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
          buf.push(lines[i] ?? "")
          i += 1
        }
        i += 1
        out.push({ type: "code", text: buf.join("\n") })
        continue
      }

      const trimmed = line.trim()
      if (!trimmed) {
        i += 1
        continue
      }

      const hMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed)
      if (hMatch) {
        out.push({ type: "heading", level: hMatch[1]!.length, text: hMatch[2]! })
        i += 1
        continue
      }

      // 简单 Markdown 表格
      if (
        trimmed.includes("|") &&
        i + 1 < lines.length &&
        /^\|?\s*[:-]+\s*(\|\s*[:-]+\s*)+\|?$/.test((lines[i + 1] ?? "").trim())
      ) {
        const parseRow = (r: string) =>
          r
            .trim()
            .replace(/^\||\|$/g, "")
            .split("|")
            .map((cell) => cell.trim())
        const headers = parseRow(trimmed)
        i += 2
        const rows: string[][] = []
        while (i < lines.length && (lines[i] ?? "").includes("|") && (lines[i] ?? "").trim()) {
          rows.push(parseRow(lines[i]!))
          i += 1
        }
        out.push({ type: "table", headers, rows })
        continue
      }

      if (/^[-*•]\s+/.test(trimmed)) {
        const items: string[] = []
        while (i < lines.length && /^[-*•]\s+/.test((lines[i] ?? "").trim())) {
          items.push((lines[i] ?? "").trim().replace(/^[-*•]\s+/, ""))
          i += 1
        }
        out.push({ type: "ul", items })
        continue
      }

      if (/^\d+[.)、]\s+/.test(trimmed)) {
        const items: string[] = []
        while (i < lines.length && /^\d+[.)、]\s+/.test((lines[i] ?? "").trim())) {
          items.push((lines[i] ?? "").trim().replace(/^\d+[.)、]\s+/, ""))
          i += 1
        }
        out.push({ type: "ol", items })
        continue
      }

      const para: string[] = [line]
      i += 1
      while (i < lines.length) {
        const peek = (lines[i] ?? "").trim()
        if (
          !peek ||
          peek.startsWith("```") ||
          /^#{1,3}\s+/.test(peek) ||
          /^[-*•]\s+/.test(peek) ||
          /^\d+[.)、]\s+/.test(peek)
        ) {
          break
        }
        para.push(lines[i]!)
        i += 1
      }
      out.push({ type: "p", text: para.join("\n") })
    }
    return out
  }, [content])

  return (
    <div className="flex flex-col gap-2 text-[13px] leading-[1.68] text-[var(--office-fg)]">
      {blocks.map((block, idx) => {
        const key = `md-${idx}`
        if (block.type === "code") {
          return (
            <pre
              key={key}
              className="overflow-x-auto rounded-xl bg-[var(--office-card)] px-3 py-2.5 font-mono text-[12px] leading-relaxed text-[var(--office-fg)]"
            >
              <code>{renderLink ? decodeLinkText(block.text) : block.text}</code>
            </pre>
          )
        }
        if (block.type === "heading") {
          return (
            <div
              key={key}
              className={
                block.level === 1
                  ? "pt-1 text-[15px] font-semibold"
                  : "pt-0.5 text-[13px] font-semibold"
              }
            >
              {renderInline(block.text, key)}
            </div>
          )
        }
        if (block.type === "ul") {
          return (
            <ul key={key} className="list-disc space-y-1 pl-4">
              {block.items.map((item, j) => (
                <li key={`${key}-${j}`}>{renderInline(item, `${key}-${j}`)}</li>
              ))}
            </ul>
          )
        }
        if (block.type === "ol") {
          return (
            <ol key={key} className="list-decimal space-y-1 pl-4">
              {block.items.map((item, j) => (
                <li key={`${key}-${j}`}>{renderInline(item, `${key}-${j}`)}</li>
              ))}
            </ol>
          )
        }
        if (block.type === "table") {
          return (
            <div key={key} className="overflow-x-auto rounded-xl border border-[var(--office-hairline)]">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="bg-[var(--office-card)] text-left text-[var(--office-fg-secondary)]">
                    {block.headers.map((h, j) => (
                      <th key={`${key}-h-${j}`} className="px-2.5 py-1.5 font-semibold whitespace-nowrap">
                        {renderInline(h, `${key}-h-${j}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--office-hairline)]">
                  {block.rows.map((row, rIdx) => (
                    <tr key={`${key}-r-${rIdx}`}>
                      {row.map((cell, cIdx) => (
                        <td key={`${key}-c-${rIdx}-${cIdx}`} className="px-2.5 py-1.5 whitespace-nowrap">
                          {renderInline(cell, `${key}-c-${rIdx}-${cIdx}`)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
        return (
          <p key={key} className="whitespace-pre-wrap">
            {renderInline(block.text, key)}
          </p>
        )
      })}
    </div>
  )
}
