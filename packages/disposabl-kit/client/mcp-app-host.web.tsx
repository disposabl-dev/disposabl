import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import type { ComponentType } from "react";
import { StrictMode, useCallback, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  McpAppContext,
  parseToolResult,
  type McpAppContextValue,
  type McpInjectedProps,
  type McpToolResultLike,
} from "./mcp-context";
import { setMcpOpenLinkDelegate } from "./one-mcp-shim.web";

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
export { parseToolResult, useMcpApp, type McpAppContextValue, type McpInjectedProps } from "./mcp-context";

export function McpAppHost({
  Component,
  appName,
  primaryTool,
}: {
  Component: ComponentType<any>;
  appName: string;
  primaryTool?: string;
}) {
  const [rawResult, setRawResult] = useState<McpToolResultLike | null>(null);
  const [data, setData] = useState<unknown>(null);
  const [lastArgs, setLastArgs] = useState<Record<string, unknown>>({});
  const [busy, setBusy] = useState(false);
  const [toolError, setToolError] = useState<string | null>(null);

  const applyResult = useCallback((result: McpToolResultLike | null | undefined) => {
    setRawResult(result ?? null);
    if (!result) return;
    if (result.isError) {
      const msg = result.content?.find((b) => b.type === "text")?.text;
      setToolError(msg || "Tool call failed.");
      return;
    }
    setToolError(null);
    setData(parseToolResult<unknown>(result));
  }, []);

  const { app, isConnected, error } = useApp({
    appInfo: { name: appName, version: "0.1.0" },
    capabilities: {},
    onAppCreated: (instance) => {
      instance.ontoolinput = (input) => {
        if (input && typeof input.arguments === "object" && input.arguments !== null) {
          setLastArgs(input.arguments as Record<string, unknown>);
        }
      };
      instance.ontoolresult = (result) => {
        applyResult(result as McpToolResultLike);
      };
    },
  });

  useHostStyles(app, app?.getHostContext());

  const openLink = useCallback(
    (url: string) => {
      if (app) {
        void app.openLink({ url }).catch(() => {
          window.open(url, "_blank", "noopener,noreferrer");
        });
      } else {
        window.open(url, "_blank", "noopener,noreferrer");
      }
    },
    [app],
  );

  useEffect(() => {
    setMcpOpenLinkDelegate(openLink);
    return () => setMcpOpenLinkDelegate(null);
  }, [openLink]);

  const callTool = useCallback(
    async <R = unknown>(name: string, args: Record<string, unknown> = {}): Promise<R | null> => {
      if (!app) return null;
      setBusy(true);
      setToolError(null);
      try {
        const result = (await app.callServerTool({ name, arguments: args })) as McpToolResultLike;
        applyResult(result);
        return parseToolResult<R>(result);
      } catch (err) {
        setToolError(err instanceof Error ? err.message : "Tool call failed.");
        return null;
      } finally {
        setBusy(false);
      }
    },
    [app, applyResult],
  );

  const refresh = useCallback(async () => {
    if (!primaryTool) return;
    await callTool(primaryTool, lastArgs);
  }, [callTool, lastArgs, primaryTool]);

  const contextValue = useMemo<McpAppContextValue>(
    () => ({
      isMcp: true,
      isConnected,
      data,
      rawResult,
      busy,
      error: error?.message ?? toolError,
      callTool,
      openLink,
      refresh,
    }),
    [busy, callTool, data, error, isConnected, openLink, rawResult, refresh, toolError],
  );

  const injectedProps: McpInjectedProps = {
    data,
    loading: !isConnected || (rawResult === null && busy),
    error: contextValue.error,
    callTool,
    openLink,
    refresh,
  };

  if (error) {
    return (
      <div style={{ padding: 16, fontSize: 13, color: "var(--ds-error, #b91c2e)" }}>
        Unable to connect to MCP host: {error.message}
      </div>
    );
  }

  return (
    <McpAppContext.Provider value={contextValue}>
      <Component {...injectedProps} />
    </McpAppContext.Provider>
  );
}

export function mountAutoMcpApp(options: {
  Component: ComponentType<any>;
  appName: string;
  primaryTool?: string;
}) {
  let rootEl = document.getElementById("root");
  if (!rootEl) {
    rootEl = document.createElement("div");
    rootEl.id = "root";
    document.body.appendChild(rootEl);
  }
  createRoot(rootEl).render(
    <StrictMode>
      <McpAppHost
        Component={options.Component}
        appName={options.appName}
        primaryTool={options.primaryTool}
      />
    </StrictMode>,
  );
}
