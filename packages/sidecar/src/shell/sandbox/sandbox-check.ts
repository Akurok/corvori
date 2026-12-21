import { sandboxAvailability } from './readiness'

const availability = await sandboxAvailability()
if (availability.status === 'available') {
  const backend = process.platform === 'win32'
    ? 'mxc'
    : process.platform === 'darwin'
    ? 'seatbelt'
    : 'bubblewrap'

  console.log(JSON.stringify({ version: 1, backend, probe: 'passed', availability }))
} else {
  console.error(availability.detail)
  process.exitCode = 1
}
