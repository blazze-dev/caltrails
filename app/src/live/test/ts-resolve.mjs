// Lets Node's type stripping load the app's TypeScript modules, which import each other without
// a file extension (Vite resolves those; Node does not). Import this first in a check:
//
//   import "./ts-resolve.mjs";
//   const { eta } = await import("../eta.ts");
import { register } from "node:module";

const hook = `
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (err) {
    if (specifier.startsWith(".") && !/\\.[cm]?[jt]s$/.test(specifier)) return next(specifier + ".ts", context);
    throw err;
  }
}`;
register("data:text/javascript," + encodeURIComponent(hook));
