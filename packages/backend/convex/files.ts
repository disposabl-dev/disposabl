import { fileApi } from "@disposabl/kit/server/lib/files";
import { components } from "./_generated/api";

export const { generateUploadUrl, getFile } = fileApi(components.files);
