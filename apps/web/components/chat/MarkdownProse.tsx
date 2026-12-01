import type { ReactNode } from "react";
import { CopyButton } from "@/components/ui/CopyButton";

/** The markdown subset Vigil's answers use. */
type Block =
  | { kind: "code"; lang: string; code: string }
  | { kind: "heading"; level: number; text: string }
  | { kind: "quote"; lines: string[] }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "paragraph"; text: string };

const HEADING = /^(#{1,6})\s+(.*)$/;
const BULLET = /^[-*]\s+/;
const NUMBERED = /^\d+\.\s+/;
/** Bold, inline code and links. One capture group, so split() keeps the tokens. */
const INLINE_TOKEN = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^\s)]+\))/;
const LINK = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/;

const TEXT = "text-[14.5px] leading-[1.7]";

const HEADING_STYLES: Record<1 | 2 | 3, string> = {
  1: "mt-5 mb-2.5 border-b border-line pb-2 text-[18px] tracking-[-0.02em]",
  2: "mt-5 mb-2 text-[16px] tracking-[-0.015em]",
  3: "mt-4 mb-1.5 text-[14.5px] tracking-[-0.01em]",
};

function startsBlock(line: string): boolean {
  return (
    line.startsWith("```") ||
    line.startsWith("> ") ||
    HEADING.test(line) ||
    BULLET.test(line) ||
    NUMBERED.test(line)
  );
}

function parseBlocks(markdown: string): Block[] {
  const lines = markdown.split("\n");
  const blocks: Block[] = [];
  let i = 0;

  /** Takes consecutive lines (trimmed) while `test` passes. */
  const takeWhile = (test: (line: string) => boolean) => {
    const taken: string[] = [];
    while (i < lines.length && test(lines[i].trim())) taken.push(lines[i++].trim());
    return taken;
  };

  while (i < lines.length) {
    const line = lines[i].trim();
    const heading = line.match(HEADING);

    if (!line) {
      i++;
    } else if (line.startsWith("```")) {
      i++;
      const code: string[] = [];
      while (i < lines.length && !lines[i].trim().startsWith("```")) code.push(lines[i++]);
      i++; // closing fence
      blocks.push({ kind: "code", lang: line.slice(3).trim(), code: code.join("\n") });
    } else if (heading) {
      i++;
      blocks.push({ kind: "heading", level: heading[1].length, text: heading[2] });
    } else if (line.startsWith("> ")) {
      const quoted = takeWhile((l) => l.startsWith("> ")).map((l) => l.slice(2));
      blocks.push({ kind: "quote", lines: quoted });
    } else if (BULLET.test(line) || NUMBERED.test(line)) {
      const marker = BULLET.test(line) ? BULLET : NUMBERED;
      const items = takeWhile((l) => marker.test(l)).map((l) => l.replace(marker, ""));
      blocks.push({ kind: "list", ordered: marker === NUMBERED, items });
    } else {
      // This line starts no block, so taking it first guarantees progress.
      i++;
      const rest = takeWhile((l) => l !== "" && !startsBlock(l));
      blocks.push({ kind: "paragraph", text: [line, ...rest].join(" ") });
    }
  }
  return blocks;
}

function renderInline(text: string): ReactNode[] {
  return text.split(INLINE_TOKEN).map((part, i) => {
    if (i % 2 === 0) return part; // plain text between tokens
    if (part.startsWith("**")) {
      return (
        <strong key={i} className="font-semibold text-fg-strong">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("`")) {
      return (
        <code
          key={i}
          className="rounded-[5px] border border-line bg-white/[0.05] px-1.5 py-px font-mono text-[12.5px] text-fg-strong"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    const [, label, href] = part.match(LINK) ?? [];
    return (
      <a
        key={i}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="text-accent-fg underline decoration-accent-fg/40 underline-offset-2 transition-colors hover:decoration-accent-fg"
      >
        {label}
      </a>
    );
  });
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  return (
    <div className="my-3 overflow-hidden rounded-xl border border-line bg-field">
      <div className="flex items-center justify-between border-b border-line py-1 pr-1 pl-3.5">
        <span className="font-mono text-[11.5px] text-subtle">{lang || "code"}</span>
        <CopyButton text={code} />
      </div>
      <pre className="dash-scroll overflow-x-auto p-3.5 font-mono text-[12.5px] leading-relaxed text-fg">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function renderBlock(block: Block, key: number): ReactNode {
  switch (block.kind) {
    case "code":
      return <CodeBlock key={key} lang={block.lang} code={block.code} />;

    case "heading": {
      const level = Math.min(block.level, 3) as 1 | 2 | 3;
      const Heading = `h${level}` as const;
      return (
        <Heading key={key} className={`font-semibold text-fg-strong first:mt-0 ${HEADING_STYLES[level]}`}>
          {renderInline(block.text)}
        </Heading>
      );
    }

    case "quote":
      return (
        <blockquote key={key} className={`my-2.5 border-l-2 border-line-strong pl-3.5 text-muted ${TEXT}`}>
          {block.lines.map((line, i) => (
            <p key={i}>{renderInline(line)}</p>
          ))}
        </blockquote>
      );

    case "list": {
      const List = block.ordered ? "ol" : "ul";
      return (
        <List
          key={key}
          className={`my-2.5 space-y-1.5 pl-5 text-fg marker:text-subtle ${
            block.ordered ? "list-decimal" : "list-disc"
          } ${TEXT}`}
        >
          {block.items.map((item, i) => (
            <li key={i}>{renderInline(item)}</li>
          ))}
        </List>
      );
    }

    case "paragraph":
      return (
        <p key={key} className={`my-2 text-fg first:mt-0 last:mb-0 ${TEXT}`}>
          {renderInline(block.text)}
        </p>
      );
  }
}

/** Renders an answer's markdown: headings, lists, quotes, code blocks, bold, code and links. */
export function MarkdownProse({ content }: { content: string }) {
  return (
    <div className="min-w-0">{parseBlocks(content).map((block, i) => renderBlock(block, i))}</div>
  );
}
