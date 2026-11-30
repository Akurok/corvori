const args = process.argv.slice(2)

if (args.length === 0) {
  console.error('Usage: bun format <paths>')
  process.exit(1)
}

const result = Bun.spawnSync(['dprint', 'fmt', ...args], {
  stdin: 'inherit',
  stdout: 'inherit',
  stderr: 'inherit',
})

process.exit(result.exitCode)
