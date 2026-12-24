import React from "react";

function inline(s: string): React.ReactNode[] {
  return s.split(/(\*\*[^*\n]+\*\*)/g).map((part, i) =>
    part.startsWith("**") && part.endsWith("**") ? (
      <strong key={i} className="font-semibold text-foreground">
        {part.slice(2, -2)}
      </strong>
    ) : (
      <React.Fragment key={i}>{part}</React.Fragment>
    ),
  );
}

const isTableRow = (l: string) => /^\|.*\|$/.test(l.trim());
const isSeparator = (l: string) => /^\|[\s\-:|]+\|$/.test(l.trim());
const cells = (l: string) =>
  l
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.trim());

/** Renders the AI's short markdown (paragraphs, bullet/numbered lists, bold, and pipe tables). */
export function AiMark({ text }: { text: string }) {
  const lines = text.split(/\r?\n/);
  const blocks: React.ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const raw = lines[i].trim();
    if (!raw) {
      i++;
      continue;
    }
    if (isTableRow(raw) && i + 1 < lines.length && isSeparator(lines[i + 1])) {
      const head = cells(lines[i]);
      i += 2;
      const body: string[][] = [];
      while (i < lines.length && isTableRow(lines[i])) {
        if (!isSeparator(lines[i])) body.push(cells(lines[i]));
        i++;
      }
      blocks.push(
        <div key={blocks.length} className="my-2 overflow-x-auto rounded-lg border bg-background">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b bg-muted/40 text-left text-muted-foreground">
                {head.map((h, c) => (
                  <th key={c} className={`px-2.5 py-1.5 font-medium ${c > 0 ? "text-right" : ""}`}>
                    {inline(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y">
              {body.map((r, ri) => (
                <tr key={ri}>
                  {head.map((_, c) => (
                    <td key={c} className={`px-2.5 py-1.5 ${c > 0 ? "text-right tabular-nums" : ""}`}>
                      {inline(r[c] ?? "")}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (/^([-*•]|\d+[.)])\s+/.test(raw)) {
      const items: string[] = [];
      while (i < lines.length && /^([-*•]|\d+[.)])\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^([-*•]|\d+[.)])\s+/, ""));
        i++;
      }
      blocks.push(
        <ul key={blocks.length} className="my-1.5 space-y-1 pl-4 list-disc marker:text-muted-foreground">
          {items.map((it, idx) => (
            <li key={idx} className="leading-relaxed">
              {inline(it)}
            </li>
          ))}
        </ul>,
      );
      continue;
    }
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^([-*•]|\d+[.)])\s+/.test(lines[i].trim()) &&
      !(isTableRow(lines[i]) && i + 1 < lines.length && isSeparator(lines[i + 1]))
    ) {
      para.push(lines[i].trim().replace(/^#{1,4}\s+/, ""));
      i++;
    }
    blocks.push(
      <p key={blocks.length} className="leading-relaxed">
        {inline(para.join(" "))}
      </p>,
    );
  }
  return <div className="space-y-2">{blocks}</div>;
}
