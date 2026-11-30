import { ConvexError } from "convex/values";
import { lookup, request } from "./provider";

type Project = { id: number; name: string; slug: string; teamId: number; teamSlug: string };
type Deployment = { name: string; projectId: number; deploymentType: string; kind: string };

export async function ensureProject(token: string, teamId: number, name: string) {
  const { type, teamId: tokenTeamId } = await request<{ type: string; teamId?: number }>("Convex", token, "/token_details");
  if (type !== "teamToken" || tokenTeamId !== teamId) {
    throw new ConvexError("The Convex connection does not match this app's team.");
  }

  const find = async () => {
    const { items } = await request<{ items: Project[] }>(
      "Convex", token, `/teams/${teamId}/projects?q=${encodeURIComponent(name)}`,
    );
    const matches = items.filter(project => project.name === name);
    if (matches.length > 1) throw new ConvexError("Multiple Convex projects match this app.");
    return matches[0];
  };
  let project = await find();
  if (!project) {
    try {
      const created = await request<{ id: number }>(
        "Convex", token, `/teams/${teamId}/create_project`, { projectName: name, deploymentType: "prod" },
      );
      if (!Number.isSafeInteger(created.id) || created.id < 1) {
        throw new ConvexError("Convex did not return a project ID.");
      }
      project = await request<Project>("Convex", token, `/projects/${created.id}`);
    } catch (error) {
      project = await find();
      if (!project) throw error;
    }
  }
  if (project.name !== name || project.teamId !== teamId || !Number.isSafeInteger(project.id) || project.id < 1
    || !/^[a-z0-9_-]+$/.test(project.slug) || !/^[a-z0-9_-]+$/.test(project.teamSlug)) {
    throw new ConvexError("The Convex project does not match this app.");
  }
  return project;
}

export async function ensureProductionDeployment(token: string, projectId: number) {
  const path = `/projects/${projectId}`;
  const find = () => lookup(request<Deployment>("Convex", token, `${path}/deployment?defaultProd=true`));
  let deployment = await find();
  if (!deployment) {
    try {
      deployment = await request<Deployment>("Convex", token, `${path}/create_deployment`, { type: "prod" });
    } catch (error) {
      deployment = await find();
      if (!deployment) throw error;
    }
  }
  if (deployment.kind !== "cloud" || deployment.deploymentType !== "prod" || deployment.projectId !== projectId
    || !/^[a-z0-9-]+$/.test(deployment.name)) {
    throw new ConvexError("The Convex production deployment does not match this app.");
  }
  return deployment.name;
}

export async function ensurePreviewDeployment(token: string, projectId: number, identifier: string) {
  const path = `/projects/${projectId}`;
  const reference = `preview/${identifier}`;
  const find = () => lookup(request<Deployment>("Convex", token, `${path}/deployment?reference=${encodeURIComponent(reference)}`));
  let deployment = await find();
  if (!deployment) {
    try {
      deployment = await request<Deployment>("Convex", token, `${path}/create_deployment`, { type: "preview", reference: identifier });
    } catch (error) {
      deployment = await find();
      if (!deployment) throw error;
    }
  }
  if (deployment.kind !== "cloud" || deployment.deploymentType !== "preview" || deployment.projectId !== projectId ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(deployment.name)) throw new ConvexError("Convex preview deployment mismatch.");
  return deployment.name;
}

export async function getProject(token: string, projectId: number, teamId: number) {
  const project = await request<Project>("Convex", token, `/projects/${projectId}`);
  if (project.id !== projectId || project.teamId !== teamId) throw new ConvexError("Reconnect the Convex team that owns this app.");
  return project;
}
