import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

/** Minimal styling surface so renderers stay testable without a live theme. */
export interface Style {
  accent(text: string): string;
  dim(text: string): string;
  bold(text: string): string;
  success(text: string): string;
  warning(text: string): string;
  error(text: string): string;
  /** Highlight for the focused button. */
  selected(text: string): string;
  border(text: string): string;
}

export const plainStyle: Style = {
  accent: (t) => t,
  dim: (t) => t,
  bold: (t) => t,
  success: (t) => t,
  warning: (t) => t,
  error: (t) => t,
  selected: (t) => t,
  border: (t) => t,
};

export function padVisible(text: string, width: number): string {
  const w = visibleWidth(text);
  return w >= width ? truncateToWidth(text, width) : text + " ".repeat(width - w);
}

export function center(text: string, width: number): string {
  const w = visibleWidth(text);
  if (w >= width) return truncateToWidth(text, width);
  const left = Math.floor((width - w) / 2);
  return " ".repeat(left) + text + " ".repeat(width - w - left);
}

/** "Label ........ value" right-aligned within width. */
export function row(label: string, value: string, width: number): string {
  const gap = width - visibleWidth(label) - visibleWidth(value);
  if (gap < 1) return truncateToWidth(`${label} ${value}`, width);
  return label + " ".repeat(gap) + value;
}

/** Wrap plain text to width on word boundaries. */
export function wrapPlain(text: string, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let current = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      if (!current) current = word;
      else if (visibleWidth(current) + 1 + visibleWidth(word) <= width) current += ` ${word}`;
      else {
        lines.push(current);
        current = word;
      }
    }
    lines.push(current);
  }
  return lines.map((l) => truncateToWidth(l, width));
}

/** Draw a rounded box around content lines. Every returned line is exactly `width` columns. */
export function box(lines: string[], width: number, style: Style, title?: string): string[] {
  const inner = Math.max(1, width - 4);
  const top = title
    ? style.border("╭─") +
      style.bold(` ${truncateToWidth(title, Math.max(1, inner - 2))} `) +
      style.border(
        "─".repeat(Math.max(0, inner - visibleWidth(truncateToWidth(title, Math.max(1, inner - 2))) - 2)) +
          "─╮",
      )
    : style.border(`╭${"─".repeat(width - 2)}╮`);
  const out = [top];
  for (const line of lines) out.push(`${style.border("│")} ${padVisible(line, inner)} ${style.border("│")}`);
  out.push(style.border(`╰${"─".repeat(width - 2)}╯`));
  return out;
}
