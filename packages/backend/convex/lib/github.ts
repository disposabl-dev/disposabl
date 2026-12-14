import { env } from "../_generated/server";

const slug = env.DISPOSABL_GITHUB_APP_SLUG?.trim() || "disposabl-dev";
export const githubConnectionUrl = `https://github.com/apps/${encodeURIComponent(slug)}/installations/new`;
