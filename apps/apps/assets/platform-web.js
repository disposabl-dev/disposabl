// Sign-in callbacks run only in the top-level web app.
if (window.top === window.self) {
  globalThis.exactPlatformWeb = true;
  // A top-level form lets the browser follow the OAuth redirect to the client.
  globalThis.submitMcpConsent = (request, decision, userCode) => {
    const form = document.createElement('form');
    form.method = 'post';
    form.action = '/api/mcp/consent';
    for (const [name, value] of Object.entries({ request, decision, userCode })) {
      const field = document.createElement('input');
      field.type = 'hidden';
      field.name = name;
      field.value = value;
      form.append(field);
    }
    document.body.append(form);
    form.requestSubmit();
  };
}
