import { Navigate, createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/threads/$environmentId/$threadId")({
  beforeLoad: () => {
    throw redirect({ to: "/silan", replace: true });
  },
  component: function ThreadLinkRedirect() {
    return <Navigate to="/silan" replace />;
  },
});
