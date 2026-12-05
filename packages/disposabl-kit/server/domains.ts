const suffix = ".disposabl.xyz";
export const appSlugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const convexSitePattern = /^https:\/\/[a-z0-9-]+\.convex\.site\/?$/;

export function appOrigin(slug: string) {
  return `https://${slug}${suffix}`;
}

export function previewOrigin(appSlug: string, repositoryId: number, pullRequest: number) {
  const ref = `--pr-${pullRequest}`;
  const label = appSlug + ref;
  return appOrigin(label.length <= 63
    ? label
    : `${appSlug.slice(0, 20).replace(/-$/, "")}--${repositoryId}${ref}`);
}

export function branchPreviewOrigin(previewSlug: string, repositoryId: number, pullRequest: number) {
  if (previewSlug.length <= 63) return appOrigin(previewSlug);
  const suffix = `--${repositoryId}--${pullRequest}`;
  const prefix = previewSlug.slice(0, 63 - suffix.length).replace(/-+$/, "");
  return appOrigin(prefix + suffix);
}

export function hostnameLabel(hostname: string) {
  return /^([a-z0-9][a-z0-9-]{0,62})\.disposabl\.xyz$/.exec(hostname)?.[1];
}

export function brandedResult<T extends { url?: string }>(result: T | undefined, origin: string) {
  if (!result?.url) return result;
  const url = new URL(result.url);
  return convexSitePattern.test(url.origin) ? { ...result, url: origin + url.pathname } : result;
}
