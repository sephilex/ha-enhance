import { describe, expect, it } from "vitest";
import { checkCssText } from "../../scripts/check-css-compat.mjs";

describe("Safari 15.6 CSS compatibility gate", () => {
  it("passes valid Safari 15 CSS including custom properties, media, supports, keyframes, and dialog rules", () => {
    const validCss = `
      /* Comment mentioning oklch(70% 0.2 30) and @container and & .child {} should be ignored */
      :root {
        color-scheme: dark;
        --surface-bg: rgba(18, 22, 30, 0.78);
        --accent-amber: #f59e0b;
      }

      .card {
        background: var(--surface-bg);
        border: 1px solid rgba(255, 255, 255, 0.12);
      }

      .card::before {
        content: "oklch(0 0 0) & .ignored { }";
      }

      dialog:modal {
        overscroll-behavior: contain;
      }

      dialog::backdrop {
        overflow: hidden;
        overscroll-behavior: contain;
        background-color: rgba(6, 9, 14, 0.72);
      }

      @media (min-width: 768px) {
        .card {
          padding: 1.5rem;
        }
      }

      @supports (backdrop-filter: blur(12px)) {
        .card {
          backdrop-filter: blur(12px);
        }
      }

      @keyframes glowPulse {
        0% {
          opacity: 0.65;
        }
        100% {
          opacity: 1;
        }
      }
    `;

    const result = checkCssText(validCss, "tokens.css");
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it("rejects modern color functions (oklch, oklab, lch, lab, color-mix) with file:line diagnostics", () => {
    const css = [
      ".one { color: oklch(72% 0.18 65); }",
      ".two { color: oklab(0.7 0.1 0.1); }",
      ".three { color: lch(70% 40 60); }",
      ".four { color: lab(70% 20 30); }",
      ".five { color: color-mix(in srgb, #fff 50%, #000); }",
    ].join("\n");

    const result = checkCssText(css, "colors.css");
    expect(result.ok).toBe(false);
    expect(result.issues.map((issue) => `${issue.file}:${issue.line}`)).toEqual([
      "colors.css:1",
      "colors.css:2",
      "colors.css:3",
      "colors.css:4",
      "colors.css:5",
    ]);
  });

  it("rejects container queries, @starting-style, and @scope with file:line diagnostics", () => {
    const css = [
      ".panel { container-type: inline-size; container-name: panel; }",
      "@container (min-width: 400px) { .inner { display: grid; } }",
      "@starting-style { .dialog[open] { opacity: 0; } }",
      "@scope (.card) to (.content) { .title { color: #fff; } }",
    ].join("\n");

    const result = checkCssText(css, "modern-at-rules.css");
    expect(result.ok).toBe(false);
    expect(result.issues.some((i) => i.line === 1 && /container-type/.test(i.message))).toBe(true);
    expect(result.issues.some((i) => i.line === 1 && /container-name/.test(i.message))).toBe(true);
    expect(result.issues.some((i) => i.line === 2 && /@container/.test(i.message))).toBe(true);
    expect(result.issues.some((i) => i.line === 3 && /@starting-style/.test(i.message))).toBe(true);
    expect(result.issues.some((i) => i.line === 4 && /@scope/.test(i.message))).toBe(true);
  });

  it("rejects unlowered native CSS nesting (& selector and nested rule blocks)", () => {
    const css = [
      ".parent {",
      "  color: #fff;",
      "  & .child {",
      "    color: #f59e0b;",
      "  }",
      "}",
      ".other {",
      "  .nested {",
      "    display: block;",
      "  }",
      "}",
    ].join("\n");

    const result = checkCssText(css, "nested.css");
    expect(result.ok).toBe(false);
    expect(result.issues.some((i) => i.file === "nested.css" && i.line === 3)).toBe(true);
    expect(result.issues.some((i) => i.file === "nested.css" && i.line === 8)).toBe(true);
  });
});
