import config from "../../../disposabl.json";

const selected = new Set(config.platforms);
export const platforms = {
  api: selected.has("api"),
  mcp: selected.has("mcp"),
};
