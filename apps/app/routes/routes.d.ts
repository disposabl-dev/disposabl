// deno-lint-ignore-file
/* eslint-disable */
// biome-ignore: needed import
import type { OneRouter } from 'one'

declare module 'one' {
  export namespace OneRouter {
    export interface __routes<T extends string = string> extends Record<string, unknown> {
      StaticRoutes: `/`
      DynamicRoutes: `/threads/${OneRouter.SingleRoutePart<T>}`
      DynamicRouteTemplate: `/threads/[threadId]`
      IsTyped: true
      RouteTypes: {
        "/threads/[threadId]": RouteInfo<{ "threadId": string }, "/threads/[threadId]">
      }
    }
  }
}

type RouteInfo<Params extends object, Path extends string> = {
  Params: Params
  LoaderProps: import('one').LoaderProps<Params, OneRouter.LoaderSearchParams<Path>>
}