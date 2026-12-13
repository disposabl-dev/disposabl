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

## User files

The local Convex files component owns its schema and storage. The app derives the
owner from the signed-in session. Web, mobile and API clients use the same flow.

1. Call the `files:generateUploadUrl` mutation with an optional `contentType`.
   It returns `{ fileId, url, method, contentType }`.
2. Send the raw file bytes directly to `url` with the returned method and exact
   `Content-Type`. Track progress using bytes sent and total bytes in the HTTP
   client. Keep signed URLs private and send the Convex auth token only to Convex.
3. After a successful transfer, call the `files:completeUpload` action with
   `{ fileId }` for PUT or `{ fileId, storageId }` for POST. The POST response
   supplies `storageId`. Retrying completion with the same arguments is safe.
4. Store `fileId`. Call the `files:getFile` mutation with `{ fileId }` for a
   download URL. Anyone with that URL can download the file while it is valid.

New uploads use the first complete set of `B2_*` or `R2_*` variables, then fall
back to Convex File Storage. Each set requires `BUCKET`, `ENDPOINT`,
`ACCESS_KEY_ID` and `SECRET_ACCESS_KEY`. Use the HTTPS S3 endpoint without the
bucket name. A regional Backblaze endpoint also works under `R2_*`. Keep each
bucket configured until its files are removed. Use private buckets with read,
write and delete access, including version deletion for B2. For browsers, allow
PUT, GET and the Content-Type header from the app's origins in bucket CORS.

### Account deletion

Call the internal mutation in the same transaction that removes a user.

```ts
await ctx.runMutation(internal.files.deleteUserFiles, { userId });
await ctx.db.delete("users", userId);
```

Direct database edits bypass this hook. Cleanup continues in batches of 50.
Bucket deletion runs in the background and retries failures. Recent objects
get another pass after upload URLs expire. Pending uploads expire after two
hours. A daily job removes unclaimed Convex blobs older than a day.
