import { Fragment, useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { ExportBlock, Part, Snapshot } from "./exportPage";
import "./print.css";

function Inline({ parts }: { parts: Part[] }) {
  return parts.map(({ text, href, marks }, index) => {
    let child: ReactNode = text;
    if (marks?.code) child = <code>{child}</code>;
    if (marks?.bold) child = <strong>{child}</strong>;
    if (marks?.italic) child = <em>{child}</em>;
    if (marks?.underline) child = <u>{child}</u>;
    if (marks?.strike || marks?.strikethrough) child = <s>{child}</s>;
    if (href) child = <a href={href}>{child}</a>;
    return <Fragment key={index}>{child}</Fragment>;
  });
}

function Block({ block }: { block: ExportBlock }) {
  switch (block.kind) {
    case "text": {
      const content = <Inline parts={block.parts} />;
      if (block.level) {
        const Heading = (["h2", "h3", "h4", "h5", "h6", "h6"] as const)[block.level - 1];
        return <Heading>{content}</Heading>;
      }
      if (block.quote) return <blockquote>{block.prefix && <strong>{block.prefix}<br /></strong>}{content}</blockquote>;
      return <p>{content}</p>;
    }
    case "code": return <pre><code>{block.text}</code></pre>;
    case "rule": return <hr />;
    case "table": {
      const rows = block.rows.map((row, i) => {
        const Cell = i < block.headers ? "th" : "td";
        return <tr key={i}>{row.map((cell, j) =>
          <Cell key={j} colSpan={cell.colspan} rowSpan={cell.rowspan}><Inline parts={cell.parts} /></Cell>,
        )}</tr>;
      });
      return (
        <table>
          {block.headers > 0 && <thead>{rows.slice(0, block.headers)}</thead>}
          <tbody>{rows.slice(block.headers)}</tbody>
        </table>
      );
    }
    case "media": return (
      <figure>
        {block.image && block.local && <img src={block.href} alt={block.name} />}
        <figcaption>{block.href ? <a href={block.href}>{block.name}</a> : block.name + " (unavailable)"}</figcaption>
      </figure>
    );
  }
}

function Blocks({ blocks }: { blocks: ExportBlock[] }) {
  return blocks.map((block, i) => (
    <Fragment key={i}>
      {block.marker
        ? <p>{block.marker === "-" ? "•" : block.marker.replace("- ", "")} {block.kind === "text" && <Inline parts={block.parts} />}</p>
        : <Block block={block} />}
      {block.children.length > 0 && <div className="print-children"><Blocks blocks={block.children} /></div>}
    </Fragment>
  ));
}

export default function PrintPage({ snapshot, onReady }: {
  snapshot: Snapshot;
  onReady: (missing: number) => void;
}) {
  const article = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = article.current!;
    const images = Array.from(el.querySelectorAll("img"));
    const assets = Promise.allSettled([document.fonts.ready, ...images.map(image => image.decode())]);
    let cancelled = false;
    let timer: number;
    const deadline = new Promise<void>(resolve => { timer = window.setTimeout(resolve, 4000); });
    void Promise.race([assets, deadline]).then(() => {
      window.clearTimeout(timer);
      if (cancelled || !el.isConnected) return;
      const missing = images.filter(image => !image.complete || !image.naturalWidth);
      for (const image of missing) image.hidden = true;
      onReady(missing.length);
    });
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [onReady]);
  return createPortal(
    <article className="print-page" aria-hidden="true" ref={article}>
      <h1>{snapshot.title}</h1>
      <Blocks blocks={snapshot.blocks} />
    </article>,
    document.body,
  );
}
