const targets = {
  web: 'web', ios: 'ios', android: 'android', macos: 'macos', windows: 'windows', linux: 'linux',
  api: 'api', mcp: 'mcp', cli: 'cli', sdk: 'sdk', claudePlugin: 'claude-plugin', codexPlugin: 'codex-plugin',
} as const;

type Releases = Partial<Record<keyof typeof targets, { updatedAt?: number }>>;
export type LibraryApp = {
  appSlug: string;
  appName: string;
  _creationTime: number;
  lastPromptAt?: number;
  prod: Releases | null;
  live?: Releases | null;
};
type AppPage = { page: LibraryApp[]; continueCursor: string; isDone: boolean };

export async function loadAppList(read: (cursor: string | null) => AppPage | Promise<AppPage>, order: string) {
  const apps = new Map<string, LibraryApp>();
  let cursor: string | null = null;
  for (;;) {
    const result = await read(cursor);
    for (const app of result.page) apps.set(app.appSlug, app);
    if (result.isDone) break;
    if (!result.continueCursor || result.continueCursor === cursor) throw new Error('App pagination did not advance');
    cursor = result.continueCursor;
  }
  return [...apps.values()].map(app => {
    const platforms: string[] = [];
    let updated = Math.max(app._creationTime, app.lastPromptAt ?? 0);
    for (const [key, platform] of Object.entries(targets)) {
      const field = key as keyof typeof targets;
      const production = app.prod?.[field];
      const live = app.live?.[field];
      if (!production && !live) continue;
      platforms.push(platform);
      updated = Math.max(updated, production?.updatedAt ?? 0, live?.updatedAt ?? 0);
    }
    return {
      slug: app.appSlug, name: app.appName, icon: Array.from(app.appName.trim())[0]?.toUpperCase() ?? '',
      platforms, updated, created: app._creationTime,
    };
  }).sort((left, right) =>
    (order === 'created' ? 0 : right.updated - left.updated) ||
    right.created - left.created || left.slug.localeCompare(right.slug),
  ).map(({ slug, name, icon, platforms, updated }) => ({ slug, name, icon, platforms, updated }));
}
