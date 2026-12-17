import type * as SqlClient from "effect/sql/SqlClient";

import { makeExportDataPackage } from "./dataPackageExport.ts";
import { makeImportDataPackage } from "./dataPackageImport.ts";
import type { SilanServiceContext } from "./shared.ts";

export function makeDataPackageMethods(ctx: SilanServiceContext, sql: SqlClient.SqlClient) {
  const deps = {
    sql,
    store: ctx.store,
    settingsService: ctx.settingsService,
    authorizeClient: ctx.actions.authorizeClient,
  };
  return {
    exportDataPackage: makeExportDataPackage(deps),
    importDataPackage: makeImportDataPackage(deps),
  };
}
