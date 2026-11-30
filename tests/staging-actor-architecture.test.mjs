import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const root = process.cwd();
const sourceExtensions = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs"]);

async function filesBelow(relativePath) {
  const absolute = path.join(root, relativePath);
  const entries = await readdir(absolute, { withFileTypes: true }).catch(() => []);
  const files = [];
  for (const entry of entries) {
    const child = path.join(relativePath, entry.name);
    if (entry.isDirectory()) files.push(...await filesBelow(child));
    else if (sourceExtensions.has(path.extname(entry.name))) files.push(child);
  }
  return files;
}

test("staging has no legacy Staff pages or API namespace", async () => {
  const appFiles = await filesBelow("app");
  assert.equal(appFiles.some(file => file.startsWith("app/staff/")), false);
  assert.equal(appFiles.some(file => file.startsWith("app/api/staff/")), false);
  assert.equal(appFiles.some(file => file.startsWith("app/admin/staff/")), false);
  assert.equal(appFiles.some(file => file.startsWith("app/api/admin/staff/")), false);
});

test("active staging source does not import or invoke Staff authorization", async () => {
  const roots = ["app", "lib/server", "components"];
  const files = (await Promise.all(roots.map(filesBelow))).flat();
  const forbidden = [
    /staff-workspace-auth/,
    /staff-permission-grants-core/,
    /authorizeStaffWorkspace/,
    /hasStaffActionPermission/,
    /staffActionPermissions/,
    /staffActionPermissionGrants/,
    /\/api\/staff\//,
    /\/staff\//,
  ];
  const violations = [];
  for (const file of files) {
    const source = await readFile(path.join(root, file), "utf8");
    for (const pattern of forbidden) {
      if (pattern.test(source)) violations.push(file + " matches " + pattern);
    }
  }
  assert.deepEqual(violations, []);
});

test("PUDO network governance is Admin-authorized and partner operations remain partner-authorized", async () => {
  const adminRoute = await readFile(path.join(root, "app/api/admin/pudo-network-connections/route.ts"), "utf8");
  const adminDecisionRoute = await readFile(path.join(root, "app/api/admin/pudo-network-connections/[connectionId]/route.ts"), "utf8");
  const partnerRoute = await readFile(path.join(root, "app/api/pudo-partner/operations/[locationId]/route.ts"), "utf8");
  assert.match(adminRoute, /authorizeAdminRequest/);
  assert.match(adminDecisionRoute, /authorizeAdminRequest/);
  assert.match(partnerRoute, /authorizePudoPartner/);
  assert.doesNotMatch(adminRoute + adminDecisionRoute + partnerRoute, /authorizeStaffWorkspace|hasStaffActionPermission/);
});
