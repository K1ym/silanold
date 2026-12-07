import { createFileRoute, redirect } from "@tanstack/react-router";

import { IssuesPage } from "../components/issue/IssuesPage";
import { issuesSearchFromUrl } from "../components/issue/issuesSearch.logic";

export const Route = createFileRoute("/_chat/issues")({
  beforeLoad: () => {
    throw redirect({ to: "/silan", replace: true });
  },
  validateSearch: issuesSearchFromUrl,
  component: IssuesPage,
});
