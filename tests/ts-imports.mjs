// The API files import shared code without a file extension, which the site's bundler
// accepts and plain Node doesn't. This lets the tests load the real API files.
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    if (/^\.\.?\//.test(specifier) && !/\.\w+$/.test(specifier)) {
      try { return next(`${specifier}.ts`, context); } catch { /* fall through to the name as written */ }
    }
    return next(specifier, context);
  },
});
