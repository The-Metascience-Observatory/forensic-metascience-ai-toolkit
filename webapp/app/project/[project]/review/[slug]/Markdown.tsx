"use client";

import ReactMarkdown from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";

/** Markdown as GitHub would show it: tables, and the raw HTML tables the
 *  repo READMEs use. The HTML is parsed and then sanitized (GitHub's own
 *  allow-list), so a script or an event handler in a README never runs. */
export function Markdown({ children, className, imageSrc }: {
  children: string; className?: string;
  /** Where a relative image path of the document loads from; `null` drops the image. */
  imageSrc?: (src: string) => string | null;
}) {
  return (
    <div className={`md${className ? ` ${className}` : ""}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeRaw, rehypeSanitize]}
        components={{
          a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
          ...(imageSrc ? {
            img: ({ node: _node, src, alt, ...props }) => {
              const to = typeof src === "string" ? imageSrc(src) : null;
              // eslint-disable-next-line @next/next/no-img-element -- a file of the paper's repository
              return to ? <img {...props} src={to} alt={alt || ""} loading="lazy" /> : <em>[image: {alt || String(src || "")}]</em>;
            },
          } : {}),
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
