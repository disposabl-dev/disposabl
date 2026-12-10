import { ConvexError } from "convex/values";
import { find, request } from "./providers";

type Project = { id: number; name: string; slug: string; teamId: number; teamSlug: string };
type Deployment = { name: string; projectId: number; deploymentType: string; kind: string };
const slugPattern = /^[a-z0-9_-]+$/;

async function verifyTeam(token: string, teamId: number) {
  const scope = await request<{ type: string; teamId?: number }>("Convex", token, "/token_details");
  if (scope.type !== "teamToken" || scope.teamId !== teamId) {
    throw new ConvexError("The Convex connection does not match the app's team.");
  }

}

async function findProject(token: string, teamId: number, name: string) {
  const { items } = await request<{ items: Project[] }>(
    "Convex", token, `/teams/${teamId}/projects?q=${encodeURIComponent(name)}`,
  );
  const matches = items.filter(item => item.name === name);
  if (matches.length > 1) throw new ConvexError("Multiple Convex projects match this app.");
  return matches[0];
}

export async function ensureProject(token: string, teamId: number, name: string, projectId?: number) {
  await verifyTeam(token, teamId);
  let project: Project | undefined;
  if (projectId) {
    project = await request<Project>("Convex", token, `/projects/${projectId}`);
  } else {
    const path = `/teams/${teamId}`;
    project = await findProject(token, teamId, name);
    if (!project) {
      try {
        const created = await request<{ id: number }>("Convex", token, `${path}/create_project`, "POST", {
          projectName: name,
          deploymentType: "prod",
        });
        if (!Number.isSafeInteger(created.id) || created.id < 1) {
          throw new ConvexError("Convex did not return a project ID.");
        }
        project = await request<Project>("Convex", token, `/projects/${created.id}`);
      } catch (error) {
        project = await findProject(token, teamId, name);
        if (!project) throw error;
      }
    }
  }
  if (project.teamId !== teamId || project.name !== name || !Number.isSafeInteger(project.id) ||
      project.id < 1 || !slugPattern.test(project.slug) || !slugPattern.test(project.teamSlug)) {
    throw new ConvexError("The Convex project does not match this app.");
  }
  return project;
}

export async function deleteProject(token: string, teamId: number, name: string, projectId?: number) {
  await verifyTeam(token, teamId);
  const project = projectId === undefined
    ? await findProject(token, teamId, name)
    : await find(request<Project>("Convex", token, `/projects/${projectId}`));
  if (!project) return;
  if (project.teamId !== teamId || (projectId !== undefined && project.id !== projectId)) {
    throw new ConvexError("The Convex project does not match this app.");
  }
  await find(request("Convex", token, `/projects/${project.id}/delete`, "POST"));
}

export async function ensureProduction(token: string, projectId: number) {
  const path = `/projects/${projectId}`;
  const existing = await find(request<Deployment>("Convex", token, `${path}/deployment?defaultProd=true`));
  const deployment = existing ?? await request<Deployment>("Convex", token, `${path}/create_deployment`, "POST", { type: "prod" });
  if (deployment.projectId !== projectId || deployment.deploymentType !== "prod" ||
      deployment.kind !== "cloud" || !/^[a-z0-9-]+$/.test(deployment.name)) {
    throw new ConvexError("The production deployment does not match this app's Convex project.");
  }
  return deployment.name;
}

export async function createDeployKey(token: string, project: Project, production: string, kind: "production" | "preview") {
  const prefix = kind === "production"
    ? `prod:${production}|`
    : `preview:${project.teamSlug}:${project.slug}|`;
  const path = kind === "production"
    ? `/deployments/${production}/create_deploy_key`
    : `/projects/${project.id}/create_preview_deploy_key`;
  const response = await request<{ deployKey?: string; previewDeployKey?: string }>(
    "Convex", token, path, "POST", { name: `github-actions-${kind}` },
  );
  const key = kind === "production" ? response.deployKey : response.previewDeployKey;
  if (!key?.startsWith(prefix) || !key.slice(prefix.length)) {
    throw new ConvexError(`Convex did not issue an app-scoped ${kind} deploy key.`);
  }
  return key;
}
