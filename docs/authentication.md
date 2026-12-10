# Backend authentication

The backend always provides password signup, sign-in, session refresh, and
sign-out through Convex Auth. The chat and app mutations require a signed-in
user. App, preview, and deployment queries check ownership against that user's
active session.

Convex Auth v2 signs tokens with the deployment's own keys. The same setup runs
on local, preview, and production deployments. Access tokens last 60 seconds,
with a seven-day idle session timeout and a 30-day maximum session lifetime.
