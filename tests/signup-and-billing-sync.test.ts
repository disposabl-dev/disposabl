import { describe, expect, mock, test } from "bun:test";

// `one` is a compiler-provided virtual module; provide minimal runtime stubs so tests import
// real app modules directly without duplicating logic.
mock.module("one", () => ({
  One: {
    AppState: { subscribe: () => () => {} },
    Keyboard: { dismiss: () => {} },
    Storage: undefined,
    Clipboard: undefined,
    Haptics: undefined,
  },
  platform: "web",
  Link: ({ children }: { children?: unknown }) => children ?? null,
  usePathname: () => "/login",
  useRouter: () => ({ replace: () => {}, push: () => {} }),
  useRouteValues: () => ({
    pathname: { get: () => "/login" },
    params: { get: () => ({}) },
  }),
  useSearchParams: () => new URLSearchParams(),
}));

const stubGroup = () =>
  new Proxy(() => null, {
    get: () => () => null,
  });

mock.module("one/ui", () => ({
  AlertDialog: stubGroup(),
  Avatar: stubGroup(),
  Button: stubGroup(),
  Collapsible: stubGroup(),
  Dialog: stubGroup(),
  Field: stubGroup(),
  Fieldset: stubGroup(),
  Form: stubGroup(),
  Input: stubGroup(),
  Menu: stubGroup(),
  Sheet: stubGroup(),
  Spinner: stubGroup(),
  Switch: stubGroup(),
  TextArea: stubGroup(),
  Toggle: stubGroup(),
  ToggleGroup: stubGroup(),
  Tooltip: stubGroup(),
}));

mock.module("one/values", () => ({
  useCurrent: (v: unknown) => v,
  useDerive: (fn: () => unknown) => fn(),
}));

const { AUTH_RETURN_TO_STORAGE_KEY, resolveAuthPageIntent, sanitizeReturnTo } =
  await import("../apps/app/components/auth/AuthPage.web");
const {
  BILLING_RETURN_RETRY_DELAYS_MS,
  createPendingBillingReturnState,
  extractBillingSuccessStripTarget,
  hasBalanceImproved,
  runBillingReturnSync,
  shouldClearPendingBillingReturn,
} = await import("../apps/app/lib/workspaceData");
const { parseChatGate } =
  await import("../apps/app/components/chat/ChatOnboardingCards");

describe("AuthPage returnTo sanitization and intent resolution", () => {
  test("sanitizeReturnTo accepts studio root, shared apps, connect, and billing intent while rejecting open redirects", () => {
    expect(sanitizeReturnTo("/")).toBe("/");
    expect(sanitizeReturnTo("/apps/my-app_42")).toBe("/apps/my-app_42");
    expect(sanitizeReturnTo("/connect?request=req_123")).toBe(
      "/connect?request=req_123",
    );
    expect(sanitizeReturnTo("/login?billing=1")).toBe("/login?billing=1");
    expect(sanitizeReturnTo("/sign-in?billing=1")).toBe("/sign-in?billing=1");
    expect(sanitizeReturnTo("/get-started?billing=1")).toBe(
      "/get-started?billing=1",
    );

    const unsafe = [
      "",
      null,
      undefined,
      "//evil.com",
      "//evil.com/path",
      "/\\evil.com",
      "https://evil.com",
      "http://evil.com",
      "javascript:alert(1)",
      "/?evil=1",
      "/login?billing=1&next=https://evil.com",
      "/login?billing=1#evil",
      "/login?billing=2",
      "/apps/foo/bar",
      "/settings",
    ];
    for (const candidate of unsafe) {
      expect(sanitizeReturnTo(candidate)).toBeUndefined();
    }
  });

  test("standard sign-in/sign-up visits redirect signed-out users to Studio (/) on completion", () => {
    for (const path of [
      "/login",
      "/sign-in",
      "/signin",
      "/sign-up",
      "/signup",
      "/get-started",
    ]) {
      const signedOut = resolveAuthPageIntent({
        path,
        params: new URLSearchParams(),
        isAuthenticated: false,
        isLoading: false,
        sawSignedOut: false,
      });
      expect(signedOut).toEqual({
        returnTo: "/",
        returnToStorageKey: AUTH_RETURN_TO_STORAGE_KEY,
        expandBilling: false,
        storageAction: { kind: "none" },
      });

      // Completing email+password sign-in in the same mount keeps returnTo="/" even without localStorage.
      const justSignedIn = resolveAuthPageIntent({
        path,
        params: new URLSearchParams(),
        isAuthenticated: true,
        isLoading: false,
        sawSignedOut: true,
      });
      expect(justSignedIn.returnTo).toBe("/");
      expect(justSignedIn.expandBilling).toBe(false);
    }
  });

  test("already-signed-in users opening /sign-in or /login?account=1 stay on Account panel", () => {
    const directAccountVisit = resolveAuthPageIntent({
      path: "/sign-in",
      params: new URLSearchParams(),
      isAuthenticated: true,
      isLoading: false,
      sawSignedOut: false,
    });
    expect(directAccountVisit).toEqual({
      returnTo: undefined,
      returnToStorageKey: AUTH_RETURN_TO_STORAGE_KEY,
      expandBilling: false,
      storageAction: { kind: "none" },
    });

    const explicitAccountParam = resolveAuthPageIntent({
      path: "/login",
      params: new URLSearchParams("account=1"),
      storedReturnTo: "/",
      isAuthenticated: true,
      isLoading: false,
      sawSignedOut: false,
    });
    expect(explicitAccountParam).toEqual({
      returnTo: undefined,
      returnToStorageKey: undefined,
      expandBilling: false,
      storageAction: { kind: "clear" },
    });
  });

  test("/login?billing=1 preserves billing intent across OAuth, avoids self-redirect loop, and expands PaymentsPanel", () => {
    const signedOutBilling = resolveAuthPageIntent({
      path: "/login",
      params: new URLSearchParams("billing=1"),
      isAuthenticated: false,
      isLoading: false,
      sawSignedOut: true,
    });
    expect(signedOutBilling).toEqual({
      returnTo: undefined,
      returnToStorageKey: undefined,
      expandBilling: true,
      storageAction: { kind: "write", value: "/login?billing=1" },
    });

    // If OAuth strips ?billing=1 and returns to /login while redeeming the code, storage is preserved.
    const oauthRedeeming = resolveAuthPageIntent({
      path: "/login",
      params: new URLSearchParams(),
      storedReturnTo: "/login?billing=1",
      isAuthenticated: false,
      isLoading: true,
      sawSignedOut: false,
    });
    expect(oauthRedeeming).toEqual({
      returnTo: undefined,
      returnToStorageKey: AUTH_RETURN_TO_STORAGE_KEY,
      expandBilling: false,
      storageAction: { kind: "none" },
    });

    // Once authenticated on /login?billing=1, storage is cleared and PaymentsPanel stays expanded.
    const signedInBilling = resolveAuthPageIntent({
      path: "/login",
      params: new URLSearchParams("billing=1"),
      storedReturnTo: "/login?billing=1",
      isAuthenticated: true,
      isLoading: false,
      sawSignedOut: true,
    });
    expect(signedInBilling).toEqual({
      returnTo: undefined,
      returnToStorageKey: undefined,
      expandBilling: true,
      storageAction: { kind: "clear" },
    });
  });

  test("preserves deep links, special auth routes, and SSR hydration safety", () => {
    const preservedDeepLink = resolveAuthPageIntent({
      path: "/login",
      params: new URLSearchParams(),
      storedReturnTo: "/apps/demo-1",
      isAuthenticated: false,
      isLoading: false,
      sawSignedOut: true,
    });
    expect(preservedDeepLink.returnTo).toBe("/apps/demo-1");

    const explicitRedirect = resolveAuthPageIntent({
      path: "/sign-in",
      params: new URLSearchParams(),
      explicitReturnTo: "/apps/demo-2",
      isAuthenticated: true,
      isLoading: false,
      sawSignedOut: false,
    });
    expect(explicitRedirect.returnTo).toBe("/apps/demo-2");

    for (const specialPath of [
      "/device",
      "/download",
      "/validate-email",
      "/reset-password",
      "/confirm-email-change",
    ]) {
      const res = resolveAuthPageIntent({
        path: specialPath,
        params: new URLSearchParams(),
        isAuthenticated: false,
        isLoading: false,
        sawSignedOut: true,
      });
      expect(res.returnTo).toBeUndefined();
      expect(res.expandBilling).toBe(false);
    }

    const withRequestParam = resolveAuthPageIntent({
      path: "/login",
      params: new URLSearchParams("request=abc123"),
      isAuthenticated: false,
      isLoading: false,
      sawSignedOut: true,
    });
    expect(withRequestParam.returnTo).toBeUndefined();

    const ssrRender = resolveAuthPageIntent({
      path: "/login",
      params: null,
      isAuthenticated: false,
      isLoading: false,
      sawSignedOut: true,
    });
    expect(ssrRender.returnTo).toBeUndefined();
    expect(ssrRender.storageAction).toEqual({ kind: "none" });
  });
});

describe("Stripe checkout return (?billing=success) sync", () => {
  test("extractBillingSuccessStripTarget removes only billing=success while preserving other query params and hash", () => {
    expect(
      extractBillingSuccessStripTarget(
        "https://www.disposabl.dev/?billing=success",
      ),
    ).toBe("/");
    expect(
      extractBillingSuccessStripTarget(
        "https://www.disposabl.dev/?billing=success&tab=apps&demo=1#section",
      ),
    ).toBe("/?tab=apps&demo=1#section");
    expect(
      extractBillingSuccessStripTarget(
        "https://www.disposabl.dev/apps/my-app?foo=bar&billing=success#top",
      ),
    ).toBe("/apps/my-app?foo=bar#top");

    expect(
      extractBillingSuccessStripTarget(
        "https://www.disposabl.dev/?billing=cancel",
      ),
    ).toBeNull();
    expect(
      extractBillingSuccessStripTarget("https://www.disposabl.dev/"),
    ).toBeNull();
    expect(extractBillingSuccessStripTarget("not-a-valid-url")).toBeNull();
  });

  test("runBillingReturnSync retries with bounded backoff and stops early once credits or plan update", async () => {
    const delaysSeen: number[] = [];
    const responses = [
      { credits: 0, plan: null },
      { credits: 0, plan: null },
      { credits: 750, plan: "disposabl_starter" },
      { credits: 750, plan: "disposabl_starter" },
    ];
    let idx = 0;

    const result = await runBillingReturnSync({
      initialBalance: null,
      fetchStatus: async () => responses[idx++] ?? null,
      isCancelled: () => false,
      delaysMs: BILLING_RETURN_RETRY_DELAYS_MS,
      wait: async (ms) => {
        delaysSeen.push(ms);
        return true;
      },
    });

    expect(result).toEqual({
      attempts: 3,
      updated: true,
      latest: { credits: 750, plan: "disposabl_starter" },
      exhausted: true,
    });
    expect(delaysSeen).toEqual([1_500, 3_000]);
  });

  test("runBillingReturnSync stops immediately when initial balance already improves on first fetch", async () => {
    const delaysSeen: number[] = [];
    const result = await runBillingReturnSync({
      initialBalance: { credits: 0, plan: null },
      fetchStatus: async () => ({ credits: 10_000, plan: "disposabl_factory" }),
      isCancelled: () => false,
      wait: async (ms) => {
        delaysSeen.push(ms);
        return true;
      },
    });
    expect(result).toEqual({
      attempts: 1,
      updated: true,
      latest: { credits: 10_000, plan: "disposabl_factory" },
      exhausted: true,
    });
    expect(delaysSeen).toEqual([]);
    expect(
      hasBalanceImproved(
        { credits: 500, plan: "disposabl_starter" },
        { credits: 500, plan: "disposabl_factory" },
      ),
    ).toBe(true);
  });

  test("preserves pending checkout retry state across temporary authLoading and resumes retries when auth returns", async () => {
    // Temporary session refresh (authReady=false, authLoading=true) keeps pending checkout state;
    // explicit sign-out (authReady=false, authLoading=false) clears it.
    expect(shouldClearPendingBillingReturn(false, true)).toBe(false);
    expect(shouldClearPendingBillingReturn(true, false)).toBe(false);
    expect(shouldClearPendingBillingReturn(false, false)).toBe(true);

    const state = createPendingBillingReturnState(
      null,
      BILLING_RETURN_RETRY_DELAYS_MS,
    );
    let cancelledRun1 = false;
    const delaysRun1: number[] = [];

    // Run 1: initial fetch sees 0 credits, then temporary auth refresh cancels mid-wait.
    const run1 = await runBillingReturnSync({
      state,
      fetchStatus: async () => ({ credits: 0, plan: null }),
      isCancelled: () => cancelledRun1,
      wait: async (ms) => {
        delaysRun1.push(ms);
        cancelledRun1 = true;
        return false;
      },
    });
    expect(run1).toEqual({
      attempts: 1,
      updated: false,
      latest: { credits: 0, plan: null },
      exhausted: false,
    });
    expect(delaysRun1).toEqual([1_500]);
    expect(state.baseline).toEqual({ credits: 0, plan: null });
    expect(state.attempts).toBe(1);

    // Run 2: auth returns after session refresh, resumes with preserved state and detects delayed credits.
    const responses = [
      { credits: 0, plan: null },
      { credits: 750, plan: "disposabl_starter" },
    ];
    let idx = 0;
    const delaysRun2: number[] = [];
    const run2 = await runBillingReturnSync({
      state,
      fetchStatus: async () => responses[idx++] ?? null,
      isCancelled: () => false,
      wait: async (ms) => {
        delaysRun2.push(ms);
        return true;
      },
    });
    expect(run2).toEqual({
      attempts: 3,
      updated: true,
      latest: { credits: 750, plan: "disposabl_starter" },
      exhausted: true,
    });
    expect(delaysRun2).toEqual([3_000]);
  });

  test("runBillingReturnSync bounds retries, swallows fetch errors, and respects cancellation", async () => {
    let calls = 0;
    const bounded = await runBillingReturnSync({
      initialBalance: { credits: 0, plan: null },
      fetchStatus: async () => {
        calls += 1;
        if (calls === 1) throw new Error("transient network failure");
        return { credits: 0, plan: null };
      },
      isCancelled: () => false,
      wait: async () => true,
    });
    expect(bounded.attempts).toBe(4);
    expect(bounded.updated).toBe(false);
    expect(bounded.exhausted).toBe(true);

    let cancelled = false;
    let cancelCalls = 0;
    const aborted = await runBillingReturnSync({
      initialBalance: { credits: 0, plan: null },
      fetchStatus: async () => {
        cancelCalls += 1;
        return { credits: 0, plan: null };
      },
      isCancelled: () => cancelled,
      wait: async () => {
        cancelled = true;
        return false;
      },
    });
    expect(cancelCalls).toBe(1);
    expect(aborted.updated).toBe(false);
    expect(aborted.exhausted).toBe(false);
  });
});

describe("Chat connections gate parsing alignment", () => {
  test("parses missing-connection markers and reconnect prompts into the connections gate", () => {
    expect(
      parseChatGate("[[disposabl:connections]]\n\nConnect GitHub to continue."),
    ).toEqual({
      kind: "connections",
      checkoutUrls: {},
    });
    expect(
      parseChatGate("[[disposabl:connections]]\n\nConnect Convex to continue."),
    ).toEqual({
      kind: "connections",
      checkoutUrls: {},
    });
    expect(parseChatGate("Reconnect GitHub to continue.")).toEqual({
      kind: "connections",
      checkoutUrls: {},
      reconnectProvider: "github",
    });
    expect(parseChatGate("Reconnect Convex to continue.")).toEqual({
      kind: "connections",
      checkoutUrls: {},
      reconnectProvider: "convex",
    });
  });
});
