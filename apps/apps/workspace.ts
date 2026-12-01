import type { Result, Sources } from './app.contract.d.ts';
import { callPlatform } from './auth';

type PlatformResult = { status: string; mode?: string; url?: string; updatedAt?: number };
const platforms = ['web', 'android', 'ios', 'macos', 'linux', 'windows', 'claude-plugin', 'codex-plugin'] as const;
type Platform = typeof platforms[number];
type StoredPlatform = 'web' | 'android' | 'ios' | 'macos' | 'linux' | 'windows' | 'claudePlugin' | 'codexPlugin';
const storedKey = (platform: Platform): StoredPlatform =>
  platform === 'claude-plugin' ? 'claudePlugin' : platform === 'codex-plugin' ? 'codexPlugin' : platform;
type App = {
  appSlug: string;
  appName: string;
  githubOwner?: string;
  githubRepoName?: string;
  convexUrl?: string;
  lastPromptAt?: number;
  prod: Partial<Record<StoredPlatform, PlatformResult>> | null;
};
type Page<T> = { page: T[]; continueCursor: string; isDone: boolean };
type AgentMessage = { id: string; role: string; text: string; order: number; stepOrder: number; status: string };
type TurnTiming = { assistantMessageId: string; startedAt: number; finishedAt?: number };
type MessagePage = Page<AgentMessage> & {
  workspace?: {
    appSlug?: string;
    active?: { messageId: string; assistantMessageId: string; startedAt?: number; activity?: string; phase: string };
    timings?: TurnTiming[];
  };
  streams?: { kind: 'deltas'; deltas: { start: number; parts: { type: string; delta?: string }[] }[] };
};
type ConnectionStatus = { github: { connected: boolean; owner?: string }; convex: { connected: boolean; teamId?: number } };

const paginationOpts = (cursor: string | null, numItems: number) => ({ cursor, numItems });
const target = (slug: string, thread: string) => slug ? { appSlug: slug } : thread ? { threadId: thread } : {};
const signInRequired = (error: unknown) => error instanceof Error && error.message === 'SIGN_IN_REQUIRED';

function safeUrl(value?: string, kind: 'web' | 'native' | 'desktop' | 'plugin' | 'github' | 'convex' = 'web') {
  try {
    const url = new URL(value ?? '');
    if (url.protocol !== 'https:' || url.username || url.password) return '';
    if (kind === 'native' && (!['appdrop.app', 'www.appdrop.app'].includes(url.hostname) || !/^\/d\/[a-zA-Z0-9]+\/?$/.test(url.pathname))) return '';
    if (kind === 'desktop' && (url.hostname !== 'github.com' || !/^\/[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+\/releases\/download\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(url.pathname))) return '';
    if (kind === 'plugin' && (url.hostname !== 'github.com' || !/^\/[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+\/tree\/[a-zA-Z0-9._/-]+$/.test(url.pathname))) return '';
    if (kind === 'github' && (url.hostname !== 'github.com' || !/^\/[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+\/?$/.test(url.pathname))) return '';
    if (kind === 'convex' && (url.hostname !== 'dashboard.convex.dev' || !/^\/d\/[a-z0-9-]+\/?$/.test(url.pathname))) return '';
    return url.href;
  } catch {
    return '';
  }
}

function messages(result: MessagePage, now = Date.now()): Result<'loadOlder'> {
  const live = result.workspace?.active;
  const timingById = new Map<string, TurnTiming>();
  for (const timing of result.workspace?.timings ?? []) timingById.set(timing.assistantMessageId, timing);
  const streamed = result.streams?.deltas.slice().sort((a, b) => a.start - b.start)
    .flatMap(delta => delta.parts).filter(part => part.type === 'text-delta')
    .map(part => part.delta ?? '').join('') ?? '';
  return {
    cursor: result.isDone ? '' : result.continueCursor,
    messages: result.page.filter(message => message.role !== 'system')
      .sort((a, b) => a.order - b.order || a.stepOrder - b.stepOrder)
      .flatMap(message => {
        const activeReply = message.id === live?.assistantMessageId;
        const body = activeReply ? streamed || message.text : message.text;
        const timing = timingById.get(message.id);
        const startedAt = timing?.startedAt ?? (activeReply ? live?.startedAt : undefined);
        const finishedAt = activeReply ? undefined : timing?.finishedAt;
        const elapsed = activeReply && startedAt
          ? Math.max(0, Math.floor((now - startedAt) / 1000))
          : startedAt && finishedAt
            ? Math.max(1, Math.round((finishedAt - startedAt) / 1000))
            : -1;
        return body || activeReply ? [{ id: message.id, mine: message.role === 'user', body, working: activeReply, elapsed }] : [];
      }),
  };
}

export const workspaceSources = {
  async loadApps(_args, store) {
    const apps: Result<'loadApps'> = [];
    let cursor: string | null = null;
    do {
      const result: Page<App> = await callPlatform('apps/internal:list', { paginationOpts: paginationOpts(cursor, 100) }, store);
      for (const app of result.page) apps.push({ slug: app.appSlug, name: app.appName });
      cursor = result.isDone ? null : result.continueCursor;
    } while (cursor);
    return apps;
  },
  async loadWorkspace([slug, thread], store) {
    const [result, existing, initialPreviews] = await Promise.all([
      callPlatform<MessagePage>('agent/internal:getMessages', {
        ...target(slug, thread), paginationOpts: paginationOpts(null, 32), includeWorkspace: true,
      }, store),
      slug ? callPlatform<App | null>('apps/internal:get', { appSlug: slug }, store) : null,
      slug ? callPlatform<Page<{ platforms: { web?: PlatformResult } }>>('previews/internal:list', {
        appSlug: slug, paginationOpts: paginationOpts(null, 24), newestFirst: true,
      }, store).catch(() => null) : null,
    ]);
    const linkedSlug = result.workspace?.appSlug ?? '';
    const app = existing ?? (linkedSlug && !slug
      ? await callPlatform<App | null>('apps/internal:get', { appSlug: linkedSlug }, store) : null);
    const now = Date.now();
    const builds: Result<'loadWorkspace'>['builds'] = [];
    let latestDoneAt = 0;
    for (const platform of platforms) {
      const build = app?.prod?.[storedKey(platform)];
      const kind = platform === 'web' ? 'web' : platform === 'linux' || platform === 'windows' ? 'desktop' : platform === 'claude-plugin' || platform === 'codex-plugin' ? 'plugin' : 'native';
      if (build) {
        builds.push({ platform, status: build.status, mode: build.mode ?? '', url: safeUrl(build.url, kind) });
        if (build.status === 'done' && build.updatedAt && build.updatedAt > latestDoneAt) latestDoneAt = build.updatedAt;
      }
    }
    const timings = result.workspace?.timings ?? [];
    const latestTimingStart = timings.reduce((max, item) => Math.max(max, item.startedAt), 0);
    const buildStartedAt = app?.lastPromptAt ?? latestTimingStart;
    const anyBuilding = builds.some(build => build.status === 'building' || build.status === 'updating' || build.status === 'pending');
    const buildElapsed = anyBuilding && buildStartedAt > 0 ? Math.max(0, Math.floor((now - buildStartedAt) / 1000)) : -1;
    const builtSeconds = !anyBuilding && buildStartedAt > 0 && latestDoneAt >= buildStartedAt
      ? Math.max(1, Math.round((latestDoneAt - buildStartedAt) / 1000))
      : -1;
    const activeStartedAt = result.workspace?.active?.startedAt;
    const activeElapsed = activeStartedAt ? Math.max(0, Math.floor((now - activeStartedAt) / 1000)) : -1;
    const githubUrl = app?.githubOwner && app?.githubRepoName
      ? safeUrl(`https://github.com/${app.githubOwner}/${app.githubRepoName}`, 'github')
      : '';
    const convexUrl = app?.convexUrl ? safeUrl(app.convexUrl, 'convex') : '';
    const previews = initialPreviews ?? (app ? await callPlatform<Page<{ platforms: { web?: PlatformResult } }>>('previews/internal:list', {
      appSlug: app.appSlug, paginationOpts: paginationOpts(null, 24), newestFirst: true,
    }, store).catch(() => null) : null);
    const latestPreview = previews?.page.find(item => item.platforms.web)?.platforms.web;
    let preview = latestPreview ? safeUrl(latestPreview.url) : builds.find(build => build.platform === 'web')?.url ?? '';
    // Only generated app origins can run inside the workspace. The service itself opens externally.
    if (preview && !new URL(preview).hostname.endsWith('.disposabl.xyz')) preview = '';
    return {
      ...messages(result, now), builds, preview, previewStatus: latestPreview?.status ?? '',
      slug: app?.appSlug ?? '', name: app?.appName ?? '',
      active: result.workspace?.active?.messageId ?? '', phase: result.workspace?.active?.phase ?? '',
      activity: result.workspace?.active?.activity ?? '',
      activeElapsed, buildElapsed, builtSeconds, loadedAt: now, githubUrl, convexUrl,
    };
  },
  async loadOlder([slug, thread, cursor], store) {
    return messages(await callPlatform<MessagePage>('agent/internal:getMessages', {
      ...target(slug, thread), paginationOpts: paginationOpts(cursor, 32),
    }, store));
  },
  async sendPrompt([slug, thread, prompt], store) {
    try {
      const result = await callPlatform<{ threadId: string }>('agent/internal:sendMessage', { ...target(slug, thread), prompt }, store);
      return { thread: result.threadId, error: '' };
    } catch (error) {
      if (signInRequired(error)) return { thread: '', error: 'sign-in' };
      return { thread: '', error: error instanceof Error && error.message === 'AGENT_BUSY' ? 'busy' : 'send' };
    }
  },
  async stopPrompt([slug, thread, messageId], store) {
    const result = await callPlatform<{ accepted: boolean }>('agent/internal:abortMessage', { ...target(slug, thread), messageId }, store);
    return { ok: result.accepted };
  },
  async loadConnections(_args, store) {
    const { github, convex } = await callPlatform<ConnectionStatus>('connections/internal:status', {}, store);
    return { github: github.connected, githubOwner: github.owner ?? '', convex: convex.connected };
  },
  async startConnection([provider], store) {
    if (provider !== 'github' && provider !== 'convex') throw new Error('Unknown provider');
    const result = await callPlatform<{ url: string }>(`connections/${provider}/internal:connect`, {}, store);
    const url = safeUrl(result.url);
    if (!url) throw new Error('Invalid connection URL');
    return { url, provider };
  },
} satisfies Pick<Sources, 'loadApps' | 'loadWorkspace' | 'loadOlder' | 'sendPrompt' | 'stopPrompt' | 'loadConnections' | 'startConnection'>;
