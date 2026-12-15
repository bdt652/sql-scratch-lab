import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { transform } from "esbuild";

const root = new URL("../", import.meta.url);
const output = new URL("dist/", root);
const files = [
  "index.html",
  "app.js",
  "database.js",
  "block-builder.js",
  "styles.css",
  "vendor/sql-wasm.js",
  "vendor/sql-wasm.wasm",
  "vendor/sql.js-LICENSE.txt",
];

const assets = await Promise.all(files.map(async (name) => {
  const source = new URL(name, root);
  const isProjectScript = name.endsWith(".js") && !name.includes("/");
  if (!isProjectScript && name !== "styles.css") return [name, await readFile(source)];

  const { code } = await transform(await readFile(source, "utf8"), {
    loader: isProjectScript ? "js" : "css",
    sourcefile: name,
    target: "es2022",
    charset: "utf8",
    minify: true,
    sourcemap: false,
  });
  return [name, code];
}));

try {
  assets.push(["LICENSE", await readFile(new URL("LICENSE", root))]);
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

await rm(output, { recursive: true, force: true });
await Promise.all(assets.map(async ([name, content]) => {
  const destination = new URL(name, output);
  await mkdir(dirname(fileURLToPath(destination)), { recursive: true });
  await writeFile(destination, content);
}));
