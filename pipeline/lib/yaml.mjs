// YAML in and out for the curated hike files. Reading goes through Ruby's standard YAML library
// (Psych), present on macOS and on GitHub's runners, so the pipeline needs no YAML package.
// Writing covers only what the curated files hold: maps, lists, strings, numbers, booleans, null.
import { spawnSync } from "node:child_process";

export function readYaml(path) {
  const script = "require 'yaml'; require 'json'; require 'date'; " +
    "d = YAML.respond_to?(:safe_load_file) ? YAML.safe_load_file(ARGV[0], permitted_classes: [Date, Time]) : YAML.safe_load(File.read(ARGV[0]), [Date, Time]); " +
    "puts JSON.generate(d)";
  const r = spawnSync("ruby", ["-e", script, path], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (r.error) throw new Error(`reading ${path} needs Ruby (its standard YAML library): ${r.error.message}`);
  if (r.status !== 0) throw new Error(`${path} is not valid YAML: ${r.stderr.trim().split("\n")[0]}`);
  return JSON.parse(r.stdout);
}

const PLAIN = /^[A-Za-z0-9][A-Za-z0-9 .,/()'&+-]*$/;
const RESERVED = /^(true|false|yes|no|on|off|null|~|y|n)$/i;

function scalar(v) {
  if (v === null || v === undefined) return "null";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "null";
  if (typeof v === "boolean") return v ? "true" : "false";
  const s = String(v);
  // A comma, bracket, brace or hash would split or end a flow list ("Ben Johnson, Return Via
  // Dipsea Loop" read back as two names), so such strings are always quoted.
  if (PLAIN.test(s) && !/[,[\]{}#]/.test(s) && !RESERVED.test(s) && !/^[0-9.+-]+$/.test(s) && !s.includes(": ") && !s.endsWith(":")) return s;
  return JSON.stringify(s);
}

const isFlat = (v) => Array.isArray(v) ? v.every((x) => x === null || typeof x !== "object") : false;

export function toYaml(value, indent = 0) {
  const pad = " ".repeat(indent);
  if (Array.isArray(value)) {
    if (!value.length) return "[]";
    if (isFlat(value) && JSON.stringify(value).length < 100) return `[${value.map(scalar).join(", ")}]`;
    return "\n" + value.map((item) => {
      if (item !== null && typeof item === "object" && !Array.isArray(item)) {
        const body = toYaml(item, indent + 2).replace(/^\n/, "");
        return `${pad}- ${body.slice(indent + 2)}`;
      }
      return `${pad}- ${item !== null && typeof item === "object" ? toYaml(item, indent + 2) : scalar(item)}`;
    }).join("\n");
  }
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value);
    if (!keys.length) return "{}";
    return "\n" + keys.map((k) => {
      const v = value[k];
      const rendered = v !== null && typeof v === "object" ? toYaml(v, indent + 2) : scalar(v);
      return `${pad}${k}:${rendered.startsWith("\n") ? "" : " "}${rendered}`;
    }).join("\n");
  }
  return scalar(value);
}

// A whole document: header comment lines, then the value.
export function yamlDocument(comment, value) {
  const head = comment.split("\n").map((l) => (l ? `# ${l}` : "#")).join("\n");
  return `${head}\n${toYaml(value).replace(/^\n/, "")}\n`;
}
