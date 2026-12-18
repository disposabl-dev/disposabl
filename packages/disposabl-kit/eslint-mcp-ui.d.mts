export function normalizeUiTarget(raw: string): { slug: string; target: string } | null;
export function resolveMcpUiFile(
  appDir: string,
  target: string,
  slug: string,
): { filePath: string; mode: "auto-component" | "custom-entry" } | null;
export function validateMcpUiTarget(options: {
  appDir: string;
  rawTarget: string;
  exportName?: string;
}): string[];
export const disposablMcpUiPlugin: {
  meta: { name: string; version: string };
  rules: Record<string, any>;
};
