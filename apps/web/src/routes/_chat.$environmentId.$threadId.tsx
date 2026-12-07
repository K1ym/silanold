import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_chat/$environmentId/$threadId")({
  beforeLoad: () => {
    throw redirect({ to: "/silan", replace: true });
  },
  component: () => null,
});
