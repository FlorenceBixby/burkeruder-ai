// The API files import shared code without a file extension, which the site's bundler
// accepts and plain Node doesn't. This lets the tests load the real API files.
// It also turns a component (.tsx) into plain code, so a test can draw it, and reads a .txt
// import as its text, as Wrangler does for a Worker.
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, next) {
    if (/^\.\.?\//.test(specifier) && !/\.\w+$/.test(specifier)) {
      try { return next(`${specifier}.ts`, context); } catch { /* fall through to the name as written */ }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.endsWith(".txt")) {
      return { format: "module", source: `export default ${JSON.stringify(readFileSync(fileURLToPath(url), "utf8"))};`, shortCircuit: true };
    }
    if (!url.endsWith(".tsx")) return next(url, context);
    const { outputText } = ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    });
    return { format: "module", source: outputText, shortCircuit: true };
  },
});
