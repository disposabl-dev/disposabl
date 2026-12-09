declare namespace NodeJS {
  interface ProcessEnv {
    /** Convex deployment URL injected at build time (see lib/convex.ts). */
    VITE_CONVEX_URL?: string
  }
}
