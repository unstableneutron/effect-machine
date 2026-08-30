import { createHash } from "node:crypto"
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { dirname, resolve } from "node:path"

const version = "1.8.0"
const expectedSha256 = "eabd140a70f49eb9305a3bd3f3df944eddf87e5a90d329789085f8953a80533a"
const url = `https://github.com/tlaplus/tlaplus/releases/download/v${version}/tla2tools.jar`
let output = resolve(import.meta.dirname, `../.data/tla/tla2tools-${version}.jar`)

for (let index = 2; index < process.argv.length; index += 1) {
  const argument = process.argv[index]
  if (argument !== "--output" || process.argv[index + 1] === undefined) {
    throw new Error(`Unknown or incomplete argument: ${argument}`)
  }
  output = resolve(process.argv[index + 1])
  index += 1
}

const digest = (value) => createHash("sha256").update(value).digest("hex")
const verify = (value) => {
  const actual = digest(value)
  if (actual !== expectedSha256) {
    throw new Error(`TLC ${version} SHA-256 mismatch: expected ${expectedSha256}, received ${actual}`)
  }
}

const existing = await readFile(output).catch(() => undefined)
if (existing !== undefined) {
  verify(existing)
  console.log(`TLC ${version} already verified at ${output}`)
  process.exit(0)
}

const response = await fetch(url, { redirect: "follow" })
if (!response.ok) throw new Error(`Could not download TLC ${version}: HTTP ${response.status}`)
const declaredLength = Number(response.headers.get("content-length"))
if (Number.isFinite(declaredLength) && declaredLength > 10 * 1024 * 1024) {
  throw new Error(`Refusing unexpectedly large TLC artifact (${declaredLength} bytes)`)
}
const body = Buffer.from(await response.arrayBuffer())
if (body.byteLength > 10 * 1024 * 1024) throw new Error(`TLC artifact exceeded 10 MiB`)
verify(body)

await mkdir(dirname(output), { recursive: true })
const temporary = `${output}.${process.pid}.tmp`
try {
  await writeFile(temporary, body, { flag: "wx" })
  await rename(temporary, output)
} finally {
  await rm(temporary, { force: true })
}
console.log(`Installed verified TLC ${version} at ${output}`)
