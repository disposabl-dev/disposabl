import { ConvexError } from "convex/values";
import { find, request } from "./http";

type Project = { id: number; name: string; slug: string; teamId: number; teamSlug: string };
type Deployment = { name: string; projectId: number; deploymentType: string; kind: string };
const slugPattern = /^[a-z0-9_-]+$/i;

export async function verifyTeam(token: string, expectedTeamId?: number) {
  const scope = await request<{ type: string; teamId?: number }>("Convex", token, "/token_details");
  if (
    scope.type !== "teamToken" ||
    !scope.teamId ||
    !Number.isSafeInteger(scope.teamId) ||
    scope.teamId < 1 ||
    (expectedTeamId !== undefined && scope.teamId !== expectedTeamId)
  ) {
    throw new ConvexError("Use a Convex team access token for the selected team.");
  }
  return scope.teamId;
}

export async function createConvexProject(token: string, teamId: number, slug: string) {
  const { id } = await request<{ id: number }>("Convex", token, `/teams/${teamId}/create_project`, "POST", {
    projectName: slug,
    deploymentType: "prod",
  });
  if (!Number.isSafeInteger(id) || id < 1) throw new ConvexError("Convex did not return a project ID.");
  return id;
}

export async function getProject(token: string, teamId: number, projectId: number, name: string) {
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
