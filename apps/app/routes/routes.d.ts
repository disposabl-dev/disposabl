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
        | `/changelog`
        | `/chat`
        | `/consent`
        | `/dashboard/billing`
        | `/downloads`
        | `/guides`
        | `/legal/privacy-policy`
        | `/legal/privacy`
        | `/legal/terms-of-use`
        | `/legal/terms`
        | `/pricing`
        | `/settings`
        | `/sign-in`
      DynamicRoutes:
        | `/apps/${OneRouter.SingleRoutePart<T>}/chat`
        | `/apps/${OneRouter.SingleRoutePart<T>}/data`
        | `/apps/${OneRouter.SingleRoutePart<T>}`
        | `/changelog/${OneRouter.SingleRoutePart<T>}`
        | `/chat/${OneRouter.SingleRoutePart<T>}`
      DynamicRouteTemplate:
        | `/apps/[slug]/chat`
        | `/apps/[slug]/data`
        | `/apps/[slug]`
        | `/changelog/[date]`
        | `/chat/[threadId]`
      IsTyped: true
      RouteTypes: {
        "/apps/[slug]": RouteInfo<{ "slug": string }, "/apps/[slug]">
        "/apps/[slug]/chat": RouteInfo<{ "slug": string }, "/apps/[slug]/chat">
        "/apps/[slug]/data": RouteInfo<{ "slug": string }, "/apps/[slug]/data">
        "/changelog/[date]": RouteInfo<{ "date": string }, "/changelog/[date]">
        "/chat/[threadId]": RouteInfo<{ "threadId": string }, "/chat/[threadId]">
      }
    }
  }
}

type RouteInfo<Params, Path extends string> = {
  Params: Params
  LoaderProps: import('one').LoaderProps<Params, OneRouter.LoaderSearchParams<Path>>
}