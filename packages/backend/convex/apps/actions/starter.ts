import assets from "../../../../create-disposabl-app/assets.json";
import { deployScript, deployWorkflow } from "../../../../create-disposabl-app/deploy.mjs";
import { createStarter } from "../../../../create-disposabl-app/starter.mjs";
import type { Doc } from "../../_generated/dataModel";

export function starterFiles(app: Pick<Doc<"apps">, "name" | "slug" | "platforms" | "features">, receiver: string) {
  return {
    ...createStarter(app),
    ...assets,
    ".disposabl-app": app.slug + "\n",
    ".github/workflows/deploy.yml": deployWorkflow("main", receiver),
    "scripts/deploy.sh": deployScript,
  };
}
