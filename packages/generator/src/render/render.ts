import { kebabCase } from "../ir/naming.js";
import type { ApiDefinition } from "../ir/types.js";
import { renderModel, renderSchema } from "./models.js";
import { renderClient, renderIndex, renderPackageJson, renderReadme, renderTsconfig } from "./project.js";
import { renderService } from "./services.js";

export interface RenderOptions {
  packageName: string;
}

/** IR → file contents, keyed by path relative to the SDK root. Pure and deterministic. */
export function renderSdk(api: ApiDefinition, { packageName }: RenderOptions): Map<string, string> {
  const files = new Map<string, string>();
  files.set("package.json", renderPackageJson(api, packageName));
  files.set("tsconfig.json", renderTsconfig());
  files.set("README.md", renderReadme(api, packageName));
  for (const model of api.models) {
    files.set(`src/models/${kebabCase(model.name)}.ts`, renderModel(model));
    files.set(`src/schemas/${kebabCase(model.name)}.ts`, renderSchema(model));
  }
  for (const service of api.services) files.set(`src/services/${kebabCase(service.name)}.ts`, renderService(service));
  files.set("src/client.ts", renderClient(api));
  files.set("src/index.ts", renderIndex(api));
  return files;
}
