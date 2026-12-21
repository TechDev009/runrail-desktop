import { useState } from "react"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"

function safeHref(href: string | undefined): string | undefined {
  if (href === undefined) return undefined
  const trimmed = href.trim()
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://") || trimmed.startsWith("mailto:")) return trimmed
  return undefined
}

function CodeBlock({ className, children }: { readonly className?: string; readonly children: React.ReactNode }) {
  const [copied, setCopied] = useState(false)
  const text = String(children).replace(/\n$/, "")
  const lang = /language-([A-Za-z0-9_+-]+)/.exec(className ?? "")?.[1]
  const copy = (): void => {
    void navigator.clipboard?.writeText(text).then(
      () => {
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1_500)
      },
      () => undefined,
    )
  }
  return (
    <div className="ph-code-wrap">
      <div className="ph-code-head">
        <span className="ph-muted">{lang ?? "code"}</span>
        <button type="button" className="ph-copy-btn" onClick={copy}>
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="ph-pre">
        <code>{text}</code>
      </pre>
    </div>
  )
}

/**
 * Renders assistant Markdown/GFM safely on the phone using the existing
 * react-markdown + remark-gfm dependencies (zero extra bundle deps).
 */
export function Markdown({ text }: { readonly text: string }) {
  return (
    <div className="ph-md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a({ href, children }) {
            const safe = safeHref(href)
            if (safe === undefined) return <span>{children}</span>
            return (
              <a href={safe} target="_blank" rel="noopener noreferrer">
                {children}
              </a>
            )
          },
          pre({ children }) {
            return <>{children}</>
          },
          code({ className, children }) {
            const isBlock = (className?.includes("language-") ?? false) || String(children).includes("\n")
            if (isBlock) return <CodeBlock className={className}>{children}</CodeBlock>
            return <code className="ph-inline-code">{children}</code>
          },
          table({ children }) {
            return (
              <div className="ph-table-wrap">
                <table>{children}</table>
              </div>
            )
          },
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  )
}
