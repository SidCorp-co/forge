import { createFileRoute } from "@tanstack/react-router";
import { ClientHomePage } from "@/features/client-seat";
import { useParams } from "@/lib/navigation/router";
import { useAuth } from "@/providers/auth-provider";

function ClientProjectPage() {
  const slug = useParams<{ slug: string }>()?.slug;
  const { logout } = useAuth();
  return slug ? <ClientHomePage slug={slug} onSignOut={() => void logout()} /> : null;
}

export const Route = createFileRoute("/client/$slug/")({ component: ClientProjectPage });
