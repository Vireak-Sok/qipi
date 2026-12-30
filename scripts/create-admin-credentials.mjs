import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { hashAdminPassword } from "../src/server/admin-credentials.mjs";

const file = join(process.cwd(), ".admin-credentials.local");
const username = "qipi-admin";
const password = randomBytes(24).toString("base64url");
const hash = hashAdminPassword(password);
const content = [
  "Qipi admin credentials — keep private and delete this file after setup.",
  "",
  `Username: ${username}`,
  `Password: ${password}`,
  "",
  "Set these Vercel Production environment variables:",
  `QIPI_ADMIN_USERNAME=${username}`,
  `QIPI_ADMIN_PASSWORD_HASH=${hash}`,
  "",
  "Redeploy after setting the variables. The password itself is not stored in Vercel."
].join("\n") + "\n";
await writeFile(file, content, { mode: 0o600, flag: "wx" });
process.stdout.write(`Created private credentials file: ${file}\n`);
