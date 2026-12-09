import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  DashboardConfigSchema,
  FloorManifestV1Schema,
} from "../src/schema/dashboardConfig.ts";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(scriptDir, "..");
const schemasDir = path.join(frontendDir, "schemas");

fs.mkdirSync(schemasDir, { recursive: true });

const outputs = [
  {
    filename: "dashboard-config.v1.schema.json",
    schema: z.toJSONSchema(DashboardConfigSchema),
  },
  {
    filename: "floor-manifest.v1.schema.json",
    schema: z.toJSONSchema(FloorManifestV1Schema),
  },
];

for (const { filename, schema } of outputs) {
  const targetPath = path.join(schemasDir, filename);
  fs.writeFileSync(targetPath, `${JSON.stringify(schema, null, 2)}\n`, "utf8");
  console.log(`Wrote ${path.relative(frontendDir, targetPath)}`);
}
