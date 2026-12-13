// Native and server runtimes can count bytes as fetch consumes the body.
export function sendWithProgress(
  url: string,
  init: { method: string; headers: Record<string, string>; body: Blob },
  progress: (loaded: number) => void,
): Promise<Response> {
  if (!init.body.stream || typeof TransformStream === "undefined") {
    return fetch(url, init);
  }
  let loaded = 0;
  const body = init.body.stream().pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        controller.enqueue(chunk);
        loaded += chunk.byteLength;
        progress(loaded);
      },
    }),
  );
  const request = {
    ...init,
    headers: { ...init.headers, "Content-Length": String(init.body.size) },
    body,
    duplex: "half",
  };
  return fetch(url, request);
}
