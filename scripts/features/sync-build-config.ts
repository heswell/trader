/**
 * bun scripts/features/sync-build-config.ts [--check]
 *
 * Module federation only shares a dependency when the host and every remote
 * declare it identically. This writes the canonical `shared` block into
 * apps/portal-build.base.json, which apps/portal-host/portal-build.json and
 * every apps/features/<name>/portal-build.json `extends` (portal-build 0.4.0;
 * each package must resolve every shared entry), writes each package's
 * `cssInline` include list, and generates apps/portal-config/default-modules.yaml
 * and apps/standalone/src/featureModules.generated.ts from
 * apps/features/trading/src/catalog.ts. With --check it reports drift and
 * exits 1 instead (CI).
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { TRADING_FEATURES } from "../../apps/features/trading/src/catalog";
import { modulesYaml } from "../stack/modules";

interface SharedConfig {
  singleton?: boolean;
  requiredVersion: string;
  strictVersion?: boolean;
}

const root = resolve(import.meta.dir, "../..");
const vuu = (name: string): [string, SharedConfig] => [
  name,
  {
    singleton: true,
    requiredVersion: "package:@vuu-ui/core",
    strictVersion: true,
  },
];

/**
 * One instance per page (docs/portal-integration.md, "MF sharing"):
 * react / react-dom / router (hooks, context), @vuu-ui/core (+ /portal) for
 * the host's DataProvider, persistence and module registry, data-remote and
 * notifications (connection + toasts), grid-layout (the host's workspace
 * GridLayoutItems hold the header slot context that a feature's
 * GridLayoutHeaderContribution renders into), Salt (theme context) and
 * trading-ui (the instrument link bus, feature-root lease and ticket
 * launcher).
 *
 * NOT @vuu-ui/vuu-layout: its shared chunk bundles vuu-data-react, which
 * imports @vuu-ui/vuu-layout again, and the MF runtime deadlocks loading it
 * (upstream #43). Each feature owns its layout, so a private copy is fine.
 */
export const SHARED: Record<string, SharedConfig> = Object.fromEntries([
  [
    "react",
    { singleton: true, requiredVersion: "^19.2.3", strictVersion: true },
  ],
  [
    "react-dom",
    { singleton: true, requiredVersion: "^19.2.3", strictVersion: true },
  ],
  [
    "react-router-dom",
    { singleton: true, requiredVersion: "^7.18.3", strictVersion: true },
  ],
  [
    "@vuu-ui/core",
    { singleton: true, requiredVersion: "package", strictVersion: true },
  ],
  vuu("@vuu-ui/core/portal"),
  vuu("@vuu-ui/grid-layout"),
  vuu("@vuu-ui/vuu-data-remote"),
  vuu("@vuu-ui/vuu-notifications"),
  ["@salt-ds/core", { singleton: true, requiredVersion: "^1.67.0" }],
  ["@heswell/trading-ui", { singleton: true, requiredVersion: "^0.1.0" }],
]);

const packageDirs = () => {
  const features = resolve(root, "apps/features");
  return [
    resolve(root, "apps/portal-host"),
    ...readdirSync(features, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => resolve(features, d.name))
      .filter((dir) => existsSync(resolve(dir, "portal-build.json"))),
  ];
};

const resolvable = (name: string, dir: string) => {
  try {
    Bun.resolveSync(name, dir);
    return true;
  } catch {
    return false;
  }
};

const baseConfig = resolve(root, "apps/portal-build.base.json");

/** Shared settings every portal-build.json extends: the one `shared` block. */
const expectedBase = (current: Record<string, unknown>) => {
  const mf = (current.moduleFederation ?? {}) as Record<string, unknown>;
  return { ...current, moduleFederation: { ...mf, shared: SHARED } };
};

const expected = (dir: string, current: Record<string, unknown>) => {
  const missing = Object.keys(SHARED).filter((name) => !resolvable(name, dir));
  if (missing.length)
    throw new Error(
      `${relative(root, dir)} cannot resolve shared ${missing.join(", ")}: add the dependencies (every package shares the full set from ${relative(root, baseConfig)})`,
    );
  const { extends: _extends, ...rest } = current;
  const { shared: _shared, ...mf } = current.moduleFederation as Record<
    string,
    unknown
  >;
  // cssInline turns `import "x.css"` in matching files into a string import
  // (for useComponentCssInjection). trading-ui is written that way, and so are
  // feature remotes; the host's plain stylesheet imports must stay as-is.
  const isHost = current.target === "host";
  const include = ["/packages/trading-ui/"];
  if (!isHost) include.push(`/${relative(root, dir)}/`);
  return {
    extends: relative(dir, baseConfig),
    ...rest,
    moduleFederation: mf,
    cssInline: { include },
  };
};

/** The standalone app's features, by the id RemoteModule loads them with. */
const featureModules = () => {
  const entries = TRADING_FEATURES.map((f) => {
    const id = `${f.mfScope}/${f.expose.replace(/^\.\//, "")}`;
    const source = `@heswell/trading-features/${f.source.replace(/^\.\//, "")}`;
    return `${JSON.stringify(id)}: () => import(${JSON.stringify(source)}),`;
  });
  return [
    "// GENERATED from apps/features/trading/src/catalog.ts by",
    "// `bun run features:sync` (CI checks it): edit the catalog, not this file.",
    "export const FEATURE_MODULES: Record<string, () => Promise<unknown>> = {",
    ...entries,
    "};",
    "",
  ].join("\n");
};

/** Format exactly as `biome format` would, so `--check` matches CI. */
const biomeFormat = (file: string, text: string) => {
  const out = Bun.spawnSync(
    ["bunx", "biome", "format", `--stdin-file-path=${file}`],
    { cwd: root, stdin: new TextEncoder().encode(text) },
  );
  if (out.exitCode !== 0) throw new Error(out.stderr.toString());
  return out.stdout.toString();
};

const featureModulesFile = resolve(
  root,
  "apps/standalone/src/featureModules.generated.ts",
);
const check = process.argv.includes("--check");
const outputs: [string, (before: string) => string][] = [
  [
    baseConfig,
    (before) =>
      biomeFormat(
        baseConfig,
        `${JSON.stringify(expectedBase(before ? JSON.parse(before) : {}), null, 2)}\n`,
      ),
  ],
  ...packageDirs().map((dir): [string, (before: string) => string] => [
    resolve(dir, "portal-build.json"),
    (before) =>
      biomeFormat(
        resolve(dir, "portal-build.json"),
        `${JSON.stringify(expected(dir, JSON.parse(before)), null, 2)}\n`,
      ),
  ]),
  [
    resolve(root, "apps/portal-config/default-modules.yaml"),
    () => modulesYaml(),
  ],
  [featureModulesFile, () => biomeFormat(featureModulesFile, featureModules())],
];
let drift = 0;
for (const [file, generate] of outputs) {
  const before = existsSync(file) ? readFileSync(file, "utf8") : "";
  const after = generate(before);
  if (before === after) continue;
  drift++;
  if (check) console.error(`out of date: ${relative(root, file)}`);
  else {
    writeFileSync(file, after);
    console.log(`updated ${relative(root, file)}`);
  }
}
if (check && drift) {
  console.error("run: bun run features:sync");
  process.exit(1);
}
if (check) {
  // validate with the portal server's own loader (unique names / scopes /
  // paths, location format, child modules)
  const { loadDefaultModules } = await import("@heswell/vuu-portal");
  const file = resolve(root, "apps/portal-config/default-modules.yaml");
  const modules = loadDefaultModules(file, Date.now());
  console.log(`default-modules.yaml: ${modules.length} modules valid`);
}
