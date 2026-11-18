import fs from "node:fs";
import path from "node:path";
import { rootDir } from "./config.js";

/** 镜像内随代码打包的种子目录：`server/seed/`。仅用于首次启动补充默认内容，绝不覆盖运行期数据。 */
export const seedDir = path.join(rootDir, "server", "seed");

function copy(source: string, target: string) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
}

/** 目标文件不存在时，从种子目录复制单个文件。 */
export function seedFile(relative: string, target: string) {
  if (fs.existsSync(target)) return false;
  const source = path.join(seedDir, relative);
  if (!fs.existsSync(source)) return false;
  copy(source, target);
  return true;
}

/** 把种子目录里的条目按需补充到目标目录；目标已存在的同名条目不会被覆盖。 */
export function seedDirectory(relative: string, target: string) {
  const source = path.join(seedDir, relative);
  if (!fs.existsSync(source) || !fs.statSync(source).isDirectory()) return;
  fs.mkdirSync(target, { recursive: true });
  for (const name of fs.readdirSync(source)) {
    if (name === ".gitkeep") continue;
    const from = path.join(source, name);
    const to = path.join(target, name);
    if (fs.existsSync(to)) continue;
    if (fs.statSync(from).isDirectory()) {
      fs.cpSync(from, to, { recursive: true });
    } else {
      copy(from, to);
    }
  }
}
