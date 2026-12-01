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

export async function deleteProject(token: string, projectId: number, teamId: number) {
  const project = await lookup(request<Project>("Convex", token, `/projects/${projectId}`));
  if (!project) return;
  if (project.id !== projectId || project.teamId !== teamId) {
    throw new ConvexError("Reconnect the Convex team that owns this app.");
  }
  await lookup(request<void>("Convex", token, `/projects/${projectId}/delete`, undefined, "POST"));
}

function keyMaterial(value: string) {
  const sep = value.lastIndexOf("|");
  return sep >= 0 ? value.slice(sep + 1) : "";
}

export async function createDeployKeys(token: string, project: Project, production: string) {
  const keys = new Map<string, string>();
  const [prod, preview] = await Promise.allSettled([
    request<{ deployKey?: string; deployKeyAdminKey?: string }>(
      "Convex", token, `/deployments/${production}/create_deploy_key`,
      { name: "github-actions-production" },
    ),
    request<{ previewDeployKey?: string; deployKey?: string; deployKeyAdminKey?: string }>(
      "Convex", token, `/projects/${project.id}/create_preview_deploy_key`,
      { name: "github-actions-preview" },
    ),
  ]);

  if (prod.status === "fulfilled") {
    const key = prod.value.deployKey ?? prod.value.deployKeyAdminKey ?? "";
    if (key.startsWith(`prod:${production}|`) && keyMaterial(key)) {
      keys.set("CONVEX_DEPLOY_KEY", key);
    } else {
      console.warn("Convex returned an unexpected production deploy key format.");
    }
  } else {
    console.warn("Could not mint Convex production deploy key:", prod.reason);
  }

  if (preview.status === "fulfilled") {
    const key = preview.value.previewDeployKey ?? preview.value.deployKey ?? preview.value.deployKeyAdminKey ?? "";
    if (key.startsWith(`preview:${project.teamSlug}:${project.slug}|`) && keyMaterial(key)) {
      keys.set("CONVEX_DEPLOY_KEY_PREVIEW", key);
    } else {
      console.warn("Convex returned an unexpected preview deploy key format.");
    }
  } else {
    console.warn("Could not mint Convex preview deploy key:", preview.reason);
  }

  return keys;
}
