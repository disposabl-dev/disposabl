// deno-lint-ignore-file
/* eslint-disable */
// biome-ignore: needed import
import type { OneRouter } from 'one'

declare module 'one' {
  export namespace OneRouter {
    export interface __routes<T extends string = string> extends Record<string, unknown> {
      StaticRoutes:
        | `/`
        | `/apps`
        | `/chats/new`
        | `/chats`
        | `/downloads`
      DynamicRoutes:
        | `/apps/${OneRouter.SingleRoutePart<T>}/chat`
        | `/apps/${OneRouter.SingleRoutePart<T>}`
        | `/threads/${OneRouter.SingleRoutePart<T>}`
      DynamicRouteTemplate:
        | `/apps/[appId]/chat`
        | `/apps/[appId]`
        | `/threads/[threadId]`
      IsTyped: true
      RouteTypes: {
        "/apps/[appId]": RouteInfo<{ "appId": string }, "/apps/[appId]">
        "/apps/[appId]/chat": RouteInfo<{ "appId": string }, "/apps/[appId]/chat">
        "/threads/[threadId]": RouteInfo<{ "threadId": string }, "/threads/[threadId]">
      }
    }
  }
}

type RouteInfo<Params extends object, Path extends string> = {
  Params: Params
  LoaderProps: import('one').LoaderProps<Params, OneRouter.LoaderSearchParams<Path>>
}