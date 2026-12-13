# Convex backend

Run `bun install` at the repository root. From `packages/backend`, run the
following command to select a development deployment and refresh `convex/_generated/`.

```sh
bunx convex dev --once
```

Commit the generated files and keep `.env.local` private. To check the backend
without creating an account, run the auth query. It should return `false`.

```sh
bunx convex run auth:isAuthenticated '{}'
```

## Files

Pass a signed-in Convex client and a `File` or `Blob`. Store the returned file ID.
Call `getFile` whenever you need a download URL.

```ts
import { uploadFile, getFile } from "@disposabl/sdk/files";

const fileId = await uploadFile(client, file, {
  onProgress: (percent) => console.log(percent),
});
const url = await getFile(client, fileId);
```

The optional callback reports 0–100. Browsers report bytes sent. Streaming
native and server clients report bytes read by `fetch`. Runtimes without
progress support report start and completion. Only a successful upload
reaches 100.

### Storage selection

On the Convex deployment, set the four variables for each private bucket.
New uploads use the first complete configuration in this order.

| Provider | Bucket | S3 endpoint | Key ID | Secret |
| --- | --- | --- | --- | --- |
| Backblaze B2 | `B2_BUCKET` | `B2_ENDPOINT` | `B2_ACCESS_KEY_ID` | `B2_SECRET_ACCESS_KEY` |
| Cloudflare R2 | `R2_BUCKET` | `R2_ENDPOINT` | `R2_ACCESS_KEY_ID` | `R2_SECRET_ACCESS_KEY` |
| Convex File Storage | No configuration needed | | | |

Use an HTTPS endpoint without the bucket name. One's existing `R2_*`
configuration also works with `https://s3.<region>.backblazeb2.com`.
Keep the original bucket configured to read its files after a switch.
A failed transfer raises an error and stays on the selected provider.

For web clients, add this rule to the bucket's existing S3 CORS rules.
Replace the example origin with the app's origin, including the port for
local development. See [B2 CORS](https://www.backblaze.com/docs/cloud-storage-enable-cors-with-the-s3-compatible-api)
and [R2 CORS](https://developers.cloudflare.com/r2/buckets/cors/).

```json
{
  "AllowedOrigins": ["https://app.example.com"],
  "AllowedMethods": ["PUT", "GET"],
  "AllowedHeaders": ["Content-Type"]
}
```

### Other API and mobile clients

1. Call the authenticated Convex mutation `files:generateUploadUrl` with
   `{ contentType }`. Use an empty string for an unknown type.
2. Send the raw file directly to the returned `url` using its `method` and
   exact `contentType` as the `Content-Type` header. Keep the app token on
   Convex calls only. Check for a successful HTTP status.
3. For `POST`, call `files:finishConvexUpload` with the original `fileId` and
   the response's `storageId`. For `PUT`, the file ID is ready immediately.
4. Call `files:getFile` with `{ fileId }` as the owner to get a download URL.

Treat all URLs as bearer credentials. Upload links last one hour. B2 and R2
download links last five minutes. [Convex download links](https://docs.convex.dev/file-storage/serve-files)
remain valid until deletion. Transfers use a single request, so retry an
interrupted upload from the start. [Convex upload requests](https://docs.convex.dev/file-storage/upload-files)
have a two-minute timeout.
