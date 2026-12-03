import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

export function safeHref(value: string) {
  if (/^#(?:village|purchased|listings(?:\/live\/lst_[A-Za-z0-9]+)?)$/.test(value)) return value;
  if (/^\/(?:agent|login)(?:[?#][^\s]*)?$/.test(value)) return value;
  try { const url = new URL(value); return url.protocol === "https:" && !url.username && !url.password ? url.href : ""; }
  catch { return ""; }
}
export function Markdown({ text }: { text: string }) {
  return <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml urlTransform={(url, key) => key === "href" ? safeHref(url) : ""}
    components={{
      a: ({ href, children }) => href ? <a href={href} target={href.startsWith("https:") ? "_blank" : undefined} rel="noopener noreferrer">{children}</a> : <span>{children}</span>,
      img: () => null,
      table: ({ children }) => <div className="markdown-table"><table>{children}</table></div>,
    }}>{text}</ReactMarkdown>;
}
