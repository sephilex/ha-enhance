export interface CssCompatIssue {
  file: string;
  line: number;
  message: string;
}

export interface CssCompatResult {
  ok: boolean;
  issues: CssCompatIssue[];
}

export function checkCssText(css: string, filename?: string): CssCompatResult;
