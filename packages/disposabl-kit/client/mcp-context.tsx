import { createContext, useContext } from "react";

export type McpToolContentBlock = {
  type?: string;
  text?: string;
};

export type McpToolResultLike = {
  structuredContent?: unknown;
  content?: McpToolContentBlock[];
  isError?: boolean;
};

export type McpAppContextValue<T = unknown> = {
  /** Always `true` when rendered inside an MCP App host. */
  isMcp: true;
  /** Whether the MCP Apps bridge handshake (`ui/initialize`) has completed. */
  isConnected: boolean;
  /** Parsed data from the most recent tool result (initial or via `callTool`). */
  data: T | null;
  /** Raw `CallToolResult` from the host. */
  rawResult: McpToolResultLike | null;
  /** Whether a follow-up `callTool` / `refresh` call is currently in flight. */
  busy: boolean;
  /** Last connection or tool error message, if any. */
  error: string | null;
  /** Invoke any allowed MCP tool on the server (e.g. `callTool("apps_get", { appId })`). */
  callTool: <R = unknown>(name: string, args?: Record<string, unknown>) => Promise<R | null>;
  /** Open an external URL via the MCP host (`ui/open-link`). */
  openLink: (url: string) => void;
  /** Re-run the primary tool that opened this widget. */
  refresh: () => Promise<void>;
};

export type McpInjectedProps<T = unknown> = {
  data?: T | null;
  loading?: boolean;
  error?: string | null;
  callTool?: McpAppContextValue["callTool"];
  openLink?: McpAppContextValue["openLink"];
  refresh?: McpAppContextValue["refresh"];
};

export const McpAppContext = createContext<McpAppContextValue<any> | null>(null);

/**
 * Returns the live MCP Apps bridge context when this component is rendered inside
 * an MCP host (Claude, ChatGPT, VS Code, etc.), or `null` when rendered normally
 * in your web / iOS / Android / macOS app.
 */
export function useMcpApp<T = unknown>(): McpAppContextValue<T> | null {
  return useContext(McpAppContext) as McpAppContextValue<T> | null;
}

/**
 * Extracts typed JSON data from an MCP `CallToolResult`.
 * Prefers `structuredContent` (for object returns) and falls back to parsing the
 * first JSON text block (for array/union returns such as `apps_list`).
 */
export function parseToolResult<T>(result: McpToolResultLike | null | undefined): T | null {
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
