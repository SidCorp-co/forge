import { Outlet, createFileRoute } from "@tanstack/react-router";
import { SignInStopped } from "@/features/auth/components/sign-in-stopped";
import { useLoginRedirect } from "@/features/auth/use-login-redirect";
import { useAuth } from "@/providers/auth-provider";
import { WorkspaceLoading } from "../_workspace/-loading";

// The client seat's own pages (REQ-123): signed in, and outside the workspace shell, whose rail,
// search and chat are the technical side the seat never reaches.
function ClientLayout() {
  const { user, isLoading } = useAuth();
  const { stopped } = useLoginRedirect(!isLoading && !user, !!user);
  if (stopped) return <SignInStopped />;
  if (!user) return <WorkspaceLoading />;
  return <Outlet />;
}

export const Route = createFileRoute("/client")({ component: ClientLayout });
