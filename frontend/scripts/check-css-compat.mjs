import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FORBIDDEN_PATTERNS = [
  {
    regex: /(?<![a-zA-Z0-9_-])(oklch|oklab|lch|lab|color-mix|light-dark)\s*\(/gi,
    describe: (match) => `Safari 15.6 incompatible CSS function '${match[1]}()'`,
  },
  {
    regex: /(?<![a-zA-Z0-9_-])@(container|starting-style|scope|property)\b/gi,
    describe: (match) => `Safari 15.6 incompatible CSS at-rule '@${match[1]}'`,
  },
  {
    regex: /(?<![a-zA-Z0-9_-])(container-type|container-name)\s*:/gi,
    describe: (match) => `Safari 15.6 incompatible CSS property '${match[1]}'`,
  },
  {
    regex: /(?<![a-zA-Z0-9_.-])(?:\d+(?:\.\d+)?|\.\d+)(cqw|cqh|cqi|cqb)\b/gi,
    describe: (match) => `Safari 15.6 incompatible container query unit '${match[1]}'`,
  },
  {
    regex:
      /\(\s*(?:(?:[0-9.]+[a-z%]*\s*(?:<=|>=|<|>)\s*)?(?:width|height|device-width|device-height|aspect-ratio|resolution)\s*(?:<=|>=|<|>)\s*[^)]+|[^)]*\s*(?:<=|>=|<|>)\s*(?:width|height|device-width|device-height|aspect-ratio|resolution))\s*\)/gi,
    describe: () => "Safari 15.6 incompatible media query range syntax",
  },
];

const GROUPING_AT_RULE_RE = /^@(?:media|supports|layer|document)\b/i;
const KEYFRAMES_AT_RULE_RE = /^@(?:-[a-z]+-)?keyframes\b/i;

/**
 * Strip CSS comments and quoted string contents while preserving newline indices
 * so every line diagnostic maps accurately to the original source file.
 */
function maskCommentsAndStrings(css) {
  const chars = Array.from(css);
  const out = new Array(chars.length);
  let i = 0;

  while (i < chars.length) {
    const ch = chars[i];
    const next = chars[i + 1];

    if (ch === "/" && next === "*") {
      out[i] = " ";
      out[i + 1] = " ";
      i += 2;
      while (i < chars.length) {
        if (chars[i] === "*" && chars[i + 1] === "/") {
          out[i] = " ";
          out[i + 1] = " ";
          i += 2;
          break;
        }
        out[i] = chars[i] === "\n" ? "\n" : " ";
        i += 1;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      out[i] = quote;
      i += 1;
      while (i < chars.length) {
        const inner = chars[i];
        if (inner === "\\") {
          out[i] = " ";
          if (i + 1 < chars.length) {
            out[i + 1] = chars[i + 1] === "\n" ? "\n" : " ";
            i += 2;
          } else {
            i += 1;
          }
          continue;
        }
        if (inner === quote) {
          out[i] = quote;
          i += 1;
          break;
        }
        out[i] = inner === "\n" ? "\n" : " ";
        i += 1;
      }
      continue;
    }

    out[i] = ch;
    i += 1;
  }

  return out.join("");
}

function buildLineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\n") {
      starts.push(i + 1);
    }
  }
  return starts;
}

function lineAtIndex(lineStarts, index) {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (lineStarts[mid] <= index) {
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return high + 1;
}

function findNestingIssues(maskedCss, filename) {
  const issues = [];
  const blockStack = [];
  const lineStarts = buildLineStarts(maskedCss);
  let segmentStart = 0;

  const firstNonWhitespaceLine = (from, to) => {
    for (let idx = from; idx < to; idx += 1) {
      if (!/\s/.test(maskedCss[idx])) {
        return lineAtIndex(lineStarts, idx);
      }
    }
    return lineAtIndex(lineStarts, from);
  };

  for (let i = 0; i < maskedCss.length; i += 1) {
    const ch = maskedCss[i];

    if (ch === ";") {
      segmentStart = i + 1;
      continue;
    }

    if (ch === "{") {
      const prelude = maskedCss.slice(segmentStart, i).trim();
      const preludeLine = firstNonWhitespaceLine(segmentStart, i);
      const enclosing = blockStack[blockStack.length - 1];

      let blockKind = "style-rule";
      if (GROUPING_AT_RULE_RE.test(prelude)) {
        blockKind = "grouping-at-rule";
      } else if (KEYFRAMES_AT_RULE_RE.test(prelude)) {
        blockKind = "keyframes";
      } else if (prelude.startsWith("@")) {
        blockKind = "at-rule";
      }

      if (prelude.includes("&")) {
        issues.push({
          file: filename,
          line: preludeLine,
          message: "Safari 15.6 incompatible unlowered CSS nesting ('&' selector)",
        });
      } else if (enclosing === "style-rule" && blockKind === "grouping-at-rule") {
        issues.push({
          file: filename,
          line: preludeLine,
          message: "Safari 15.6 incompatible nested '@media'/'@supports' rule inside style rule",
        });
      } else if (enclosing === "style-rule" && blockKind === "style-rule") {
        issues.push({
          file: filename,
          line: preludeLine,
          message: "Safari 15.6 incompatible unlowered nested CSS rule block",
        });
      }

      blockStack.push(blockKind);
      segmentStart = i + 1;
      continue;
    }

    if (ch === "}") {
      blockStack.pop();
      segmentStart = i + 1;
    }
  }

  return issues;
}

/**
 * Validate CSS source text for Safari 15.6 compatibility.
 * @param {string} css
 * @param {string} [filename="input.css"]
 */
export function checkCssText(css, filename = "input.css") {
  const masked = maskCommentsAndStrings(css);
  const issues = [];
  const lines = masked.split("\n");

  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineText = lines[idx];
    const lineNumber = idx + 1;

    for (const pattern of FORBIDDEN_PATTERNS) {
      pattern.regex.lastIndex = 0;
      let match = pattern.regex.exec(lineText);
      while (match !== null) {
        issues.push({
          file: filename,
          line: lineNumber,
          message: pattern.describe(match),
        });
        match = pattern.regex.exec(lineText);
      }
    }
  }

  issues.push(...findNestingIssues(masked, filename));
  issues.sort((a, b) => a.line - b.line);

  return {
    ok: issues.length === 0,
    issues,
  };
}

function collectCssFiles(dir) {
  if (!fs.existsSync(dir)) {
    return [];
  }
  const files = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectCssFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith(".css")) {
      files.push(fullPath);
    }
  }
  return files.sort();
}

function runCli() {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const frontendDir = path.resolve(scriptDir, "..");
  const srcDir = path.join(frontendDir, "src");
  const distDir = path.join(frontendDir, "dist");

  const srcCssFiles = collectCssFiles(srcDir);
  const distCssFiles = collectCssFiles(distDir);
  const allIssues = [];

  if (srcCssFiles.length === 0) {
    allIssues.push({
      file: "src",
      line: 1,
      message: "Expected at least one CSS file under frontend/src/",
    });
  }

  if (!fs.existsSync(distDir) || distCssFiles.length === 0) {
    allIssues.push({
      file: "dist",
      line: 1,
      message: "Expected built CSS files under frontend/dist/ (run 'pnpm run build' first)",
    });
  }

  for (const absFile of [...srcCssFiles, ...distCssFiles]) {
    const relPath = path.relative(frontendDir, absFile).replaceAll("\\", "/");
    const content = fs.readFileSync(absFile, "utf8");
    const result = checkCssText(content, relPath);
    allIssues.push(...result.issues);
  }

  if (allIssues.length > 0) {
    for (const issue of allIssues) {
      console.error(`${issue.file}:${issue.line}: ${issue.message}`);
    }
    process.exit(1);
  }

  console.log(
    `Safari 15.6 CSS compat check passed (${srcCssFiles.length} src, ${distCssFiles.length} dist files).`,
  );
}

const isMainModule =
  typeof process !== "undefined" &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  runCli();
}
