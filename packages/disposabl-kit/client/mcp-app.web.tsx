import type { ReactNode } from "react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

export {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
  PostMessageTransport,
  useApp,
  useAutoResize,
  useDocumentTheme,
  useHostFonts,
  useHostStyles,
  useHostStyleVariables,
  useViewState,
} from "@modelcontextprotocol/ext-apps/react";

type ToolResultContentBlock = {
  type?: string;
  text?: string;
};

type ToolResultLike = {
  structuredContent?: unknown;
  content?: ToolResultContentBlock[];
  isError?: boolean;
};

/**
 * Extracts typed JSON data from an MCP `CallToolResult`.
 * Prefers `structuredContent` (used for object returns) and falls back to
 * parsing the first JSON text block (used when a Convex query returns an array
 * or union such as `apps_list`).
 */
export function parseToolResult<T>(result: ToolResultLike | null | undefined): T | null {
  if (!result || result.isError) return null;
  if (result.structuredContent !== undefined) {
    return result.structuredContent as T;
  }
  const textBlock = result.content?.find(
    (block): block is { type: "text"; text: string } =>
      block.type === "text" && typeof block.text === "string",
  );
  if (!textBlock) return null;
  try {
    return JSON.parse(textBlock.text) as T;
  } catch {
    return null;
  }
}

/**
 * Mounts an MCP App React tree into `#root` (creating it if absent).
 */
export function mountMcpApp(element: ReactNode) {
  let rootEl = document.getElementById("root");
  if (!rootEl) {
    rootEl = document.createElement("div");
    rootEl.id = "root";
    document.body.appendChild(rootEl);
  }
  createRoot(rootEl).render(<StrictMode>{element}</StrictMode>);
}
