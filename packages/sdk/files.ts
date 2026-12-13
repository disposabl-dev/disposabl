import { api } from "backend/convex/_generated/api.js";
import type { Id } from "backend/convex/_generated/dataModel";
import type {
  FunctionArgs,
  FunctionReference,
  FunctionReturnType,
} from "convex/server";
import { sendWithProgress } from "#upload";

type Mutation<F extends FunctionReference<"mutation">> = (
  fn: F,
  args: FunctionArgs<F>,
) => Promise<FunctionReturnType<F>>;

type Client = {
  mutation: Mutation<typeof api.files.generateUploadUrl> &
    Mutation<typeof api.files.finishConvexUpload> &
    Mutation<typeof api.files.getFile>;
};

export type FileId = Id<"files">;

/** Upload raw bytes directly to storage. Progress is an integer from 0 to 100. */
export async function uploadFile(
  client: Client,
  file: Blob,
  { onProgress }: { onProgress?: (percent: number) => void } = {},
): Promise<FileId> {
  onProgress?.(0);
  const { url, method, contentType, fileId } = await client.mutation(
    api.files.generateUploadUrl,
    { contentType: file.type },
  );
  const init = { method, headers: { "Content-Type": contentType }, body: file };
  let last = 0;
  const response =
    onProgress && file.size
      ? await sendWithProgress(url, init, (loaded) => {
          // Only report 100% once the file ID can be used.
          const percent = Math.min(99, Math.floor((100 * loaded) / file.size));
          if (percent > last) {
            last = percent;
            onProgress(percent);
          }
        })
      : await fetch(url, init);

  if (!response.ok) throw new Error(`Upload failed (HTTP ${response.status})`);
  if (method === "POST") {
    const { storageId } = await response.json();
    await client.mutation(api.files.finishConvexUpload, { fileId, storageId });
  }
  onProgress?.(100);
  return fileId;
}

/** Resolve a file ID to a download URL for the signed-in owner. */
export function getFile(client: Client, fileId: FileId): Promise<string> {
  return client.mutation(api.files.getFile, { fileId });
}
