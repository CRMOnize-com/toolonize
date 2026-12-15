import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { SCHEMES, terminalTheme } from "./theme";

const chrome = readFileSync(resolve(process.cwd(), "src/styles/app.css"), "utf8");

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((start) => {
    const v = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe("CRMOnize theme foundation", () => {
  for (const theme of ["light", "dark", "high_contrast"] as const) {
    it(`keeps readable controls, text, and the auto terminal in ${theme}`, () => {
      const vars = Object.fromEntries(
        [
          ...(chrome.split(`:root[data-theme="${theme}"] {`)[1]?.split("}")[0] ?? "").matchAll(
            /(--[\w-]+):\s*(#[\da-f]{6}|var\(--[\w-]+\));/gi
          ),
        ].map(([, key, value]) => [key, value])
      );
      const value = (key: string) => {
        const token = vars[key];
        expect(token, key).toBeDefined();
        return token.startsWith("var(") ? vars[token.slice(4, -1)] : token;
      };
      for (const [fg, bg, minimum] of [
        ["--text", "--bg", 4.5],
        ["--text-muted", "--bg-2", 4.5],
        ["--primary-text", "--primary-bg", 4.5],
        ["--primary-text", "--primary-hover", 4.5],
        ["--focus", "--bg-2", 3],
        ["--control-border", "--bg-2", 3],
      ] as const) {
        expect(contrast(value(fg), value(bg)), `${fg} on ${bg}`).toBeGreaterThanOrEqual(minimum);
      }
      const terminal = terminalTheme(theme);
      expect(contrast(terminal.foreground!, terminal.background!)).toBeGreaterThanOrEqual(4.5);
    });
  }
  it("preserves a custom scheme unless high contrast is enabled", () => {
    expect(terminalTheme("light", "nord")).toBe(SCHEMES.nord);
    expect(terminalTheme("dark", "nord")).toBe(SCHEMES.nord);
    expect(terminalTheme("high_contrast", "nord")).toBe(terminalTheme("high_contrast", "auto"));
  });
});
