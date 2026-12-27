import { useEffect } from "react";
import { useClientSeats } from "@/features/client-seat";
import { useProjects } from "@/features/projects";
import { useRouter } from "@/lib/navigation/router";

/**
 * Whether the person reaches the workspace as a client seat alone (no project of their own), sent to
 * the seat's page (REQ-123). True also while that is being read for a person with no project.
 */
export function useClientSeatOnly(signedIn: boolean): boolean {
  const router = useRouter();
  const projects = useProjects();
  const none = signedIn && projects.data?.length === 0;
  const seats = useClientSeats(none);
  const slug = none ? seats.data?.projects[0]?.slug : undefined;
  useEffect(() => {
    if (slug) router.replace(`/client/${slug}`);
  }, [slug, router]);
  return none && (seats.isPending || !!slug);
}
