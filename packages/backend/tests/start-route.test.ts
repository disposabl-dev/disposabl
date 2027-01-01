import { describe, expect, test } from "bun:test";
import { prefersStartHtml, resolveStartRouteTarget } from "../convex/lib/startRoute";

describe("start route content negotiation", () => {
  test("prefersStartHtml honors HTML preference while defaulting agents and markdown to raw Markdown", () => {
    expect(prefersStartHtml(null)).toBe(false);
    expect(prefersStartHtml("")).toBe(false);
    expect(prefersStartHtml("*/*")).toBe(false);
    expect(prefersStartHtml("text/plain")).toBe(false);
    expect(prefersStartHtml("text/markdown")).toBe(false);
    expect(prefersStartHtml("text/x-markdown")).toBe(false);
    expect(prefersStartHtml("text/markdown, text/html;q=0.9")).toBe(false);
    expect(prefersStartHtml("text/html, text/markdown")).toBe(false);
    expect(prefersStartHtml("text/html;q=0")).toBe(false);

    expect(prefersStartHtml("text/html")).toBe(true);
    expect(prefersStartHtml("application/xhtml+xml")).toBe(true);
    expect(
      prefersStartHtml("text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"),
    ).toBe(true);
    expect(prefersStartHtml("text/html, text/markdown;q=0")).toBe(true);

    expect(resolveStartRouteTarget("/start.md", "text/html")).toEqual({
      assetPath: "/start.md",
      contentType: "text/markdown; charset=utf-8",
      varyAccept: false,
      cors: true,
    });
    expect(resolveStartRouteTarget("/start.html", "*/*")).toEqual({
      assetPath: "/start.html",
      contentType: "text/html; charset=utf-8",
      varyAccept: false,
      cors: false,
    });
    expect(resolveStartRouteTarget("/start", "text/html")).toEqual({
      assetPath: "/start.html",
      contentType: "text/html; charset=utf-8",
      varyAccept: true,
      cors: false,
    });
    expect(resolveStartRouteTarget("/start", "*/*")).toEqual({
      assetPath: "/start.md",
      contentType: "text/markdown; charset=utf-8",
      varyAccept: true,
      cors: true,
    });
  });
});
