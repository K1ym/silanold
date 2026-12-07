import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/projects/$projectKey")({
  beforeLoad: () => {
    throw redirect({ to: "/silan", replace: true });
  },
});
