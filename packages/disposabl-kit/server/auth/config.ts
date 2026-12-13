import { convexAuthProvider } from "@convex-dev/auth/server";
import { authenticationEnabled } from "../../features";

export default { providers: authenticationEnabled ? [convexAuthProvider()] : [] };
