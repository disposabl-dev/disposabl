// Browser fetch doesn't expose upload progress. XHR reports bytes sent.
export function sendWithProgress(
  url: string,
  init: { method: string; headers: Record<string, string>; body: Blob },
  progress: (loaded: number) => void,
): Promise<Response> {
  if (typeof XMLHttpRequest === "undefined") return fetch(url, init);
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.upload.onprogress = (event) => progress(event.loaded);
    xhr.onerror = () => reject(new Error("Upload failed"));
    xhr.onabort = () => reject(new Error("Upload aborted"));
    xhr.onload = () => {
      resolve(new Response(xhr.responseText || null, { status: xhr.status }));
    };
    xhr.open(init.method, url);
    xhr.setRequestHeader("Content-Type", init.headers["Content-Type"]);
    xhr.send(init.body);
  });
}
