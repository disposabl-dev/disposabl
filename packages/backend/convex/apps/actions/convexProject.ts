import { ConvexError } from "convex/values";
import { find, request } from "./providers";

type Project = { id: number; name: string; slug: string; teamId: number; teamSlug: string; tags: string[] };
type Deployment = { name: string; projectId: number; deploymentType: string; kind: string };
const slugPattern = /^[a-z0-9_-]+$/i;

export async function verifyTeam(token: string, teamId: number) {
  const scope = await request<{ type: string; teamId?: number }>("Convex", token, "/token_details");
  if (scope.type !== "teamToken" || scope.teamId !== teamId) {
    throw new ConvexError("The Convex connection does not match the app's team.");
  }
}

async function findProject(token: string, teamId: number, name: string) {
  const { items, pagination } = await request<{ items: Project[]; pagination: { hasMore: boolean } }>(
    "Convex",
    token,
    `/teams/${teamId}/projects?q=${encodeURIComponent(name)}`,
  );
  const matches = items.filter((item) => item.name === name);
  if (pagination.hasMore || matches.length > 1)
    throw new ConvexError("Multiple Convex projects match this app.");
  return matches[0];
}

export async function ensureProject(
  token: string,
  teamId: number,
  name: string,
  tag: string,
  projectId?: number,
) {
  // A create can succeed just before the action loses its response. Only
  // recover a project by name if it also has our independent app tag.
  if (projectId === undefined) {
    const match = await findProject(token, teamId, name);
    if (match) {
      if (!match.tags.includes(tag)) throw new ConvexError("A different Convex project uses this name.");
      projectId = match.id;
    } else {
      const created = await request<{ id: number }>(
        "Convex",
        token,
        `/teams/${teamId}/create_project`,
        "POST",
        {
          projectName: name,
          deploymentType: "prod",
          tags: [tag],
        },
      );
      projectId = created.id;
    }
  }
  if (!Number.isSafeInteger(projectId) || projectId < 1)
    throw new ConvexError("Convex did not return a project ID.");
  const project = await request<Project>("Convex", token, `/projects/${projectId}`);
  if (
    project.id !== projectId ||
    project.teamId !== teamId ||
    project.name !== name ||
    !slugPattern.test(project.slug) ||
    !slugPattern.test(project.teamSlug)
  ) {
    throw new ConvexError("The Convex project does not match this app.");
  }
  return project;
}

export async function ensureProduction(token: string, projectId: number) {
  const path = `/projects/${projectId}`;
  const existing = await find(request<Deployment>("Convex", token, `${path}/deployment?defaultProd=true`));
  const deployment =
    existing ??
    (await request<Deployment>("Convex", token, `${path}/create_deployment`, "POST", { type: "prod" }));
  if (
    deployment.projectId !== projectId ||
    deployment.deploymentType !== "prod" ||
    deployment.kind !== "cloud" ||
    !/^[a-z0-9-]+$/.test(deployment.name)
  ) {
    throw new ConvexError("The production deployment does not match this app's Convex project.");
  }
  return deployment.name;
}

export async function createDeployKey(
  token: string,
  project: Project,
  production: string,
  kind: "production" | "preview",
) {
  const prefix =
    kind === "production" ? `prod:${production}|` : `preview:${project.teamSlug}:${project.slug}|`;
  const path =
    kind === "production"
      ? `/deployments/${production}/create_deploy_key`
      : `/projects/${project.id}/create_preview_deploy_key`;
  const response = await request<{ deployKey?: string; previewDeployKey?: string }>(
    "Convex",
    token,
    path,
    "POST",
    { name: `github-actions-${kind}` },
  );
  const key = kind === "production" ? response.deployKey : response.previewDeployKey;
  if (!key?.startsWith(prefix) || !key.slice(prefix.length)) {
    throw new ConvexError(`Convex did not issue an app-scoped ${kind} deploy key.`);
  }
  return key;
}
