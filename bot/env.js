import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

// bot/.env を読み込む（どこから起動しても同じファイルを見る）
dotenv.config({ path: path.join(path.dirname(fileURLToPath(import.meta.url)), ".env"), quiet: true });
