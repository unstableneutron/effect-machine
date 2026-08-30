import { spawnSync } from "node:child_process"
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const repositoryRoot = resolve(import.meta.dirname, "..")
const destination = await mkdtemp(join(tmpdir(), "effect-machine-tla-pack-"))
const consumer = join(destination, "consumer")

const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { encoding: "utf8", ...options })
  if (result.status !== 0) {
    throw new Error(
      [`${command} ${args.join(" ")} failed`, result.stdout?.trim(), result.stderr?.trim()].filter(Boolean).join("\n")
    )
  }
  return result
}

const pack = (directory) => {
  const result = run("pnpm", ["pack", "--pack-destination", destination], { cwd: directory })
  const archive = result.stdout.trim().split("\n").at(-1)
  if (archive === undefined) throw new Error(`pnpm pack did not return an archive for ${directory}`)
  return archive
}

try {
  const coreArchive = pack(join(repositoryRoot, "packages", "effect-machine"))
  const tlaRoot = join(repositoryRoot, "packages", "effect-machine-tla")
  const tlaArchive = pack(tlaRoot)
  const tlaPackage = JSON.parse(await readFile(join(tlaRoot, "package.json"), "utf8"))
  const listing = run("tar", ["-tzf", tlaArchive]).stdout.trim().split("\n")

  for (const required of [
    "package/dist/index.js",
    "package/dist/index.d.ts",
    "package/dist/Canonical.js",
    "package/dist/Graph.js",
    "package/dist/Tlc.js",
    "package/src/index.ts",
    "package/package.json",
    "package/README.md",
    "package/LICENSE",
    "package/NOTICE"
  ]) {
    if (!listing.includes(required)) throw new Error(`tarball is missing ${required}`)
  }
  const forbidden = listing.filter((file) => /^package\/(?:test|typetest)\//.test(file))
  if (forbidden.length > 0) throw new Error(`tarball contains repository files:\n${forbidden.join("\n")}`)

  await mkdir(consumer, { recursive: true })
  await writeFile(join(consumer, "package.json"), JSON.stringify({
    private: true,
    type: "module",
    dependencies: {
      "@typeonce/effect-machine": `file:${coreArchive}`,
      "@typeonce/effect-machine-tla": `file:${tlaArchive}`,
      effect: tlaPackage.peerDependencies.effect
    }
  }, null, 2))
  await writeFile(
    join(consumer, "pnpm-workspace.yaml"),
    `packages:\n  - .\noverrides:\n  "@typeonce/effect-machine": "file:${coreArchive}"\n`
  )

  run("pnpm", ["install", "--prefer-offline", "--ignore-scripts"], { cwd: consumer })
  run(process.execPath, [
    "--input-type=module",
    "--eval",
    `const module = await import("@typeonce/effect-machine-tla");
     if (typeof module.compareGraphs !== "function") throw new Error("compareGraphs is not exported");
     if (typeof module.runTlc !== "function") throw new Error("runTlc is not exported");
     if (typeof module.verifyStrongModel !== "function") throw new Error("verifyStrongModel is not exported");
     if (typeof module.verifyRichModel !== "function") throw new Error("verifyRichModel is not exported");`
  ], { cwd: consumer })

  console.log(`TLA package verification passed (${listing.length} files)`)
} finally {
  await rm(destination, { recursive: true, force: true })
}
