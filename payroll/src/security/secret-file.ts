import { constants } from "node:fs";
import { open } from "node:fs/promises";

export async function readSecretFile(path: string, label = "SECRET"): Promise<string> {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || (info.mode & 0o777) !== 0o600 || info.size > 64 * 1024) throw new Error();
      const value = (await file.readFile("utf8")).trimEnd();
      if (!value) throw new Error();
      return value;
    } finally { await file.close(); }
  } catch { throw new Error(`${label}_FILE_INVALID: 必须是权限 0600 的非空普通文件`); }
}
